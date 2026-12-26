#include "ui.h"

// Channels, direct chats, contacts, sources and search results.

typedef struct {
  Window *window;
  MenuLayer *menu;
  Bar bar;
  Toast toast;
  CommClient client;
  RowSet rows;
  uint8_t kind;
  uint32_t cursor;
  bool loaded;
  bool choosing; // a source was picked and the answer is awaited
  char status[124]; // shown instead of rows
  char query[];
} List;

static bool prv_has_search(const List *l) { return PBL_IF_MICROPHONE_ELSE(l->kind == LIST_CONTACTS && !l->cursor, false); }

static void prv_load_page(List *l) {
  comm_request(&l->client, &(CommRequest) {
    .cmd = CMD_LIST, .kind = l->kind, .cursor = l->cursor, .text = l->query[0] ? l->query : NULL });
}

static int prv_count(const List *l) { return l->rows.shown.count; }

static uint16_t prv_rows(MenuLayer *menu, uint16_t section, void *context) {
  List *l = context;
  int data = prv_count(l) ? prv_count(l) + (l->rows.shown.next ? 1 : 0) : 1;
  return data + (prv_has_search(l) ? 1 : 0);
}

static int16_t prv_height(MenuLayer *menu, MenuIndex *index, void *context) { return ui_row_height(); }

static void prv_draw(GContext *ctx, const Layer *cell, MenuIndex *index, void *context) {
  List *l = context;
  bool lit = menu_cell_layer_is_highlighted(cell);
  int row = index->row;
  if (prv_has_search(l) && row-- == 0) {
    ui_draw_row(ctx, cell, "Search by voice", NULL, NULL, 0, lit);
    return;
  }
  if (!prv_count(l)) {
    ui_draw_message(ctx, cell, l->status, lit);
    return;
  }
  if (row >= prv_count(l)) {
    ui_draw_row(ctx, cell, "More\u2026", NULL, NULL, 0, lit);
    return;
  }
  uint8_t flags = row_byte(&l->rows, row, 1);
  char title[48];
  snprintf(title, sizeof(title), "%s%s", flags & ROW_FAVORITE ? "* " : "", row_str(&l->rows, row, 0));
  char when[12];
  ui_format_time(row_time(&l->rows, row), when, sizeof(when));
  ui_draw_row(ctx, cell, title, row_str(&l->rows, row, 1), flags & ROW_SELECTED ? "In use" : when,
              row_byte(&l->rows, row, 0), lit);
}

static void prv_select(MenuLayer *menu, MenuIndex *index, void *context) {
  List *l = context;
  int row = index->row;
  if (prv_has_search(l) && row-- == 0) {
    voice_search();
    return;
  }
  if (!prv_count(l)) {
    if (!l->client.req) { // failed or empty: try again
      strcpy(l->status, "Loading\u2026");
      menu_layer_reload_data(menu);
      prv_load_page(l);
    }
    return;
  }
  if (row >= prv_count(l)) {
    list_push(l->kind, l->rows.shown.next, l->query);
    return;
  }
  uint32_t handle = row_handle(&l->rows, row);
  switch (l->kind) {
    case LIST_CHANNELS:
    case LIST_DMS:
      chat_push(handle, row_str(&l->rows, row, 0));
      break;
    case LIST_CONTACTS:
    case LIST_SEARCH:
      detail_push(0, handle, row_str(&l->rows, row, 0));
      break;
    case LIST_SOURCES:
      l->choosing = true;
      comm_request(&l->client, &(CommRequest) { .cmd = CMD_SOURCE, .handle = handle });
      break;
  }
}

static void prv_error(void *context, const char *text) {
  List *l = context;
  l->choosing = false;
  strncpy(l->status, text, sizeof(l->status) - 1);
  if (prv_count(l)) {
    toast_show(&l->toast, text, false);
  } else {
    menu_layer_reload_data(l->menu);
  }
}

