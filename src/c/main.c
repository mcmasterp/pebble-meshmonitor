#include <pebble.h>

#define MAX_ITEMS 15
#define MSG_BUF_SIZE 460
#define PRESET_COUNT 4
#define NODE_ACTION_COUNT 4

typedef struct {
  char id[72];
  char title[32];
  char subtitle[36];
} MeshItem;

// Directory state
static MeshItem s_channels[MAX_ITEMS];
static int s_channel_count = 0;

static MeshItem s_contacts[MAX_ITEMS];
static int s_contact_count = 0;

// Active conversation state
static int s_active_type = 1; // 1 = Channel, 2 = Contact
static char s_active_id[72];
static char s_active_title[32];
static char s_thread_text[MSG_BUF_SIZE];

// Dynamic Quick Presets (updated from Clay settings)
static char s_presets[PRESET_COUNT][40] = {
  "Ping / Check-in",
  "Copy that",
  "On my way",
  "Status check?"
};

// Node Action Shortcuts
static const char *s_node_action_labels[NODE_ACTION_COUNT] = {
  "Traceroute",
  "Request Position",
  "Request Telemetry",
  "Toggle Favorite"
};

static const char *s_node_action_keys[NODE_ACTION_COUNT] = {
  "traceroute",
  "position",
  "telemetry",
  "favorite"
};

// Windows & Layers
static Window *s_dir_window;
static MenuLayer *s_dir_menu;

static Window *s_thread_window;
static ScrollLayer *s_scroll_layer;
static TextLayer *s_header_layer;
static TextLayer *s_thread_layer;

static Window *s_reply_window;
static MenuLayer *s_reply_menu;
static DictationSession *s_dictation;

// --- AppMessage Outbound Helpers ---

static void send_request(int cmd, int type, const char *id, const char *text) {
  DictionaryIterator *iter;
  if (app_message_outbox_begin(&iter) == APP_MSG_OK) {
    dict_write_int(iter, MESSAGE_KEY_KEY_CMD, &cmd, sizeof(int), true);
    dict_write_int(iter, MESSAGE_KEY_KEY_TYPE, &type, sizeof(int), true);
    if (id) {
      dict_write_cstring(iter, MESSAGE_KEY_KEY_ID, id);
    }
    if (text) {
      dict_write_cstring(iter, MESSAGE_KEY_KEY_TEXT, text);
    }
    app_message_outbox_send();
  }
}

static void update_thread_display(const char *text) {
  snprintf(s_thread_text, sizeof(s_thread_text), "%s", text);
  if (!s_thread_layer || !s_scroll_layer) return;

  text_layer_set_text(s_thread_layer, s_thread_text);
  GSize max_size = text_layer_get_content_size(s_thread_layer);
  Layer *window_layer = window_get_root_layer(s_thread_window);
  GRect bounds = layer_get_bounds(window_layer);

  int content_h = max_size.h + 24;
  if (content_h < bounds.size.h - 24) {
    content_h = bounds.size.h - 24;
  }
  text_layer_set_size(s_thread_layer, GSize(bounds.size.w - 10, content_h));
  scroll_layer_set_content_size(s_scroll_layer, GSize(bounds.size.w, content_h + 24));
  scroll_layer_set_content_offset(s_scroll_layer, GPointZero, false);
}

// --- Reply & Node Action Window ---

static void dictation_callback(DictationSession *session, DictationSessionStatus status, char *transcription, void *context) {
  if (status == DictationSessionStatusSuccess && transcription) {
    window_stack_pop(true);
    update_thread_display("Sending voice message...");
    send_request(3, s_active_type, s_active_id, transcription);
  }
}

static uint16_t reply_get_num_sections(MenuLayer *menu_layer, void *context) {
  return (s_active_type == 2) ? 2 : 1; // Section 1 holds Node Actions for contacts
}

static uint16_t reply_get_num_rows(MenuLayer *menu_layer, uint16_t section_index, void *context) {
  if (section_index == 0) return 1 + PRESET_COUNT;
  return NODE_ACTION_COUNT;
}

static int16_t reply_get_header_height(MenuLayer *menu_layer, uint16_t section_index, void *context) {
  return MENU_CELL_BASIC_HEADER_HEIGHT;
}

static void reply_draw_header(GContext *ctx, const Layer *cell_layer, uint16_t section_index, void *context) {
  if (section_index == 0) {
    menu_cell_basic_header_draw(ctx, cell_layer, "Send Message");
  } else {
    menu_cell_basic_header_draw(ctx, cell_layer, "Node Actions");
  }
}

