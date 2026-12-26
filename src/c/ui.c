#include "ui.h"

// ---- title bar ----

static void prv_bar_draw(Layer *layer, GContext *ctx) {
  Bar *bar = *(Bar **)layer_get_data(layer);
  GRect b = layer_get_bounds(layer);
  // Never the colour of a highlighted row, which can sit right below.
  graphics_context_set_fill_color(ctx, PBL_IF_COLOR_ELSE(GColorBlack, GColorWhite));
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  graphics_context_set_text_color(ctx, PBL_IF_COLOR_ELSE(GColorWhite, GColorBlack));
#if !defined(PBL_COLOR)
  graphics_draw_line(ctx, GPoint(0, b.size.h - 1), GPoint(b.size.w, b.size.h - 1));
#endif
  GFont font = fonts_get_system_font(FONT_SMALL_BOLD);
#if defined(PBL_ROUND)
  graphics_draw_text(ctx, bar->title, font, GRect(b.size.w / 4, b.size.h - SMALL_H - 2, b.size.w / 2, SMALL_H),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
#else
  char now[8];
  clock_copy_time_string(now, sizeof(now));
  if (!clock_is_24h_style()) {
    char *space = strchr(now, ' '); // the bar has no room for AM/PM
    if (space) *space = '\0';
  }
  int clock_w = UI_BIG ? 46 : 34;
  int y = (b.size.h - SMALL_H) / 2 - 2;
  graphics_draw_text(ctx, bar->title, font, GRect(PAD, y, b.size.w - 2 * PAD - clock_w - 2, SMALL_H),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  graphics_draw_text(ctx, now, font, GRect(b.size.w - PAD - clock_w, y, clock_w, SMALL_H),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
#endif
}

void bar_create(Bar *bar, Window *window, const char *title) {
  GRect b = layer_get_bounds(window_get_root_layer(window));
  bar->layer = layer_create_with_data(GRect(0, 0, b.size.w, BAR_H), sizeof(Bar *));
  *(Bar **)layer_get_data(bar->layer) = bar;
  layer_set_update_proc(bar->layer, prv_bar_draw);
  layer_add_child(window_get_root_layer(window), bar->layer);
  bar_set_title(bar, title);
}

void bar_set_title(Bar *bar, const char *title) {
  strncpy(bar->title, title, sizeof(bar->title) - 1);
  bar->title[sizeof(bar->title) - 1] = '\0';
  layer_mark_dirty(bar->layer);
}

void bar_destroy(Bar *bar) { layer_destroy(bar->layer); }

GRect ui_content_frame(Window *window) {
  GRect b = layer_get_bounds(window_get_root_layer(window));
  return GRect(0, BAR_H, b.size.w, b.size.h - BAR_H);
}

// ---- toast ----

void toast_create(Toast *toast, Window *window) {
  GRect b = layer_get_bounds(window_get_root_layer(window));
  toast->layer = text_layer_create(GRect(0, b.size.h, b.size.w, 1));
  text_layer_set_background_color(toast->layer, GColorBlack);
  text_layer_set_text_color(toast->layer, GColorWhite);
  text_layer_set_font(toast->layer, fonts_get_system_font(FONT_SMALL_BOLD));
  text_layer_set_text_alignment(toast->layer, GTextAlignmentCenter);
  text_layer_set_overflow_mode(toast->layer, GTextOverflowModeTrailingEllipsis);
  layer_set_hidden(text_layer_get_layer(toast->layer), true);
  layer_add_child(window_get_root_layer(window), text_layer_get_layer(toast->layer));
  toast->timer = NULL;
}

static void prv_toast_hide(void *context) {
  Toast *toast = context;
  toast->timer = NULL;
  layer_set_hidden(text_layer_get_layer(toast->layer), true);
}

void toast_show(Toast *toast, const char *text, bool stay) {
  strncpy(toast->text, text, sizeof(toast->text) - 1);
  toast->text[sizeof(toast->text) - 1] = '\0';
  Layer *layer = text_layer_get_layer(toast->layer);
  GRect screen = layer_get_bounds(window_get_root_layer(layer_get_window(layer)));
  // On a round screen the bottom is narrow, so the band sits higher and wraps earlier.
  int side = PBL_IF_ROUND_ELSE(screen.size.w / 5, 0);
  GSize size = graphics_text_layout_get_content_size(toast->text, fonts_get_system_font(FONT_SMALL_BOLD),
      GRect(0, 0, screen.size.w - 2 * side, SMALL_H * 4), GTextOverflowModeWordWrap, GTextAlignmentCenter);
  int height = size.h + 8 + PBL_IF_ROUND_ELSE(SMALL_H, 0);
  layer_set_frame(layer, GRect(0, screen.size.h - height, screen.size.w, height));
  layer_set_bounds(layer, GRect(side, 0, screen.size.w - 2 * side, height));
  text_layer_set_text(toast->layer, toast->text);
  layer_set_hidden(layer, false);
  if (toast->timer) app_timer_cancel(toast->timer);
  toast->timer = stay ? NULL : app_timer_register(3500, prv_toast_hide, toast);
}

void toast_destroy(Toast *toast) {
  if (toast->timer) app_timer_cancel(toast->timer);
  text_layer_destroy(toast->layer);
}

// ---- rows ----

static void prv_rows_free(Rows *rows) {
  free(rows->data);
  memset(rows, 0, sizeof(*rows));
}

void rowset_free(RowSet *set) {
  prv_rows_free(&set->shown);
  prv_rows_free(&set->incoming);
}

static void prv_append(RowSet *set, const uint8_t *bytes, uint16_t length) {
  Rows *rows = &set->incoming;
  uint8_t *grown = realloc(rows->data, rows->length + length);
  if (!grown) return; // shows the rows that did fit
  rows->data = grown;
  memcpy(rows->data + rows->length, bytes, length);
  uint16_t at = rows->length;
  uint16_t end = rows->length = at + length;
  while (at < end && rows->count < PAGE_ROWS) {
    uint32_t p = at + set->header;
    for (int s = 0; s < set->strings; s++) {
      while (p < end && rows->data[p]) p++;
      p++;
    }
    if (p > end) break; // not a whole row
    rows->offset[rows->count++] = at;
    at = p;
  }
}

bool rowset_receive(RowSet *set, DictionaryIterator *it) {
  int flags = comm_int(it, MESSAGE_KEY_Flags);
  if (flags & ROWS_FIRST) prv_rows_free(&set->incoming);
  Tuple *data = dict_find(it, MESSAGE_KEY_Data);
  if (data && data->type == TUPLE_BYTE_ARRAY) prv_append(set, data->value->data, data->length);
  if (!(flags & ROWS_LAST)) return false;
  set->incoming.next = comm_int(it, MESSAGE_KEY_Next);
  prv_rows_free(&set->shown);
  set->shown = set->incoming;
  memset(&set->incoming, 0, sizeof(Rows));
  return true;
}

static const uint8_t *prv_row(const RowSet *set, int row) { return set->shown.data + set->shown.offset[row]; }

static uint32_t prv_u32(const uint8_t *p) {
  return p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}

uint32_t row_handle(const RowSet *set, int row) { return prv_u32(prv_row(set, row)); }
time_t row_time(const RowSet *set, int row) { return prv_u32(prv_row(set, row) + 4); }
uint8_t row_byte(const RowSet *set, int row, int index) { return prv_row(set, row)[8 + index]; }

const char *row_str(const RowSet *set, int row, int index) {
  const char *s = (const char *)prv_row(set, row) + set->header;
  while (index-- > 0) s += strlen(s) + 1;
  return s;
}

// ---- drawing ----

void ui_format_time(time_t when, char *out, size_t size) {
  out[0] = '\0';
  if (!when) return;
  time_t now = time(NULL);
  struct tm today = *localtime(&now);
  struct tm t = *localtime(&when);
  if (t.tm_yday == today.tm_yday && t.tm_year == today.tm_year) {
    strftime(out, size, clock_is_24h_style() ? "%H:%M" : "%l:%M", &t);
    if (out[0] == ' ') memmove(out, out + 1, strlen(out));
  } else if (now - when < 6 * SECONDS_PER_DAY) {
    strftime(out, size, "%a", &t);
  } else {
    strftime(out, size, "%e %b", &t);
    if (out[0] == ' ') memmove(out, out + 1, strlen(out));
  }
}

int16_t ui_row_height(void) { return TITLE_H + SMALL_H + (UI_BIG ? 8 : 6); }

#if !defined(PBL_ROUND)
static int prv_width(const char *text, GFont font) {
  return graphics_text_layout_get_content_size(text, font, GRect(0, 0, 200, 40), GTextOverflowModeFill,
                                               GTextAlignmentLeft).w;
}
#endif

void ui_draw_row(GContext *ctx, const Layer *cell, const char *title, const char *subtitle,
                 const char *right, int badge, bool highlighted) {
  GRect b = layer_get_bounds(cell);
  GColor ink = highlighted ? GColorWhite : GColorBlack;
  GFont small = fonts_get_system_font(FONT_SMALL);
  int title_w = b.size.w - 2 * PAD;
  bool has_subtitle = subtitle && subtitle[0];
  int y = has_subtitle ? 0 : (b.size.h - TITLE_H) / 2 - 2;
  graphics_context_set_text_color(ctx, ink);

#if defined(PBL_ROUND)
  // Centred text has no free corner, so the count joins the title.
  char joined[52];
  if (badge) {
    snprintf(joined, sizeof(joined), "(%d) %s", badge, title);
    title = joined;
  }
#else
  if (right && right[0]) {
    int w = prv_width(right, small) + 2;
    graphics_draw_text(ctx, right, small, GRect(b.size.w - PAD - w, y + (UI_BIG ? 5 : 3), w, SMALL_H),
                       GTextOverflowModeFill, GTextAlignmentRight, NULL);
    title_w -= w + 4;
  }
#endif
  graphics_draw_text(ctx, title, fonts_get_system_font(FONT_TITLE), GRect(PAD, y - 2, title_w, TITLE_H),
                     GTextOverflowModeTrailingEllipsis, TEXT_ALIGN, NULL);
  int sub_w = b.size.w - 2 * PAD;
#if !defined(PBL_ROUND)
  if (badge) {
    char count[5];
    snprintf(count, sizeof(count), "%d", badge);
    GFont bold = fonts_get_system_font(FONT_SMALL_BOLD);
    int w = prv_width(count, bold) + 10;
    int by = has_subtitle ? TITLE_H : y + 3;
    GRect pill = GRect(b.size.w - PAD - w, by + 2, w, SMALL_H);
    graphics_context_set_fill_color(ctx, highlighted ? GColorWhite : PBL_IF_COLOR_ELSE(GColorOrange, GColorBlack));
    graphics_fill_rect(ctx, pill, SMALL_H / 2, GCornersAll);
    graphics_context_set_text_color(ctx, highlighted ? GColorBlack : PBL_IF_COLOR_ELSE(GColorBlack, GColorWhite));
    graphics_draw_text(ctx, count, bold, GRect(pill.origin.x, pill.origin.y - (UI_BIG ? 2 : 1), w, SMALL_H),
                       GTextOverflowModeFill, GTextAlignmentCenter, NULL);
    graphics_context_set_text_color(ctx, ink);
    sub_w -= w + 4;
  }
#endif
  if (has_subtitle) {
    graphics_draw_text(ctx, subtitle, small, GRect(PAD, TITLE_H, sub_w, SMALL_H),
                       GTextOverflowModeTrailingEllipsis, TEXT_ALIGN, NULL);
  }
}

void ui_draw_message(GContext *ctx, const Layer *cell, const char *text, bool highlighted) {
  GRect b = layer_get_bounds(cell);
  GFont font = fonts_get_system_font(FONT_SMALL);
  GRect box = GRect(PAD, 0, b.size.w - 2 * PAD, b.size.h);
  GSize size = graphics_text_layout_get_content_size(text, font, box, GTextOverflowModeWordWrap,
                                                     GTextAlignmentCenter);
  box.origin.y = (b.size.h - size.h) / 2 - 3;
  graphics_context_set_text_color(ctx, highlighted ? GColorWhite : GColorBlack);
  graphics_draw_text(ctx, text, font, box, GTextOverflowModeWordWrap, GTextAlignmentCenter, NULL);
}

void ui_style_menu(MenuLayer *menu) {
  menu_layer_set_highlight_colors(menu, COLOR_ACCENT, GColorWhite);
#if defined(PBL_ROUND)
  menu_layer_set_center_focused(menu, true);
#endif
}

void ui_vibe(void) {
#if !defined(PBL_PLATFORM_APLITE)
  if (quiet_time_is_active()) return;
#endif
  vibes_short_pulse();
}
