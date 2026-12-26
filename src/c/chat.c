#include "ui.h"

// One conversation: oldest message at the top, "Write a message" below the newest.

#define TEXT_LINES 7 // a longer message is cut here and read in full on its own screen
#define LINE_H (UI_BIG ? 28 : 21)

typedef struct {
  Window *window;
  MenuLayer *menu;
  Bar bar;
  Toast toast;
  CommClient client; // loads pages
  CommClient sender; // sends, so that a reload can't lose a send's answer
  RowSet rows;
  int16_t heights[PAGE_ROWS];
  uint32_t handle;
  uint32_t cursor; // 0 for the newest page
  bool loaded;
  bool stale;
  char status[124];
} Chat;

static int prv_count(const Chat *c) { return c->rows.shown.count; }
static bool prv_has_older(const Chat *c) { return c->rows.shown.next != 0; }

static void prv_fetch(Chat *c, uint32_t cursor) {
  c->cursor = cursor;
  c->stale = false;
  comm_request(&c->client, &(CommRequest) { .cmd = CMD_CHAT, .handle = c->handle, .cursor = cursor });
}

// Rows: [Older], messages (or one status line), [Write a message | Newest messages]
static uint16_t prv_rows(MenuLayer *menu, uint16_t section, void *context) {
  Chat *c = context;
  return (prv_has_older(c) ? 1 : 0) + (prv_count(c) ? prv_count(c) : 1) + 1;
}

typedef enum { AT_OLDER, AT_MESSAGE, AT_STATUS, AT_BOTTOM } At;

static At prv_at(const Chat *c, int row, int *message) {
  if (prv_has_older(c) && row-- == 0) return AT_OLDER;
  *message = row;
  if (row == (prv_count(c) ? prv_count(c) : 1)) return AT_BOTTOM;
  return prv_count(c) ? AT_MESSAGE : AT_STATUS;
}

static const char *prv_state(uint8_t flags) {
  if (flags & MSG_FAILED) return "Not acknowledged";
  if (flags & MSG_CONFIRMED) return "Received";
  if (flags & MSG_PENDING) return "Sending\u2026";
  return "";
}

static int prv_text_width(const Chat *c) {
  return layer_get_bounds(menu_layer_get_layer(c->menu)).size.w - 2 * PAD;
}

static int prv_text_height(const Chat *c, int row) {
  return graphics_text_layout_get_content_size(row_str(&c->rows, row, 1), fonts_get_system_font(FONT_BODY),
      GRect(0, 0, prv_text_width(c), TEXT_LINES * LINE_H), GTextOverflowModeTrailingEllipsis, TEXT_ALIGN).h;
}

static bool prv_has_footer(const Chat *c, int row) {
  return row_str(&c->rows, row, 2)[0] || prv_state(row_byte(&c->rows, row, 0))[0];
}

static void prv_measure(Chat *c) {
  for (int i = 0; i < prv_count(c); i++) {
    c->heights[i] = SMALL_H + prv_text_height(c, i) + (prv_has_footer(c, i) ? SMALL_H : 0) + 9;
  }
}

static int16_t prv_height(MenuLayer *menu, MenuIndex *index, void *context) {
  Chat *c = context;
  int message;
  switch (prv_at(c, index->row, &message)) {
    case AT_MESSAGE: return c->heights[message];
    case AT_STATUS: return SMALL_H * 3;
    default: return TITLE_H + 12;
  }
}

