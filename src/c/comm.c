#include "comm.h"

#define ANSWER_TIMEOUT_MS 40000
#define QUEUE_MAX 6

typedef struct Outgoing {
  struct Outgoing *next;
  uint32_t req;
  CommRequest request;
  char text[]; // the request's text
} Outgoing;

static CommClient *s_clients;
static Outgoing *s_queue;
static uint32_t s_last_req;
static bool s_ready;   // the phone's JavaScript is up
static bool s_sending;
static bool s_hello_due;
static char *s_canned;

static void prv_pump(void);

int32_t comm_int(DictionaryIterator *it, uint32_t key) {
  Tuple *t = dict_find(it, key);
  if (!t) return 0;
  switch (t->length) {
    case 1: return t->value->uint8;
    case 2: return t->value->uint16;
    default: return t->value->int32;
  }
}

const char *comm_str(DictionaryIterator *it, uint32_t key) {
  Tuple *t = dict_find(it, key);
  return t && t->type == TUPLE_CSTRING ? t->value->cstring : "";
}

const char *comm_canned(void) { return s_canned ? s_canned : ""; }

static void prv_settle(CommClient *c) {
  c->req = 0;
  if (c->timeout) {
    app_timer_cancel(c->timeout);
    c->timeout = NULL;
  }
}

static void prv_fail(uint32_t req, const char *text) {
  for (CommClient *c = s_clients; c; c = c->next) {
    if (req && c->req == req) {
      prv_settle(c);
      c->on_error(c->context, text);
      return;
    }
  }
}

static void prv_timed_out(void *context) {
  CommClient *c = context;
  c->timeout = NULL;
  c->req = 0;
  c->on_error(c->context, connection_service_peek_pebble_app_connection()
              ? "No answer from the phone" : "Phone not connected");
}

static void prv_drop_head(void) {
  Outgoing *o = s_queue;
  s_queue = o->next;
  free(o);
}

static void prv_pump(void) {
  if (!s_ready || s_sending || (!s_queue && !s_hello_due)) return;
  DictionaryIterator *it;
  if (app_message_outbox_begin(&it) != APP_MSG_OK) return; // retried when the outbox frees up
  if (s_hello_due) {
    dict_write_uint8(it, MESSAGE_KEY_Cmd, CMD_HELLO);
    dict_write_uint16(it, MESSAGE_KEY_MaxRows, PAGE_ROWS);
    dict_write_uint16(it, MESSAGE_KEY_MaxBytes, PAGE_BYTES);
    dict_write_uint16(it, MESSAGE_KEY_Chunk, CHUNK_BYTES);
  } else {
    const CommRequest *r = &s_queue->request;
    dict_write_uint8(it, MESSAGE_KEY_Cmd, r->cmd);
    dict_write_uint32(it, MESSAGE_KEY_Req, s_queue->req);
    dict_write_uint8(it, MESSAGE_KEY_Kind, r->kind);
    dict_write_uint8(it, MESSAGE_KEY_Action, r->action);
    dict_write_uint8(it, MESSAGE_KEY_React, r->react);
    dict_write_uint32(it, MESSAGE_KEY_Handle, r->handle);
    dict_write_uint32(it, MESSAGE_KEY_Cursor, r->cursor);
    dict_write_uint32(it, MESSAGE_KEY_Reply, r->reply);
    if (r->text) dict_write_cstring(it, MESSAGE_KEY_Text, r->text);
  }
  s_sending = app_message_outbox_send() == APP_MSG_OK;
}

static void prv_sent(DictionaryIterator *it, void *context) {
  s_sending = false;
  if (s_hello_due) {
    s_hello_due = false;
  } else if (s_queue) {
    prv_drop_head();
  }
  prv_pump();
}

static void prv_retry(void *context) { prv_pump(); }

static void prv_send_failed(DictionaryIterator *it, AppMessageResult reason, void *context) {
  s_sending = false;
  if (s_hello_due) {
    app_timer_register(1000, prv_retry, NULL);
    return;
  }
  if (s_queue) {
    // Not resent: a send whose acknowledgement was lost would go out twice.
    uint32_t req = s_queue->req;
    prv_drop_head();
    prv_fail(req, reason == APP_MSG_NOT_CONNECTED ? "Phone not connected" : "Could not reach the phone");
  }
  prv_pump();
}

static void prv_received(DictionaryIterator *it, void *context) {
  int cmd = comm_int(it, MESSAGE_KEY_Cmd);
  if (cmd == CMD_READY) {
    s_ready = true;
    s_hello_due = true;
    prv_pump();
    return;
  }
  if (cmd == CMD_CANNED) {
    const char *text = comm_str(it, MESSAGE_KEY_Text);
    free(s_canned);
    s_canned = malloc(strlen(text) + 1);
    if (s_canned) strcpy(s_canned, text);
    return;
  }
  uint32_t req = comm_int(it, MESSAGE_KEY_Req);
  CommClient *c = s_clients;
  while (c) {
    CommClient *next = c->next; // the handler may close its screen
    if (!req) {
      c->on_message(c->context, cmd, it);
    } else if (c->req == req) {
      // Later chunks and a traceroute's result still belong to this request.
      if (c->timeout) {
        if (cmd == CMD_ROWS && !(comm_int(it, MESSAGE_KEY_Flags) & ROWS_LAST)) {
          app_timer_reschedule(c->timeout, ANSWER_TIMEOUT_MS);
        } else {
          app_timer_cancel(c->timeout);
          c->timeout = NULL;
        }
      }
      c->on_message(c->context, cmd, it);
      return;
    }
    c = next;
  }
}

void comm_add(CommClient *client) {
  client->next = s_clients;
  s_clients = client;
}

void comm_remove(CommClient *client) {
  prv_settle(client);
  for (CommClient **p = &s_clients; *p; p = &(*p)->next) {
    if (*p == client) {
      *p = client->next;
      return;
    }
  }
}

void comm_request(CommClient *client, const CommRequest *request) {
  prv_settle(client);
  Outgoing **tail = &s_queue;
  int waiting = 0;
  while (*tail) {
    tail = &(*tail)->next;
    waiting++;
  }
  size_t text_size = request->text ? strlen(request->text) + 1 : 0;
  Outgoing *o = waiting < QUEUE_MAX ? malloc(sizeof(Outgoing) + text_size) : NULL;
  if (!o) {
    client->on_error(client->context, "Watch is busy. Try again.");
    return;
  }
  o->next = NULL;
  o->req = client->req = ++s_last_req;
  o->request = *request;
  if (text_size) {
    memcpy(o->text, request->text, text_size);
    o->request.text = o->text;
  }
  *tail = o;
  client->timeout = app_timer_register(ANSWER_TIMEOUT_MS, prv_timed_out, client);
  prv_pump();
}

void comm_init(void) {
  app_message_register_inbox_received(prv_received);
  app_message_register_outbox_sent(prv_sent);
  app_message_register_outbox_failed(prv_send_failed);
  app_message_open(INBOX_BYTES, SEND_TEXT_MAX + 130);
}

void comm_deinit(void) {
  app_message_deregister_callbacks();
  while (s_queue) prv_drop_head();
  free(s_canned);
  s_canned = NULL;
}
