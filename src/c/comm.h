#pragma once
#include <pebble.h>

// The watch <-> phone protocol. Keep in step with src/pkjs/proto.js.
enum {
  CMD_HELLO = 1, CMD_LIST, CMD_CHAT, CMD_SEND, CMD_DETAIL, CMD_ACTION, CMD_SOURCE,
  CMD_READY = 20, CMD_SUMMARY, CMD_CANNED, CMD_ROWS, CMD_INFO, CMD_RESULT, CMD_CHANGED
};
enum { LIST_CHANNELS = 1, LIST_DMS, LIST_CONTACTS, LIST_SOURCES, LIST_SEARCH, LIST_STATUS };
enum { STATE_OK = 0, STATE_UNCONFIGURED, STATE_ERROR, STATE_CONNECTING = 100 };
enum { ROWS_FIRST = 1, ROWS_LAST = 2, ROWS_MORE = 4 };
enum { ROW_FAVORITE = 1, ROW_ONLINE = 2, ROW_SELECTED = 4 };
enum { MSG_MINE = 1, MSG_PENDING = 2, MSG_SENT = 4, MSG_CONFIRMED = 8, MSG_FAILED = 16 };
enum {
  CAN_REPLY = 1, CAN_REACT = 2, CAN_OPEN_SENDER = 4, CAN_CHAT = 8,
  CAN_TRACE = 16, CAN_POSITION = 32, CAN_NODEINFO = 64, CAN_TELEMETRY = 128
};
enum { ACTION_TRACE = 1, ACTION_POSITION, ACTION_NODEINFO, ACTION_TELEMETRY };

#if defined(PBL_PLATFORM_APLITE)
#define PAGE_ROWS 8
#define PAGE_BYTES 900
#define CHUNK_BYTES 360
#define INBOX_BYTES 560
#define SEND_TEXT_MAX 160
#else
#define PAGE_ROWS 24
#define PAGE_BYTES 3600
#define CHUNK_BYTES 900
#define INBOX_BYTES 1200
#define SEND_TEXT_MAX 230
#endif

// A screen that asks the phone for things. It hears the answers to its own latest request
// and every push (CMD_SUMMARY, CMD_CHANGED).
typedef struct CommClient {
  struct CommClient *next;
  uint32_t req;       // 0 when nothing is awaited
  AppTimer *timeout;
  void (*on_message)(void *context, int cmd, DictionaryIterator *it);
  // No answer came: text says why.
  void (*on_error)(void *context, const char *text);
  void *context;
} CommClient;

typedef struct {
  uint8_t cmd;
  uint8_t kind;       // CMD_LIST
  uint8_t action;     // CMD_ACTION
  uint8_t react;      // CMD_SEND: 1-based reaction, 0 for text
  uint32_t handle;
  uint32_t cursor;
  uint32_t reply;     // CMD_SEND: the message answered, 0 for none
  char *text;         // copied
} CommRequest;

void comm_init(void);
void comm_deinit(void);
void comm_add(CommClient *client);
void comm_remove(CommClient *client);
void comm_request(CommClient *client, const CommRequest *request);

int32_t comm_int(DictionaryIterator *it, uint32_t key);
// "" when missing. Points into the message, so it lasts only as long as the handler.
const char *comm_str(DictionaryIterator *it, uint32_t key);

// The user's quick messages, separated by newlines. May be "".
const char *comm_canned(void);
