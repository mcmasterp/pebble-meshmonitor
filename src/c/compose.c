#include "ui.h"

// Pick a quick message or dictate one. Dictation has its own confirmation; a quick message gets one here,
// because a mesh send can't be taken back.

typedef struct {
  Window *window;
  MenuLayer *menu;
  Bar bar;
  ComposeCallback on_text;
  void *context;
  char *canned;       // the quick messages, each NUL-terminated
  int canned_count;
  int confirming;     // the quick message being confirmed, or -1
  char title[42];
#if defined(PBL_MICROPHONE)
  DictationSession *dictation;
  char *dictated;
  AppTimer *finish;
#endif
} Compose;

#define VOICE_ROWS PBL_IF_MICROPHONE_ELSE(1, 0)

static const char *prv_canned(const Compose *c, int index) {
  const char *s = c->canned;
  while (index-- > 0) s += strlen(s) + 1;
  return s;
}

static uint16_t prv_rows(MenuLayer *menu, uint16_t section, void *context) {
  Compose *c = context;
  if (c->confirming >= 0) return 2;
  int rows = VOICE_ROWS + c->canned_count;
  return rows ? rows : 1;
}

static int16_t prv_height(MenuLayer *menu, MenuIndex *index, void *context) {
  Compose *c = context;
  int w = layer_get_bounds(menu_layer_get_layer(menu)).size.w - 2 * PAD;
  int canned = c->confirming >= 0 ? (index->row == 0 ? c->confirming : -1) : (int)index->row - VOICE_ROWS;
  if (canned < 0 || canned >= c->canned_count) return TITLE_H + 14;
  return graphics_text_layout_get_content_size(prv_canned(c, canned), fonts_get_system_font(FONT_BODY),
      GRect(0, 0, w, 400), GTextOverflowModeWordWrap, TEXT_ALIGN).h + 14;
}

static void prv_draw(GContext *ctx, const Layer *cell, MenuIndex *index, void *context) {
  Compose *c = context;
  bool lit = menu_cell_layer_is_highlighted(cell);
  GRect b = layer_get_bounds(cell);
  int canned = (int)index->row - VOICE_ROWS;
  if (c->confirming >= 0) {
    if (index->row == 1) {
      ui_draw_row(ctx, cell, "Send now", NULL, NULL, 0, lit);
      return;
    }
    canned = c->confirming;
  } else if (canned < 0) {
    ui_draw_row(ctx, cell, "Speak a message", NULL, NULL, 0, lit);
    return;
  } else if (canned >= c->canned_count) {
    ui_draw_message(ctx, cell, "Add quick messages in settings", lit);
    return;
  }
  graphics_context_set_text_color(ctx, lit ? GColorWhite : GColorBlack);
  graphics_draw_text(ctx, prv_canned(c, canned), fonts_get_system_font(FONT_BODY),
                     GRect(PAD, 2, b.size.w - 2 * PAD, b.size.h - 2), GTextOverflowModeWordWrap, TEXT_ALIGN, NULL);
}

// Closes this screen, then hands over the text: its owner is the screen below.
static void prv_finish(Compose *c, const char *text) {
  ComposeCallback on_text = c->on_text;
  void *context = c->context;
  char *copy = malloc(strlen(text) + 1);
  if (copy) strcpy(copy, text);
  window_stack_remove(c->window, true); // frees c
  if (copy) {
    on_text(context, copy);
    free(copy);
  }
}

static void prv_confirm(Compose *c, int canned) {
  int from = c->confirming;
  c->confirming = canned;
  char title[42];
  snprintf(title, sizeof(title), "To %.36s", c->title);
  bar_set_title(&c->bar, title);
  menu_layer_reload_data(c->menu);
  menu_layer_set_selected_index(c->menu, MenuIndex(0, canned >= 0 ? 1 : from + VOICE_ROWS), MenuRowAlignCenter, false);
}

