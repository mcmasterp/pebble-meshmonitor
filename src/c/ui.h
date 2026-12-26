#pragma once
#include <pebble.h>
#include "comm.h"

#if PBL_DISPLAY_HEIGHT >= 200
#define UI_BIG 1
#define FONT_TITLE FONT_KEY_GOTHIC_24_BOLD
#define FONT_BODY FONT_KEY_GOTHIC_24
#define FONT_SMALL FONT_KEY_GOTHIC_18
#define FONT_SMALL_BOLD FONT_KEY_GOTHIC_18_BOLD
#define TITLE_H 28
#define SMALL_H 22
#define BAR_H PBL_IF_ROUND_ELSE(34, 24)
#define PAD PBL_IF_ROUND_ELSE(30, 8)
#else
#define UI_BIG 0
#define FONT_TITLE FONT_KEY_GOTHIC_18_BOLD
#define FONT_BODY FONT_KEY_GOTHIC_18
#define FONT_SMALL FONT_KEY_GOTHIC_14
#define FONT_SMALL_BOLD FONT_KEY_GOTHIC_14_BOLD
#define TITLE_H 22
#define SMALL_H 17
#define BAR_H PBL_IF_ROUND_ELSE(26, 18)
#define PAD PBL_IF_ROUND_ELSE(22, 5)
#endif

#define COLOR_ACCENT PBL_IF_COLOR_ELSE(GColorDarkGreen, GColorBlack)
#define TEXT_ALIGN PBL_IF_ROUND_ELSE(GTextAlignmentCenter, GTextAlignmentLeft)

// ---- the title bar at the top of every screen ----
typedef struct {
  Layer *layer;
  char title[42];
} Bar;
void bar_create(Bar *bar, Window *window, const char *title);
void bar_set_title(Bar *bar, const char *title);
void bar_destroy(Bar *bar);
GRect ui_content_frame(Window *window);

// ---- a line that shows at the bottom for a moment ----
typedef struct {
  TextLayer *layer;
  AppTimer *timer;
  char text[124];
} Toast;
void toast_create(Toast *toast, Window *window);
void toast_show(Toast *toast, const char *text, bool stay);
void toast_destroy(Toast *toast);

// ---- a page of rows from the phone ----
// Each row is a fixed header (handle u32, time u32, ...) and then NUL-terminated strings.
typedef struct {
  uint8_t *data;
  uint16_t length;
  uint16_t count;
  uint16_t offset[PAGE_ROWS];
  uint32_t next; // the cursor of the page after this one, 0 when there is none
} Rows;
typedef struct {
  Rows shown;
  Rows incoming;
  uint8_t header; // bytes before the strings
  uint8_t strings;
} RowSet;
// Takes in one CMD_ROWS message. True once the whole page has arrived and replaced `shown`.
bool rowset_receive(RowSet *set, DictionaryIterator *it);
void rowset_free(RowSet *set);
uint32_t row_handle(const RowSet *set, int row);
time_t row_time(const RowSet *set, int row);
uint8_t row_byte(const RowSet *set, int row, int index);
const char *row_str(const RowSet *set, int row, int index);

// "14:05" today, "Tue" within a week, "3 Jan" before that.
void ui_format_time(time_t when, char *out, size_t size);

// A menu cell with a title, a second line, a time and an unread count (0 for none).
void ui_draw_row(GContext *ctx, const Layer *cell, const char *title, const char *subtitle,
                 const char *right, int badge, bool highlighted);
void ui_draw_message(GContext *ctx, const Layer *cell, const char *text, bool highlighted);
int16_t ui_row_height(void);
void ui_style_menu(MenuLayer *menu);
void ui_vibe(void);

// ---- screens ----
void home_push(void);
void list_push(uint8_t kind, uint32_t cursor, const char *query);
void chat_push(uint32_t handle, const char *title);
void detail_push(uint8_t kind, uint32_t handle, const char *title); // kind: LIST_STATUS, or 0 for a handle
// Asks for a message and hands it to on_text. The caller's window must stay on the stack below.
typedef void (*ComposeCallback)(void *context, const char *text);
void compose_push(const char *to, ComposeCallback on_text, void *context);
// Search by voice. Does nothing on a watch without a microphone.
void voice_search(void);