static void reply_draw_row(GContext *ctx, const Layer *cell_layer, MenuIndex *cell_index, void *context) {
  if (cell_index->section == 0) {
    if (cell_index->row == 0) {
      menu_cell_basic_draw(ctx, cell_layer, "Voice Dictation", "Speak message", NULL);
    } else {
      menu_cell_basic_draw(ctx, cell_layer, s_presets[cell_index->row - 1], "Quick preset", NULL);
    }
  } else {
    menu_cell_basic_draw(ctx, cell_layer, s_node_action_labels[cell_index->row], "Mesh command", NULL);
  }
}

static void reply_select_click(MenuLayer *menu_layer, MenuIndex *cell_index, void *context) {
  if (cell_index->section == 0) {
    if (cell_index->row == 0) {
      if (s_dictation) {
        dictation_session_start(s_dictation);
      }
    } else {
      const char *msg = s_presets[cell_index->row - 1];
      window_stack_pop(true);
      update_thread_display("Sending preset...");
      send_request(3, s_active_type, s_active_id, msg);
    }
  } else {
    const char *action_key = s_node_action_keys[cell_index->row];
    window_stack_pop(true);
    update_thread_display("Running node action...");
    send_request(4, s_active_type, s_active_id, action_key);
  }
}

static void reply_window_load(Window *window) {
  Layer *window_layer = window_get_root_layer(window);
  GRect bounds = layer_get_bounds(window_layer);

  s_reply_menu = menu_layer_create(bounds);
  menu_layer_set_callbacks(s_reply_menu, NULL, (MenuLayerCallbacks) {
    .get_num_sections = reply_get_num_sections,
    .get_num_rows = reply_get_num_rows,
    .get_header_height = reply_get_header_height,
    .draw_header = reply_draw_header,
    .draw_row = reply_draw_row,
    .select_click = reply_select_click
  });
  menu_layer_set_click_config_onto_window(s_reply_menu, window);
  layer_add_child(window_layer, menu_layer_get_layer(s_reply_menu));
}

static void reply_window_unload(Window *window) {
  menu_layer_destroy(s_reply_menu);
  s_reply_menu = NULL;
}

// --- Thread Window (Read & Trigger Reply/Actions) ---

static void thread_select_click(ClickRecognizerRef recognizer, void *context) {
  window_stack_push(s_reply_window, true);
}

static void thread_up_click(ClickRecognizerRef recognizer, void *context) {
  update_thread_display("Refreshing messages...");
  send_request(2, s_active_type, s_active_id, NULL);
}

static void thread_click_config(void *context) {
  window_single_click_subscribe(BUTTON_ID_SELECT, thread_select_click);
  window_single_click_subscribe(BUTTON_ID_UP, thread_up_click);
}

static void thread_window_load(Window *window) {
  Layer *window_layer = window_get_root_layer(window);
  GRect bounds = layer_get_bounds(window_layer);

  s_header_layer = text_layer_create(GRect(0, 0, bounds.size.w, 22));
  text_layer_set_background_color(s_header_layer, GColorBlack);
  text_layer_set_text_color(s_header_layer, GColorWhite);
  text_layer_set_font(s_header_layer, fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD));
  text_layer_set_text_alignment(s_header_layer, GTextAlignmentCenter);
  text_layer_set_text(s_header_layer, s_active_title);
  layer_add_child(window_layer, text_layer_get_layer(s_header_layer));

  s_scroll_layer = scroll_layer_create(GRect(0, 22, bounds.size.w, bounds.size.h - 22));
  scroll_layer_set_click_config_onto_window(s_scroll_layer, window);
  scroll_layer_set_callbacks(s_scroll_layer, (ScrollLayerCallbacks) {
    .click_config_provider = thread_click_config
  });

  s_thread_layer = text_layer_create(GRect(5, 2, bounds.size.w - 10, 600));
  text_layer_set_font(s_thread_layer, fonts_get_system_font(FONT_KEY_GOTHIC_18));
  text_layer_set_overflow_mode(s_thread_layer, GTextOverflowModeWordWrap);
  scroll_layer_add_child(s_scroll_layer, text_layer_get_layer(s_thread_layer));
  layer_add_child(window_layer, scroll_layer_get_layer(s_scroll_layer));

  if (s_active_type == 2) {
    update_thread_display("Loading messages...\n(SEL: Reply/Actions)");
  } else {
    update_thread_display("Loading messages...\n(SEL: Reply | UP: Refresh)");
  }
  send_request(2, s_active_type, s_active_id, NULL);
}