static void prv_message(void *context, int cmd, DictionaryIterator *it) {
  List *l = context;
  switch (cmd) {
    case CMD_ROWS:
      if (!rowset_receive(&l->rows, it)) return;
      l->client.req = 0;
      strcpy(l->status, l->kind == LIST_SEARCH ? "No contact matches" : "Nothing here yet");
      bar_set_title(&l->bar, comm_str(it, MESSAGE_KEY_Title));
      menu_layer_reload_data(l->menu);
      if (!l->loaded) {
        l->loaded = true;
        // The first contact rather than the search row.
        if (prv_has_search(l) && prv_count(l)) {
          menu_layer_set_selected_index(l->menu, MenuIndex(0, 1), MenuRowAlignCenter, false);
        }
      }
      break;
    case CMD_RESULT:
      l->client.req = 0;
      if (!comm_int(it, MESSAGE_KEY_Ok)) {
        prv_error(l, comm_str(it, MESSAGE_KEY_Text));
      } else if (l->choosing) {
        window_stack_remove(l->window, true); // frees l
      }
      break;
    case CMD_CHANGED:
      // New messages change the previews. Lists of nodes are left as they are.
      if ((l->kind == LIST_CHANNELS || l->kind == LIST_DMS) && !l->client.req &&
          window_stack_get_top_window() == l->window) {
        prv_load_page(l);
      }
      break;
  }
}

static void prv_appear(Window *window) {
  List *l = window_get_user_data(window);
  // Coming back from a chat: its unread count is out of date.
  if (l->loaded && !l->client.req && (l->kind == LIST_CHANNELS || l->kind == LIST_DMS)) prv_load_page(l);
}

static void prv_load(Window *window) {
  List *l = window_get_user_data(window);
  l->menu = menu_layer_create(ui_content_frame(window));
  menu_layer_set_callbacks(l->menu, l, (MenuLayerCallbacks) {
    .get_num_rows = prv_rows,
    .get_cell_height = prv_height,
    .draw_row = prv_draw,
    .select_click = prv_select,
  });
  ui_style_menu(l->menu);
  menu_layer_set_click_config_onto_window(l->menu, window);
  layer_add_child(window_get_root_layer(window), menu_layer_get_layer(l->menu));
  static const char *const titles[] = { "", "Channels", "Direct chats", "Contacts", "Sources", "Search" };
  bar_create(&l->bar, window, titles[l->kind]);
  toast_create(&l->toast, window);
  prv_load_page(l);
}

static void prv_unload(Window *window) {
  List *l = window_get_user_data(window);
  comm_remove(&l->client);
  menu_layer_destroy(l->menu);
  bar_destroy(&l->bar);
  toast_destroy(&l->toast);
  rowset_free(&l->rows);
  window_destroy(window);
  free(l);
}

void list_push(uint8_t kind, uint32_t cursor, const char *query) {
  size_t length = query ? strlen(query) : 0;
  List *l = calloc(1, sizeof(List) + length + 1);
  if (!l) return;
  if (length) memcpy(l->query, query, length);
  l->kind = kind;
  l->cursor = cursor;
  l->rows.header = 10;
  l->rows.strings = 2;
  strcpy(l->status, "Loading\u2026");
  l->client = (CommClient) { .on_message = prv_message, .on_error = prv_error, .context = l };
  comm_add(&l->client);
  l->window = window_create();
  window_set_user_data(l->window, l);
  window_set_window_handlers(l->window, (WindowHandlers) {
    .load = prv_load, .appear = prv_appear, .unload = prv_unload });
  window_stack_push(l->window, true);
}

// ---- search by voice ----

#if defined(PBL_MICROPHONE)
static DictationSession *s_dictation;

static void prv_heard(DictationSession *session, DictationSessionStatus status, char *text, void *context) {
  if (status == DictationSessionStatusSuccess) list_push(LIST_SEARCH, 0, text);
}

void voice_search(void) {
  if (!s_dictation) s_dictation = dictation_session_create(64, prv_heard, NULL);
  if (s_dictation) dictation_session_start(s_dictation);
}
#else
void voice_search(void) {}
#endif
