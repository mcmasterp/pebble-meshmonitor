#include "ui.h"

// Text that scrolls, with an actions menu on Select: a message, a contact, a traceroute, the status.

typedef struct {
  Window *window;
  ScrollLayer *scroll;
  TextLayer *text_layer;
  Bar bar;
  Toast toast;
  CommClient client;
  uint8_t kind;
  uint32_t handle;
  uint32_t other;  // the contact that a message is from, or this contact
  uint8_t can;
  bool acting;     // the request is an action rather than the first load
  bool tracing;    // its answer comes in two parts: sent, and up to a minute later the route
  char *text;
} Detail;

static ActionMenuLevel *s_root;

static void prv_set_text(Detail *d, const char *text) {
  char *copy = malloc(strlen(text) + 1);
  if (!copy) return;
  strcpy(copy, text);
  text_layer_set_text(d->text_layer, copy);
  free(d->text);
  d->text = copy;
  GRect frame = layer_get_bounds(scroll_layer_get_layer(d->scroll));
  int w = frame.size.w - 2 * PAD;
  text_layer_set_size(d->text_layer, GSize(w, 2000));
  GSize size = text_layer_get_content_size(d->text_layer);
  text_layer_set_size(d->text_layer, GSize(w, size.h + 8));
  scroll_layer_set_content_size(d->scroll, GSize(frame.size.w, size.h + PBL_IF_ROUND_ELSE(SMALL_H * 3, SMALL_H + 6)));
  scroll_layer_set_content_offset(d->scroll, GPointZero, false);
}

static void prv_request(Detail *d) {
  d->acting = false;
  comm_request(&d->client, d->kind
    ? &(CommRequest) { .cmd = CMD_LIST, .kind = d->kind }
    : &(CommRequest) { .cmd = CMD_DETAIL, .handle = d->handle });
}

static void prv_error(void *context, const char *text) {
  Detail *d = context;
  if (d->acting) {
    vibes_double_pulse();
    toast_show(&d->toast, text, true);
  } else {
    prv_set_text(d, text);
  }
}

static void prv_message(void *context, int cmd, DictionaryIterator *it) {
  Detail *d = context;
  if (cmd == CMD_INFO) {
    bool result = d->acting; // a traceroute's: it replaces the text but not what can be done here
    bar_set_title(&d->bar, comm_str(it, MESSAGE_KEY_Title));
    prv_set_text(d, comm_str(it, MESSAGE_KEY_Text));
    if (result) {
      layer_set_hidden(text_layer_get_layer(d->toast.layer), true);
      ui_vibe();
    } else {
      d->can = comm_int(it, MESSAGE_KEY_Flags);
      d->other = comm_int(it, MESSAGE_KEY_Handle);
    }
  } else if (cmd == CMD_RESULT) {
    if (comm_int(it, MESSAGE_KEY_Ok)) {
      toast_show(&d->toast, comm_str(it, MESSAGE_KEY_Text), d->tracing);
    } else {
      prv_error(d, comm_str(it, MESSAGE_KEY_Text));
    }
  }
}

// ---- actions ----

static void prv_reply(void *context, const char *text) {
  Detail *d = context;
  d->acting = true;
  d->tracing = false;
  toast_show(&d->toast, "Sending\u2026", true);
  comm_request(&d->client, &(CommRequest) { .cmd = CMD_SEND, .reply = d->handle, .text = (char *)text });
}

// What to do once the actions menu has closed: a window can't be pushed under it.
static uint8_t s_chosen;

static void prv_choose(ActionMenu *menu, const ActionMenuItem *action, void *context) {
  s_chosen = (uint8_t)(uintptr_t)action_menu_item_get_action_data(action);
}

static void prv_react(ActionMenu *menu, const ActionMenuItem *action, void *context) {
  Detail *d = context;
  d->acting = true;
  d->tracing = false;
  toast_show(&d->toast, "Sending\u2026", true);
  comm_request(&d->client, &(CommRequest) {
    .cmd = CMD_SEND, .reply = d->handle, .react = (uint8_t)(uintptr_t)action_menu_item_get_action_data(action) });
}

static void prv_node_action(ActionMenu *menu, const ActionMenuItem *action, void *context) {
  Detail *d = context;
  uint8_t what = (uint8_t)(uintptr_t)action_menu_item_get_action_data(action);
  d->acting = true;
  d->tracing = what == ACTION_TRACE;
  toast_show(&d->toast, "Requesting\u2026", true);
  comm_request(&d->client, &(CommRequest) { .cmd = CMD_ACTION, .handle = d->handle, .action = what });
}

enum { CHOSE_REPLY = 1, CHOSE_CHAT, CHOSE_NODE };