static void thread_window_unload(Window *window) {
  text_layer_destroy(s_header_layer);
  text_layer_destroy(s_thread_layer);
  scroll_layer_destroy(s_scroll_layer);
  s_header_layer = NULL;
  s_thread_layer = NULL;
  s_scroll_layer = NULL;
}

// --- Directory Window (Channels & Contacts) ---

static uint16_t dir_get_num_sections(MenuLayer *menu_layer, void *context) {
  return 3;
}

static uint16_t dir_get_num_rows(MenuLayer *menu_layer, uint16_t section_index, void *context) {
  if (section_index == 0) return s_channel_count > 0 ? s_channel_count : 1;
  if (section_index == 1) return s_contact_count > 0 ? s_contact_count : 1;
  return 1;
}

static int16_t dir_get_header_height(MenuLayer *menu_layer, uint16_t section_index, void *context) {
  return MENU_CELL_BASIC_HEADER_HEIGHT;
}

static void dir_draw_header(GContext *ctx, const Layer *cell_layer, uint16_t section_index, void *context) {
  if (section_index == 0) menu_cell_basic_header_draw(ctx, cell_layer, "Channels");
  else if (section_index == 1) menu_cell_basic_header_draw(ctx, cell_layer, "Contacts");
  else menu_cell_basic_header_draw(ctx, cell_layer, "System");
}

static void dir_draw_row(GContext *ctx, const Layer *cell_layer, MenuIndex *cell_index, void *context) {
  if (cell_index->section == 0) {
    if (s_channel_count == 0) {
      menu_cell_basic_draw(ctx, cell_layer, "Loading channels...", "Check app settings", NULL);
    } else {
      MeshItem *item = &s_channels[cell_index->row];
      menu_cell_basic_draw(ctx, cell_layer, item->title, item->subtitle, NULL);
    }
  } else if (cell_index->section == 1) {
    if (s_contact_count == 0) {
      menu_cell_basic_draw(ctx, cell_layer, "Loading contacts...", NULL, NULL);
    } else {
      MeshItem *item = &s_contacts[cell_index->row];
      menu_cell_basic_draw(ctx, cell_layer, item->title, item->subtitle, NULL);
    }
  } else {
    menu_cell_basic_draw(ctx, cell_layer, "Refresh Directory", "Sync channels & nodes", NULL);
  }
}

