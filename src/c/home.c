#include "ui.h"

enum { ROW_CHANNELS, ROW_DMS, ROW_CONTACTS, ROW_STATUS, ROW_SOURCES, ROW_COUNT };

typedef struct {
  Window *window;
  MenuLayer *menu;
  Bar bar;
  CommClient client;
  int state;
  int unread_channels, unread_dms, sources;
  char text[124];
} Home;

static Home *s_home;

static bool prv_has_notice(const Home *h) { return h->state != STATE_OK; }

static uint16_t prv_rows(MenuLayer *menu, uint16_t section, void *context) {
  Home *h = context;
  if (h->state == STATE_UNCONFIGURED) return 1;
  // A source can only be chosen when there is a choice.
  int rows = h->sources > 1 ? ROW_COUNT : ROW_COUNT - 1;
  return rows + (prv_has_notice(h) ? 1 : 0);
}

static int16_t prv_height(MenuLayer *menu, MenuIndex *index, void *context) {
  Home *h = context;
  if (h->state == STATE_UNCONFIGURED) return layer_get_bounds(menu_layer_get_layer(menu)).size.h;
  if (prv_has_notice(h) && index->row == 0) return SMALL_H * 3;
  return ui_row_height();
}

static void prv_draw(GContext *ctx, const Layer *cell, MenuIndex *index, void *context) {
  Home *h = context;
  bool lit = menu_cell_layer_is_highlighted(cell);
  int row = index->row;
  if (prv_has_notice(h) && row-- == 0) {
    ui_draw_message(ctx, cell, h->text, lit);
    return;
  }
  char subtitle[40] = "";
  switch (row) {
    case ROW_CHANNELS:
      if (h->unread_channels) snprintf(subtitle, sizeof(subtitle), "%d new", h->unread_channels);
      ui_draw_row(ctx, cell, "Channels", subtitle, NULL, 0, lit);
      break;
    case ROW_DMS:
      if (h->unread_dms) snprintf(subtitle, sizeof(subtitle), "%d new", h->unread_dms);
      ui_draw_row(ctx, cell, "Direct chats", subtitle, NULL, 0, lit);
      break;
    case ROW_CONTACTS:
      ui_draw_row(ctx, cell, "Contacts", NULL, NULL, 0, lit);
      break;
    case ROW_STATUS:
      ui_draw_row(ctx, cell, "Status", h->state == STATE_OK ? h->text : NULL, NULL, 0, lit);
      break;
    case ROW_SOURCES:
      ui_draw_row(ctx, cell, "Switch source", NULL, NULL, 0, lit);
      break;
  }
}

static void prv_select(MenuLayer *menu, MenuIndex *index, void *context) {
  Home *h = context;
  int row = index->row;
  if (prv_has_notice(h) && row-- == 0) return;
  switch (row) {
    case ROW_CHANNELS: list_push(LIST_CHANNELS, 0, NULL); break;
    case ROW_DMS: list_push(LIST_DMS, 0, NULL); break;
    case ROW_CONTACTS: list_push(LIST_CONTACTS, 0, NULL); break;
    case ROW_STATUS: detail_push(LIST_STATUS, 0, "Status"); break;
    case ROW_SOURCES: list_push(LIST_SOURCES, 0, NULL); break;
  }
}

static void prv_message(void *context, int cmd, DictionaryIterator *it) {
  Home *h = context;
  if (cmd != CMD_SUMMARY) return;
  bool had_notice = prv_has_notice(h);
  h->state = comm_int(it, MESSAGE_KEY_State);
  h->unread_channels = comm_int(it, MESSAGE_KEY_UnreadCh);
  h->unread_dms = comm_int(it, MESSAGE_KEY_UnreadDm);
  h->sources = comm_int(it, MESSAGE_KEY_Count);
  strncpy(h->text, comm_str(it, MESSAGE_KEY_Text), sizeof(h->text) - 1);
  if (comm_int(it, MESSAGE_KEY_Vibe)) ui_vibe();
  if (!h->menu) return;
  bar_set_title(&h->bar, comm_str(it, MESSAGE_KEY_Title));
  menu_layer_reload_data(h->menu);
  if (had_notice != prv_has_notice(h)) {
    // The notice row came or went: keep the same item selected.
    MenuIndex at = menu_layer_get_selected_index(h->menu);
    int row = (int)at.row + (had_notice ? -1 : 1);
    menu_layer_set_selected_index(h->menu, MenuIndex(0, row < 0 || h->state == STATE_UNCONFIGURED ? 0 : row),
                                  MenuRowAlignCenter, false);
  }
}

static void prv_error(void *context, const char *text) {}

static void prv_no_phone(void *context) {
  Home *h = context;
  if (h->state != STATE_CONNECTING) return;
  h->state = STATE_ERROR;
  strncpy(h->text, connection_service_peek_pebble_app_connection()
          ? "No answer from the Pebble app" : "Phone not connected", sizeof(h->text) - 1);
  if (h->menu) menu_layer_reload_data(h->menu);
}

static void prv_load(Window *window) {
  Home *h = window_get_user_data(window);
  h->menu = menu_layer_create(ui_content_frame(window));
  menu_layer_set_callbacks(h->menu, h, (MenuLayerCallbacks) {
    .get_num_rows = prv_rows,
    .get_cell_height = prv_height,
    .draw_row = prv_draw,
    .select_click = prv_select,
  });
  ui_style_menu(h->menu);
  menu_layer_set_click_config_onto_window(h->menu, window);
  layer_add_child(window_get_root_layer(window), menu_layer_get_layer(h->menu));
  bar_create(&h->bar, window, "MeshMonitor");
  menu_layer_set_selected_index(h->menu, MenuIndex(0, 1), MenuRowAlignCenter, false);
}

static void prv_unload(Window *window) {
  Home *h = window_get_user_data(window);
  comm_remove(&h->client);
  menu_layer_destroy(h->menu);
  bar_destroy(&h->bar);
  window_destroy(window);
  free(h);
  s_home = NULL;
}

static void prv_minute(struct tm *time, TimeUnits units) {
  Window *top = window_stack_get_top_window();
  if (top) layer_mark_dirty(window_get_root_layer(top)); // the title bars show the time
}

void home_push(void) {
  Home *h = s_home = calloc(1, sizeof(Home));
  h->state = STATE_CONNECTING;
  strcpy(h->text, "Connecting\u2026");
  h->client = (CommClient) { .on_message = prv_message, .on_error = prv_error, .context = h };
  comm_add(&h->client);
  h->window = window_create();
  window_set_user_data(h->window, h);
  window_set_window_handlers(h->window, (WindowHandlers) { .load = prv_load, .unload = prv_unload });
  window_stack_push(h->window, true);
  app_timer_register(25000, prv_no_phone, h);
  tick_timer_service_subscribe(MINUTE_UNIT, prv_minute);
}