#if defined(PBL_MICROPHONE)
static void prv_finish_dictated(void *context) {
  Compose *c = context;
  c->finish = NULL;
  prv_finish(c, c->dictated);
}

static void prv_dictated(DictationSession *session, DictationSessionStatus status, char *text, void *context) {
  Compose *c = context;
  if (status != DictationSessionStatusSuccess || c->finish) return;
  c->dictated = malloc(strlen(text) + 1);
  if (!c->dictated) return;
  strcpy(c->dictated, text);
  // Finishing destroys the session, which can't be done from inside its own callback.
  c->finish = app_timer_register(10, prv_finish_dictated, c);
}
#endif

static void prv_select(MenuLayer *menu, MenuIndex *index, void *context) {
  Compose *c = context;
  if (c->confirming >= 0) {
    if (index->row == 1) prv_finish(c, prv_canned(c, c->confirming));
    return;
  }
  int canned = (int)index->row - VOICE_ROWS;
  if (canned < 0) {
#if defined(PBL_MICROPHONE)
    if (!c->dictation) c->dictation = dictation_session_create(SEND_TEXT_MAX, prv_dictated, c);
    if (c->dictation) dictation_session_start(c->dictation);
#endif
  } else if (canned < c->canned_count) {
    prv_confirm(c, canned);
  }
}

static void prv_back(ClickRecognizerRef recognizer, void *context) {
  Compose *c = window_get_user_data(layer_get_window(menu_layer_get_layer(context)));
  if (c->confirming >= 0) prv_confirm(c, -1); else window_stack_remove(c->window, true);
}

static ClickConfigProvider s_menu_clicks;
static void prv_clicks(void *context) {
  s_menu_clicks(context);
  window_single_click_subscribe(BUTTON_ID_BACK, prv_back);
}

static void prv_load(Window *window) {
  Compose *c = window_get_user_data(window);
  c->menu = menu_layer_create(ui_content_frame(window));
  menu_layer_set_callbacks(c->menu, c, (MenuLayerCallbacks) {
    .get_num_rows = prv_rows,
    .get_cell_height = prv_height,
    .draw_row = prv_draw,
    .select_click = prv_select,
  });
  ui_style_menu(c->menu);
  // The menu's own buttons, plus Back, which leaves the confirmation first.
  menu_layer_set_click_config_onto_window(c->menu, window);
  s_menu_clicks = window_get_click_config_provider(window);
  window_set_click_config_provider_with_context(window, prv_clicks, c->menu);
  layer_add_child(window_get_root_layer(window), menu_layer_get_layer(c->menu));
  char title[42];
  snprintf(title, sizeof(title), "To %.36s", c->title);
  bar_create(&c->bar, window, title);
}

static void prv_unload(Window *window) {
  Compose *c = window_get_user_data(window);
#if defined(PBL_MICROPHONE)
  if (c->finish) app_timer_cancel(c->finish);
  if (c->dictation) dictation_session_destroy(c->dictation);
  free(c->dictated);
#endif
  menu_layer_destroy(c->menu);
  bar_destroy(&c->bar);
  free(c->canned);
  window_destroy(window);
  free(c);
}

void compose_push(const char *to, ComposeCallback on_text, void *context) {
  Compose *c = calloc(1, sizeof(Compose));
  if (!c) return;
  c->on_text = on_text;
  c->context = context;
  c->confirming = -1;
  strncpy(c->title, to, sizeof(c->title) - 1);
  const char *canned = comm_canned();
  c->canned = malloc(strlen(canned) + 1);
  if (c->canned && canned[0]) {
    strcpy(c->canned, canned);
    c->canned_count = 1;
    for (char *p = c->canned; *p; p++) {
      if (*p == '\n') {
        *p = '\0';
        c->canned_count++;
      }
    }
  }
  c->window = window_create();
  window_set_user_data(c->window, c);
  window_set_window_handlers(c->window, (WindowHandlers) { .load = prv_load, .unload = prv_unload });
  window_stack_push(c->window, true);
}