static void dir_select_click(MenuLayer *menu_layer, MenuIndex *cell_index, void *context) {
  if (cell_index->section == 0 && s_channel_count > 0) {
Use code with caution.
MeshItem *item = &s_channels[cell_index->row];
s_active_type = 1;
snprintf(s_active_id, sizeof(s_active_id), "%s", item->id);
snprintf(s_active_title, sizeof(s_active_title), "%s", item->title);
window_stack_push(s_thread_window, true);
} else if (cell_index->section == 1 && s_contact_count > 0) {
MeshItem *item = &s_contacts[cell_index->row];
s_active_type = 2;
snprintf(s_active_id, sizeof(s_active_id), "%s", item->id);
snprintf(s_active_title, sizeof(s_active_title), "%s", item->title);
window_stack_push(s_thread_window, true);
} else if (cell_index->section == 2) {
s_channel_count = 0;
s_contact_count = 0;
menu_layer_reload_data(s_dir_menu);
send_request(1, 0, NULL, NULL);
}
}
static void dir_window_load(Window *window) {
Layer *window_layer = window_get_root_layer(window);
GRect bounds = layer_get_bounds(window_layer);
s_dir_menu = menu_layer_create(bounds);
menu_layer_set_callbacks(s_dir_menu, NULL, (MenuLayerCallbacks) {
.get_num_sections = dir_get_num_sections,
.get_num_rows = dir_get_num_rows,
.get_header_height = dir_get_header_height,
.draw_header = dir_draw_header,
.draw_row = dir_draw_row,
.select_click = dir_select_click
});
menu_layer_set_click_config_onto_window(s_dir_menu, window);
layer_add_child(window_layer, menu_layer_get_layer(s_dir_menu));
}
static void dir_window_unload(Window *window) {
menu_layer_destroy(s_dir_menu);
s_dir_menu = NULL;
}
// --- AppMessage Inbox Handler ---
static void inbox_received_callback(DictionaryIterator *iter, void *context) {
Tuple *cmd_t = dict_find(iter, MESSAGE_KEY_KEY_CMD);
if (!cmd_t) return;
int cmd = cmd_t->value->int32;
if (cmd == 10) {
Tuple *type_t = dict_find(iter, MESSAGE_KEY_KEY_TYPE);
Tuple *idx_t = dict_find(iter, MESSAGE_KEY_KEY_INDEX);
Tuple *tot_t = dict_find(iter, MESSAGE_KEY_KEY_TOTAL);
Tuple *id_t = dict_find(iter, MESSAGE_KEY_KEY_ID);
Tuple *title_t = dict_find(iter, MESSAGE_KEY_KEY_TITLE);
Tuple *sub_t = dict_find(iter, MESSAGE_KEY_KEY_SUBTITLE);
if (!type_t || !idx_t || !tot_t) return;
int type = type_t->value->int32;
int idx = idx_t->value->int32;
int tot = tot_t->value->int32;
if (tot == 0) return;
if (type == 1 && idx < MAX_ITEMS && id_t && title_t) {
if (idx == 0) s_channel_count = 0;
snprintf(s_channels[idx].id, sizeof(s_channels[idx].id), "%s", id_t->value->cstring);
snprintf(s_channels[idx].title, sizeof(s_channels[idx].title), "%s", title_t->value->cstring);
snprintf(s_channels[idx].subtitle, sizeof(s_channels[idx].subtitle), "%s", sub_t ? sub_t->value->cstring : "");
if (idx + 1 > s_channel_count) s_channel_count = idx + 1;
} else if (type == 2 && idx < MAX_ITEMS && id_t && title_t) {
if (idx == 0) s_contact_count = 0;
snprintf(s_contacts[idx].id, sizeof(s_contacts[idx].id), "%s", id_t->value->cstring);
snprintf(s_contacts[idx].title, sizeof(s_contacts[idx].title), "%s", title_t->value->cstring);
snprintf(s_contacts[idx].subtitle, sizeof(s_contacts[idx].subtitle), "%s", sub_t ? sub_t->value->cstring : "");
if (idx + 1 > s_contact_count) s_contact_count = idx + 1;
}
if (s_dir_menu) {
menu_layer_reload_data(s_dir_menu);
}
} else if (cmd == 11) {
Tuple *text_t = dict_find(iter, MESSAGE_KEY_KEY_TEXT);
if (text_t) {
update_thread_display(text_t->value->cstring);
}
} else if (cmd == 12) {
Tuple *text_t = dict_find(iter, MESSAGE_KEY_KEY_TEXT);
if (text_t && window_stack_get_top_window() == s_thread_window) {
update_thread_display(text_t->value->cstring);
}
} else if (cmd == 13) {
Tuple *p_idx_t = dict_find(iter, MESSAGE_KEY_KEY_PRESET_IDX);
Tuple *text_t = dict_find(iter, MESSAGE_KEY_KEY_TEXT);
if (p_idx_t && text_t) {
int p_idx = p_idx_t->value->int32;
if (p_idx >= 0 && p_idx < PRESET_COUNT) {
snprintf(s_presets[p_idx], sizeof(s_presets[p_idx]), "%s", text_t->value->cstring);
}
if (s_reply_menu) {
menu_layer_reload_data(s_reply_menu);
}
}
}
}
static void init(void) {
s_dir_window = window_create();
window_set_window_handlers(s_dir_window, (WindowHandlers) {
.load = dir_window_load,
.unload = dir_window_unload
});
s_thread_window = window_create();
window_set_window_handlers(s_thread_window, (WindowHandlers) {
.load = thread_window_load,
.unload = thread_window_unload
});
s_reply_window = window_create();
window_set_window_handlers(s_reply_window, (WindowHandlers) {
.load = reply_window_load,
.unload = reply_window_unload
});
s_dictation = dictation_session_create(140, dictation_callback, NULL);
app_message_register_inbox_received(inbox_received_callback);
app_message_open(512, 256);
window_stack_push(s_dir_window, true);
}
static void deinit(void) {
if (s_dictation) dictation_session_destroy(s_dictation);
window_destroy(s_reply_window);
window_destroy(s_thread_window);
window_destroy(s_dir_window);
}
int main(void) {
init();
app_event_loop();
deinit();
}
