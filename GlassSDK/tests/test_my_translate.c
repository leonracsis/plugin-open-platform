#include <assert.h>
#include <stdio.h>
#include <string.h>
#include "../examples/my_translate/my_translate.c"

static unsigned char root_object, font_object, children[16];
static unsigned created, cleaned, exits;
static uint8_t last_message[4];
static gm_plugin_bt_channel_t last_channel;
static char translation_shown[TEXT_LIMIT + 1U];
static int16_t translation_height;

static gm_plugin_lvgl_obj_t *root_get(void) { return (void *)&root_object; }
static gm_plugin_lvgl_obj_t *create(gm_plugin_lvgl_obj_t *parent)
{ assert(parent && created < sizeof(children)); return (void *)&children[created++]; }
static void clean(gm_plugin_lvgl_obj_t *object)
{ assert(object == root_get()); ++cleaned; }
static void flag(gm_plugin_lvgl_obj_t *object, gm_plugin_lvgl_flag_t value)
{ (void)object; (void)value; }
static void size(gm_plugin_lvgl_obj_t *object, gm_plugin_lvgl_coord_t width,
                 gm_plugin_lvgl_coord_t height)
{ (void)width; if (object == (void *)&children[6]) translation_height = height; }
static void pos(gm_plugin_lvgl_obj_t *object, gm_plugin_lvgl_coord_t x,
                gm_plugin_lvgl_coord_t y)
{ (void)object; (void)x; (void)y; }
static void align(gm_plugin_lvgl_obj_t *object, gm_plugin_lvgl_align_t a,
                  gm_plugin_lvgl_coord_t x, gm_plugin_lvgl_coord_t y)
{ (void)object; (void)a; (void)x; (void)y; }
static void style(gm_plugin_lvgl_obj_t *object, gm_plugin_lvgl_style_prop_t p,
                  gm_plugin_lvgl_style_value_t v, gm_plugin_lvgl_selector_t a)
{ (void)object; (void)p; (void)v; (void)a; }
static void set_text(gm_plugin_lvgl_obj_t *object, const char *text)
{ if (object == s.translation_label) strcpy(translation_shown, text); }
static void mode(gm_plugin_lvgl_obj_t *object, gm_plugin_lvgl_label_mode_t v)
{ (void)object; (void)v; }
static gm_plugin_lvgl_coord_t font_height(const gm_plugin_lvgl_font_t *font)
{ assert(font == (void *)&font_object); return 24; }
static uint32_t next_line(const char *text, const gm_plugin_lvgl_font_t *font,
                          gm_plugin_lvgl_coord_t letter, gm_plugin_lvgl_coord_t width,
                          gm_plugin_lvgl_coord_t *used, gm_plugin_lvgl_text_flag_t flags)
{
    uint32_t count = 0;
    assert(font == (void *)&font_object && letter == 0 && width > 0 && flags == 0);
    if (used) *used = 0;
    while (text[count] && count < 8U) ++count;
    return count;
}
static gm_plugin_result_t display(gm_plugin_display_info_t *info)
{ info->width = 600; info->height = 350; return GM_PLUGIN_OK; }
static gm_plugin_result_t extension(gm_plugin_extension_id_t id, const void **api)
{ (void)id; *api = NULL; return GM_PLUGIN_ENOTSUP; }
static gm_plugin_result_t send(gm_plugin_bt_channel_t channel,
                               const void *data, uint32_t length)
{
    assert(length <= sizeof(last_message));
    last_channel = channel;
    memcpy(last_message, data, length);
    return GM_PLUGIN_OK;
}
static void exit_app(void) { ++exits; }