static void prv_draw_chat_message(Chat *c, GContext *ctx, const Layer *cell, int row, bool lit) {
  GRect b = layer_get_bounds(cell);
  int w = b.size.w - 2 * PAD;
  uint8_t flags = row_byte(&c->rows, row, 0);
  GFont small = fonts_get_system_font(FONT_SMALL);
  char when[12];
  ui_format_time(row_time(&c->rows, row), when, sizeof(when));
#if defined(PBL_COLOR)
  if (!lit) {
    graphics_context_set_fill_color(ctx, flags & MSG_MINE ? GColorMintGreen : GColorWhite);
    graphics_fill_rect(ctx, b, 0, GCornerNone);
  }
  GColor name = lit ? GColorWhite : flags & MSG_MINE ? GColorDarkGreen : GColorCobaltBlue;
  GColor bad = lit ? GColorWhite : GColorDarkCandyAppleRed;
#else
  GColor name = lit ? GColorWhite : GColorBlack;
  GColor bad = name;
#endif
  graphics_context_set_text_color(ctx, name);
#if defined(PBL_ROUND)
  char head[48];
  snprintf(head, sizeof(head), "%s  %s", row_str(&c->rows, row, 0), when);
  graphics_draw_text(ctx, head, fonts_get_system_font(FONT_SMALL_BOLD), GRect(PAD, 0, w, SMALL_H),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
#else
  int when_w = UI_BIG ? 50 : 38;
  graphics_draw_text(ctx, row_str(&c->rows, row, 0), fonts_get_system_font(FONT_SMALL_BOLD),
                     GRect(PAD, 0, w - when_w, SMALL_H), GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  graphics_draw_text(ctx, when, small, GRect(b.size.w - PAD - when_w, 0, when_w, SMALL_H),
                     GTextOverflowModeFill, GTextAlignmentRight, NULL);
#endif
  bool footer = prv_has_footer(c, row);
  graphics_context_set_text_color(ctx, lit ? GColorWhite : GColorBlack);
  graphics_draw_text(ctx, row_str(&c->rows, row, 1), fonts_get_system_font(FONT_BODY),
                     GRect(PAD, SMALL_H - 3, w, b.size.h - SMALL_H - (footer ? SMALL_H : 0) - 2),
                     GTextOverflowModeTrailingEllipsis, TEXT_ALIGN, NULL);
  if (footer) {
    char line[64];
    const char *state = prv_state(flags), *reactions = row_str(&c->rows, row, 2);
    snprintf(line, sizeof(line), "%s%s%s", reactions, state[0] && reactions[0] ? "  " : "", state);
    graphics_context_set_text_color(ctx, flags & MSG_FAILED ? bad : lit ? GColorWhite : GColorBlack);
    graphics_draw_text(ctx, line, small, GRect(PAD, b.size.h - SMALL_H - 4, w, SMALL_H),
                       GTextOverflowModeTrailingEllipsis, TEXT_ALIGN, NULL);
  }
}

static void prv_draw(GContext *ctx, const Layer *cell, MenuIndex *index, void *context) {
  Chat *c = context;
  bool lit = menu_cell_layer_is_highlighted(cell);
  int message;
  switch (prv_at(c, index->row, &message)) {
    case AT_OLDER: ui_draw_row(ctx, cell, "Older messages", NULL, NULL, 0, lit); break;
    case AT_STATUS: ui_draw_message(ctx, cell, c->status, lit); break;
    case AT_MESSAGE: prv_draw_chat_message(c, ctx, cell, message, lit); break;
    case AT_BOTTOM:
      ui_draw_row(ctx, cell, c->cursor ? "Newest messages" : "Write a message", NULL, NULL, 0, lit);
      break;
  }
}

static void prv_compose_done(void *context, const char *text) {
  Chat *c = context;
  toast_show(&c->toast, "Sending\u2026", true);
  comm_request(&c->sender, &(CommRequest) { .cmd = CMD_SEND, .handle = c->handle, .text = (char *)text });
}

static void prv_select(MenuLayer *menu, MenuIndex *index, void *context) {
  Chat *c = context;
  int message;
  switch (prv_at(c, index->row, &message)) {
    case AT_OLDER:
      if (c->client.req) return;
      toast_show(&c->toast, "Loading\u2026", false);
      c->loaded = false;
      prv_fetch(c, c->rows.shown.next);
      break;
    case AT_MESSAGE:
      detail_push(0, row_handle(&c->rows, message), row_str(&c->rows, message, 0));
      break;
    case AT_STATUS:
      if (!c->client.req) {
        strcpy(c->status, "Loading\u2026");
        menu_layer_reload_data(menu);
        prv_fetch(c, c->cursor);
      }
      break;
    case AT_BOTTOM:
      if (!c->cursor) {
        compose_push(c->bar.title, prv_compose_done, c);
      } else if (!c->client.req) {
        toast_show(&c->toast, "Loading\u2026", false);
        c->loaded = false;
        prv_fetch(c, 0);
      }
      break;
  }
}

static void prv_page_error(void *context, const char *text) {
  Chat *c = context;
  c->loaded = true;
  strncpy(c->status, text, sizeof(c->status) - 1);
  if (prv_count(c)) {
    toast_show(&c->toast, text, false);
  } else {
    menu_layer_reload_data(c->menu);
  }
}

static void prv_page(Chat *c, DictionaryIterator *it) {
  // Remember what is selected: the page may have moved under it.
  int selected = menu_layer_get_selected_index(c->menu).row, message = 0;
  At was = prv_at(c, selected, &message);
  uint32_t handle = was == AT_MESSAGE ? row_handle(&c->rows, message) : 0;
  if (!rowset_receive(&c->rows, it)) return;
  c->client.req = 0;
  prv_measure(c);
  strcpy(c->status, "No messages yet");
  bar_set_title(&c->bar, comm_str(it, MESSAGE_KEY_Title));
  menu_layer_reload_data(c->menu);
  int older = prv_has_older(c) ? 1 : 0;
  int row = older + (prv_count(c) ? prv_count(c) : 1); // the bottom row
  if (c->loaded && handle) {
    for (int i = 0; i < prv_count(c); i++) {
      if (row_handle(&c->rows, i) == handle) row = older + i;
    }
  } else if (c->loaded && was == AT_OLDER && older) {
    row = 0;
  } else if (c->cursor && prv_count(c)) {
    row--; // an older page opens on its newest message
  }
  c->loaded = true;
  menu_layer_set_selected_index(c->menu, MenuIndex(0, row), PBL_IF_ROUND_ELSE(MenuRowAlignCenter, MenuRowAlignBottom), false);
  if (c->stale && !c->cursor) prv_fetch(c, 0);
}

static void prv_page_message(void *context, int cmd, DictionaryIterator *it) {
  Chat *c = context;
  if (cmd == CMD_ROWS) {
    prv_page(c, it);
  } else if (cmd == CMD_RESULT) {
    c->client.req = 0;
    prv_page_error(c, comm_str(it, MESSAGE_KEY_Text));
  } else if (cmd == CMD_CHANGED && (uint32_t)comm_int(it, MESSAGE_KEY_Handle) == c->handle && !c->cursor) {
    // Reading an older page is not interrupted.
    if (c->client.req) c->stale = true; else prv_fetch(c, 0);
  }
}

static void prv_send_error(void *context, const char *text) {
  Chat *c = context;
  vibes_double_pulse();
  char line[124];
  snprintf(line, sizeof(line), "Not sent: %s", text);
  toast_show(&c->toast, line, true);
}

static void prv_send_message(void *context, int cmd, DictionaryIterator *it) {
  Chat *c = context;
  if (cmd != CMD_RESULT) return;
  c->sender.req = 0;
  if (comm_int(it, MESSAGE_KEY_Ok)) {
    toast_show(&c->toast, comm_str(it, MESSAGE_KEY_Text), false);
  } else {
    prv_send_error(c, comm_str(it, MESSAGE_KEY_Text));
  }
}

static void prv_load(Window *window) {
  Chat *c = window_get_user_data(window);
  c->menu = menu_layer_create(ui_content_frame(window));
  menu_layer_set_callbacks(c->menu, c, (MenuLayerCallbacks) {
    .get_num_rows = prv_rows,
    .get_cell_height = prv_height,
    .draw_row = prv_draw,
    .select_click = prv_select,
  });
  ui_style_menu(c->menu);
  menu_layer_set_click_config_onto_window(c->menu, window);
  layer_add_child(window_get_root_layer(window), menu_layer_get_layer(c->menu));
  char title[sizeof(c->bar.title)];
  strncpy(title, c->bar.title, sizeof(title));
  bar_create(&c->bar, window, title);
  toast_create(&c->toast, window);
  prv_fetch(c, 0);
}

static void prv_unload(Window *window) {
  Chat *c = window_get_user_data(window);
  comm_remove(&c->client);
  comm_remove(&c->sender);
  menu_layer_destroy(c->menu);
  bar_destroy(&c->bar);
  toast_destroy(&c->toast);
  rowset_free(&c->rows);
  window_destroy(window);
  free(c);
}

void chat_push(uint32_t handle, const char *title) {
  Chat *c = calloc(1, sizeof(Chat));
  if (!c) return;
  c->handle = handle;
  c->rows.header = 9;
  c->rows.strings = 3;
  strncpy(c->bar.title, title, sizeof(c->bar.title) - 1);
  strcpy(c->status, "Loading\u2026");
  c->client = (CommClient) { .on_message = prv_page_message, .on_error = prv_page_error, .context = c };
  c->sender = (CommClient) { .on_message = prv_send_message, .on_error = prv_send_error, .context = c };
  comm_add(&c->client);
  comm_add(&c->sender);
  c->window = window_create();
  window_set_user_data(c->window, c);
  window_set_window_handlers(c->window, (WindowHandlers) { .load = prv_load, .unload = prv_unload });
  window_stack_push(c->window, true);
}