static void prv_menu_closed(ActionMenu *menu, const ActionMenuItem *performed, void *context) {
  Detail *d = context;
  action_menu_hierarchy_destroy(s_root, NULL, NULL);
  s_root = NULL;
  uint8_t chosen = s_chosen;
  s_chosen = 0;
  if (!performed) return;
  switch (chosen) {
    case CHOSE_REPLY: compose_push(d->bar.title, prv_reply, d); break;
    case CHOSE_CHAT: chat_push(d->other, d->bar.title); break;
    case CHOSE_NODE: detail_push(0, d->other, d->bar.title); break;
  }
}

static void prv_add(const char *label, ActionMenuPerformActionCb perform, int data) {
  action_menu_level_add_action(s_root, label, perform, (void *)(uintptr_t)data);
}

static void prv_select(ClickRecognizerRef recognizer, void *context) {
  Detail *d = window_get_user_data(context);
  if (!d->can || s_root) return;
  s_root = action_menu_level_create(8);
  s_chosen = 0;
  if (d->can & CAN_REPLY) prv_add("Reply", prv_choose, CHOSE_REPLY);
  if (d->can & CAN_REACT) {
    // The order of REACTIONS in proto.js.
    static const char *const names[] = { "Thumbs up", "Heart", "Laugh", "Thumbs down", "Question", "Wave" };
    ActionMenuLevel *reactions = action_menu_level_create(ARRAY_LENGTH(names));
    for (unsigned i = 0; i < ARRAY_LENGTH(names); i++) {
      action_menu_level_add_action(reactions, names[i], prv_react, (void *)(uintptr_t)(i + 1));
    }
    action_menu_level_add_child(s_root, reactions, "React");
  }
  if (d->can & (CAN_CHAT | CAN_OPEN_SENDER)) prv_add("Direct chat", prv_choose, CHOSE_CHAT);
  if (d->can & CAN_OPEN_SENDER) prv_add("Contact info", prv_choose, CHOSE_NODE);
  if (d->can & CAN_TRACE) prv_add("Traceroute", prv_node_action, ACTION_TRACE);
  if (d->can & CAN_POSITION) prv_add("Request position", prv_node_action, ACTION_POSITION);
  if (d->can & CAN_NODEINFO) prv_add("Exchange info", prv_node_action, ACTION_NODEINFO);
  if (d->can & CAN_TELEMETRY) prv_add("Request telemetry", prv_node_action, ACTION_TELEMETRY);
  ActionMenuConfig config = {
    .root_level = s_root,
    .colors = { .background = COLOR_ACCENT, .foreground = GColorWhite },
    .align = ActionMenuAlignCenter,
    .context = d,
    .did_close = prv_menu_closed,
  };
  action_menu_open(&config);
}

static void prv_clicks(void *context) { window_single_click_subscribe(BUTTON_ID_SELECT, prv_select); }

// ---- window ----

static void prv_load(Window *window) {
  Detail *d = window_get_user_data(window);
  Layer *root = window_get_root_layer(window);
  d->scroll = scroll_layer_create(ui_content_frame(window));
  scroll_layer_set_callbacks(d->scroll, (ScrollLayerCallbacks) { .click_config_provider = prv_clicks });
  scroll_layer_set_context(d->scroll, window);
  scroll_layer_set_click_config_onto_window(d->scroll, window);
  scroll_layer_set_shadow_hidden(d->scroll, true);
  GRect frame = layer_get_bounds(scroll_layer_get_layer(d->scroll));
  d->text_layer = text_layer_create(GRect(PAD, 0, frame.size.w - 2 * PAD, 2000));
  text_layer_set_font(d->text_layer, fonts_get_system_font(FONT_BODY));
  text_layer_set_text_alignment(d->text_layer, TEXT_ALIGN);
  scroll_layer_add_child(d->scroll, text_layer_get_layer(d->text_layer));
  layer_add_child(root, scroll_layer_get_layer(d->scroll));
  char title[sizeof(d->bar.title)];
  strncpy(title, d->bar.title, sizeof(title));
  bar_create(&d->bar, window, title);
  toast_create(&d->toast, window);
  prv_set_text(d, "Loading\u2026");
  prv_request(d);
}

static void prv_unload(Window *window) {
  Detail *d = window_get_user_data(window);
  comm_remove(&d->client);
  text_layer_destroy(d->text_layer);
  scroll_layer_destroy(d->scroll);
  bar_destroy(&d->bar);
  toast_destroy(&d->toast);
  free(d->text);
  window_destroy(window);
  free(d);
}

void detail_push(uint8_t kind, uint32_t handle, const char *title) {
  Detail *d = calloc(1, sizeof(Detail));
  if (!d) return;
  d->kind = kind;
  d->handle = handle;
  strncpy(d->bar.title, title, sizeof(d->bar.title) - 1);
  d->client = (CommClient) { .on_message = prv_message, .on_error = prv_error, .context = d };
  comm_add(&d->client);
  d->window = window_create();
  window_set_user_data(d->window, d);
  window_set_window_handlers(d->window, (WindowHandlers) { .load = prv_load, .unload = prv_unload });
  window_stack_push(d->window, true);
}