int main(void)
{
    gm_plugin_lvgl_api_t lvgl = {0};
    gm_plugin_host_api_t host = {0};
    gm_plugin_descriptor_t descriptor = {0};
    gm_plugin_event_t event = {0};
    const char *original = "Hello, where is the station?";
    const char *translated = "Go straight and then turn left at the next street.";
    uint8_t packet[200] = {1U, 11U, 1U, 3U, 1U, 0U, 1U};
    uint32_t length = 9U;

    lvgl.struct_size = sizeof(lvgl); lvgl.api_version = GM_PLUGIN_LVGL_API_MIN_VERSION;
    lvgl.root_get = root_get; lvgl.obj_create = create; lvgl.label_create = create;
    lvgl.obj_clean = clean; lvgl.obj_set_size = size; lvgl.obj_set_pos = pos;
    lvgl.obj_align = align; lvgl.obj_add_flag = flag; lvgl.obj_clear_flag = flag;
    lvgl.style_set = style; lvgl.label_set_text = set_text;
    lvgl.label_set_long_mode = mode; lvgl.font_default = (void *)&font_object;
    lvgl.font_get_line_height = font_height; lvgl.text_get_next_line = next_line;
    host.struct_size = sizeof(host); host.abi_version = GM_PLUGIN_ABI_MIN_VERSION;
    host.capabilities = GM_PLUGIN_CAP_BUTTON | GM_PLUGIN_CAP_BLUETOOTH;
    host.graphics.lvgl = &lvgl; host.display_get_info = display;
    host.extension_get = extension; host.bt_send = send; host.app_exit = exit_app;
    descriptor.struct_size = sizeof(descriptor);
    assert(gm_plugin_entry(&host, &descriptor) == GM_PLUGIN_OK);
    assert(descriptor.on_start(descriptor.context) == GM_PLUGIN_OK);
    assert(translation_height > 100);
    assert(strcmp(translation_shown, "Waiting for translation…") == 0);

    packet[7] = (uint8_t)strlen(original); packet[8] = (uint8_t)strlen(translated);
    memcpy(packet + length, original, packet[7]); length += packet[7];
    memcpy(packet + length, translated, packet[8]); length += packet[8];
    event.struct_size = sizeof(event); event.type = GM_PLUGIN_EVENT_BT_MESSAGE;
    event.data.bt.channel = STATE_CHANNEL; event.data.bt.data = packet;
    event.data.bt.length = length;
    assert(descriptor.on_event(descriptor.context, &event));
    assert(last_channel == ACK_CHANNEL && last_message[1] == 11U && last_message[3] == 0U);
    assert(strcmp(s.translated, translated) == 0 && strcmp(translation_shown, translated) == 0);
    packet[8] = 181U;
    assert(descriptor.on_event(descriptor.context, &event));
    assert(last_message[3] == 1U && strcmp(s.translated, translated) == 0);
    packet[8] = (uint8_t)strlen(translated);
    assert(descriptor.on_event(descriptor.context, &event));
    assert(last_message[3] == 0U);
    packet[9] = 0xffU;
    assert(descriptor.on_event(descriptor.context, &event));
    assert(last_message[3] == 1U && strcmp(s.original, original) == 0);
    packet[9] = 'J';
    assert(descriptor.on_event(descriptor.context, &event));
    assert(last_message[3] == 0U && s.original[0] == 'J');

    event.type = GM_PLUGIN_EVENT_BUTTON;
    event.data.button.button = GM_PLUGIN_BUTTON_PRIMARY;
    event.data.button.action = GM_PLUGIN_BUTTON_ACTION_SINGLE;
    assert(descriptor.on_event(descriptor.context, &event));
    assert(last_channel == CONTROL_CHANNEL && last_message[2] == 1U);
    descriptor.on_loop(descriptor.context, 600U);
    assert(last_channel == CONTROL_CHANNEL && s.attempts == 2U);
    uint8_t ack[4] = {1U, s.control_sequence, 1U, 0U};
    event.type = GM_PLUGIN_EVENT_BT_MESSAGE; event.data.bt.channel = ACK_CHANNEL;
    event.data.bt.data = ack; event.data.bt.length = sizeof(ack);
    assert(descriptor.on_event(descriptor.context, &event) && !s.pending);
    event.type = GM_PLUGIN_EVENT_BUTTON;
    event.data.button.button = GM_PLUGIN_BUTTON_PRIMARY;
    event.data.button.action = GM_PLUGIN_BUTTON_ACTION_DOUBLE;
    assert(descriptor.on_event(descriptor.context, &event) && last_message[2] == 2U);
    s.pending = false;
    event.data.button.action = GM_PLUGIN_BUTTON_ACTION_TRIPLE;
    assert(descriptor.on_event(descriptor.context, &event) && last_message[2] == 3U);
    event.data.button.action = GM_PLUGIN_BUTTON_ACTION_LONG;
    assert(descriptor.on_event(descriptor.context, &event) && exits == 1U);
    event.data.button.button = GM_PLUGIN_BUTTON_SCROLL_DOWN;
    event.data.button.action = GM_PLUGIN_BUTTON_ACTION_TRIGGER;
    assert(descriptor.on_event(descriptor.context, &event) && s.scroll_offset > 0U);
    assert(strcmp(translation_shown, translated) != 0);
    descriptor.on_stop(descriptor.context);
    assert(cleaned == 1U && s.screen == NULL && !s.pending);
    puts("MemoTranslate native checks passed");
    return 0;
}
