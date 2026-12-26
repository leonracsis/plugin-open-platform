#include "call_ui.h"
#include "gm_plugin_lvgl_api.h"

#define STATE_CHANNEL 19810U
#define CONTROL_CHANNEL 19811U
#define ACK_CHANNEL 19812U
#define VERSION 1U
#define STATE_VERSION 2U
#define TEXT_LIMIT 180U
#define MAX_PACKET (13U + 2U * TEXT_LIMIT)
#define MARGIN 16

typedef struct {
    const gm_plugin_host_api_t *host;
    const gm_plugin_lvgl_api_t *ui;
    gm_plugin_lvgl_obj_t *screen;
    gm_plugin_lvgl_obj_t *header;
    gm_plugin_lvgl_obj_t *microphone;
    gm_plugin_lvgl_obj_t *original_caption;
    gm_plugin_lvgl_obj_t *original_label;
    gm_plugin_lvgl_obj_t *translation_caption;
    gm_plugin_lvgl_obj_t *translation_label;
    gm_plugin_lvgl_obj_t *footer;
    char original[TEXT_LIMIT + 1U];
    char translated[TEXT_LIMIT + 1U];
    uint16_t scroll_offset;
    uint16_t text_width;
    uint8_t mode, status, mic, source, target;
    uint8_t provider, recognition_result, translation_result, phase, state_version;
    uint8_t rendered_recognition, rendered_translation;
    uint8_t last_state_sequence;
    uint32_t last_state_hash;
    uint8_t control_sequence;
    uint8_t pending_action;
    uint8_t attempts;
    uint32_t retry_ms;
    bool state_seen;
    bool pending;
    bool connected;
    bool redraw;
} translate_t;

static translate_t s;
static example_call_ui_t call_ui;
static const char *const codes[8] = {"en", "es", "fr", "nl", "fil", "pt", "zh", "ja"};
static const char *const mic_names[4] = {"None", "Glasses", "iPhone", "Sample"};
static const char *const status_names[6] = {
    "Ready", "Listening", "Translating", "Complete", "Speaking", "Error"
};
static const char *const phase_names[8] = {
    "Ready", "Listening", "Processing audio", "Transcribing", "Translating", "Complete", "Error", "Speaking"
};
static const char *const recognition_captions[4] = {
    "Recognition: Pending", "Recognition: Simulated",
    "Recognition: Google Speech-to-Text", "Recognition: Error"
};
static const char *const translation_captions[4] = {
    "Translation: Pending", "Translation: Simulated",
    "Translation: Google Translate", "Translation: Error"
};

static void append(char **end, const char *source)
{
    while (*source != 0) *(*end)++ = *source++;
    **end = 0;
}

static bool valid_utf8(const uint8_t *data, uint32_t length)
{
    uint32_t i = 0U;
    while (i < length) {
        uint8_t first = data[i++];
        uint32_t continuation;
        uint32_t j;
        if (first == 0U || first < 32U || first == 127U) return false;
        if (first < 128U) continue;
        if (first >= 194U && first <= 223U) continuation = 1U;
        else if (first >= 224U && first <= 239U) continuation = 2U;
        else if (first >= 240U && first <= 244U) continuation = 3U;
        else return false;
        if (continuation > length - i) return false;
        if ((first == 224U && data[i] < 160U) ||
            (first == 237U && data[i] > 159U) ||
            (first == 240U && data[i] < 144U) ||
            (first == 244U && data[i] > 143U)) return false;
        for (j = 0U; j < continuation; ++j)
            if (data[i + j] < 128U || data[i + j] > 191U) return false;
        i += continuation;
    }
    return true;
}

static void copy_text(char *out, const uint8_t *source, uint8_t length)
{
    uint32_t i;
    for (i = 0U; i < length; ++i) out[i] = (char)source[i];
    out[length] = 0;
}

static uint32_t packet_hash(const uint8_t *data, uint32_t length)
{
    uint32_t hash = UINT32_C(2166136261);
    uint32_t i;
    for (i = 0U; i < length; ++i)
        hash = (hash ^ data[i]) * UINT32_C(16777619);
    return hash;
}

static void style_box(gm_plugin_lvgl_obj_t *object)
{
    static const gm_plugin_lvgl_style_prop_t zero[] = {
        GM_PLUGIN_LVGL_STYLE_PAD_TOP, GM_PLUGIN_LVGL_STYLE_PAD_BOTTOM,
        GM_PLUGIN_LVGL_STYLE_PAD_LEFT, GM_PLUGIN_LVGL_STYLE_PAD_RIGHT,
        GM_PLUGIN_LVGL_STYLE_BORDER_WIDTH, GM_PLUGIN_LVGL_STYLE_OUTLINE_WIDTH,
        GM_PLUGIN_LVGL_STYLE_RADIUS
    };
    uint32_t i;
    for (i = 0U; i < sizeof(zero) / sizeof(zero[0]); ++i)
        s.ui->style_set(object, zero[i], gm_plugin_lvgl_style_number(0),
                        GM_PLUGIN_LVGL_SELECTOR_MAIN);
    s.ui->style_set(object, GM_PLUGIN_LVGL_STYLE_BG_OPA,
                    gm_plugin_lvgl_style_number(GM_PLUGIN_LVGL_OPA_COVER),
                    GM_PLUGIN_LVGL_SELECTOR_MAIN);
    s.ui->style_set(object, GM_PLUGIN_LVGL_STYLE_BG_COLOR,
                    gm_plugin_lvgl_style_color(0x00U), GM_PLUGIN_LVGL_SELECTOR_MAIN);
    s.ui->obj_clear_flag(object, GM_PLUGIN_LVGL_FLAG_SCROLLABLE);
}

static gm_plugin_lvgl_obj_t *make_label(int16_t x, int16_t y,
                                        int16_t width, int16_t height,
                                        bool wrap)
{
    gm_plugin_lvgl_style_value_t font = {0};
    gm_plugin_lvgl_obj_t *label = s.ui->label_create(s.screen);
    if (label == NULL) return NULL;
    font.ptr = s.ui->font_default;
    s.ui->obj_set_size(label, width, height);
    s.ui->obj_set_pos(label, x, y);
    s.ui->label_set_long_mode(label, wrap ? GM_PLUGIN_LVGL_LABEL_WRAP :
                              GM_PLUGIN_LVGL_LABEL_DOT);
    s.ui->style_set(label, GM_PLUGIN_LVGL_STYLE_TEXT_FONT,
                    font, GM_PLUGIN_LVGL_SELECTOR_MAIN);
    s.ui->style_set(label, GM_PLUGIN_LVGL_STYLE_TEXT_COLOR,
                    gm_plugin_lvgl_style_color(0xffU), GM_PLUGIN_LVGL_SELECTOR_MAIN);
    s.ui->style_set(label, GM_PLUGIN_LVGL_STYLE_BG_OPA,
                    gm_plugin_lvgl_style_number(GM_PLUGIN_LVGL_OPA_TRANSPARENT),
                    GM_PLUGIN_LVGL_SELECTOR_MAIN);
    s.ui->style_set(label, GM_PLUGIN_LVGL_STYLE_PAD_TOP,
                    gm_plugin_lvgl_style_number(0), GM_PLUGIN_LVGL_SELECTOR_MAIN);
    s.ui->style_set(label, GM_PLUGIN_LVGL_STYLE_PAD_BOTTOM,
                    gm_plugin_lvgl_style_number(0), GM_PLUGIN_LVGL_SELECTOR_MAIN);
    s.ui->style_set(label, GM_PLUGIN_LVGL_STYLE_PAD_LEFT,
                    gm_plugin_lvgl_style_number(0), GM_PLUGIN_LVGL_SELECTOR_MAIN);
    s.ui->style_set(label, GM_PLUGIN_LVGL_STYLE_PAD_RIGHT,
                    gm_plugin_lvgl_style_number(0), GM_PLUGIN_LVGL_SELECTOR_MAIN);
    return label;
}

static void render(void)
{
    char line[64];
    char *end = line;
    uint8_t recognition = s.recognition_result;
    uint8_t translation = s.translation_result;
    if (call_ui.active || s.screen == NULL) { s.redraw = true; return; }
    if (s.provider == 0U) {
        if (recognition == 0U) recognition = 1U;
        if (translation == 0U) translation = 1U;
    }
    line[0] = 0;
    append(&end, s.mode == 0U ? "LISTEN  " : "RESPOND  ");
    append(&end, codes[s.source]); append(&end, " > "); append(&end, codes[s.target]);
    s.ui->label_set_text(s.header, line);
    line[0] = 0; end = line;
    append(&end, "Mic: "); append(&end, mic_names[s.mic]);
    s.ui->label_set_text(s.microphone, line);
    if (s.rendered_recognition != recognition) {
        s.ui->label_set_text(s.original_caption, recognition_captions[recognition]);
        s.rendered_recognition = recognition;
    }
    s.ui->label_set_text(s.original_label, s.original[0] != 0 ? s.original : "Waiting for speech…");
    if (s.rendered_translation != translation) {
        s.ui->label_set_text(s.translation_caption, translation_captions[translation]);
        s.rendered_translation = translation;
    }
    s.ui->label_set_text(s.translation_label,
                         s.translated[0] != 0 ? s.translated + s.scroll_offset : "Waiting for translation…");
    s.ui->label_set_text(s.footer, s.connected ?
        (s.state_version == STATE_VERSION ? phase_names[s.phase] : status_names[s.status]) :
        "Phone disconnected");
    s.redraw = false;
}

static void send_ack(uint8_t sequence, uint8_t kind, uint8_t result)
{
    uint8_t response[4] = {VERSION, sequence, kind, result};
    (void)s.host->bt_send(ACK_CHANNEL, response, sizeof(response));
}

static bool receive_state(const uint8_t *data, uint32_t length)
{
    uint32_t header;
    uint32_t original_length;
    uint32_t translation_length;
    uint32_t hash;
    uint8_t sequence = data != NULL && length >= 2U ? data[1] : 0U;
    if (data == NULL || length < 9U || length > MAX_PACKET ||
        (data[0] != VERSION && data[0] != STATE_VERSION) ||
        data[2] > 1U || data[3] > 5U || data[4] > 3U ||
        data[5] >= 8U || data[6] >= 8U || data[5] == data[6]) {
        send_ack(sequence, 0U, 1U); return true;
    }
    header = data[0] == STATE_VERSION ? 13U : 9U;
    if (length < header || (header == 13U &&
        (data[7] > 1U || data[8] > 3U || data[9] > 3U || data[10] > 7U ||
         (data[7] == 0U && (data[8] == 2U || data[9] == 2U))))) {
        send_ack(sequence, 0U, 1U); return true;
    }
    original_length = data[header - 2U]; translation_length = data[header - 1U];
    if (original_length > TEXT_LIMIT || translation_length > TEXT_LIMIT ||
        (header == 13U &&
         ((data[8] == 2U && original_length == 0U) ||
          (data[9] == 2U && (translation_length == 0U ||
           (data[8] != 1U && data[8] != 2U))))) ||
        length != header + original_length + translation_length ||
        !valid_utf8(data + header, original_length) ||
        !valid_utf8(data + header + original_length, translation_length)) {
        send_ack(sequence, 0U, 1U); return true;
    }
    hash = packet_hash(data, length);
    if (!s.state_seen || s.last_state_sequence != sequence ||
        s.last_state_hash != hash) {
        s.mode = data[2]; s.status = data[3]; s.mic = data[4];
        s.source = data[5]; s.target = data[6];
        s.state_version = data[0];
        if (header == 13U) {
            s.provider = data[7]; s.recognition_result = data[8];
            s.translation_result = data[9]; s.phase = data[10];
        } else {
            s.provider = 0U;
            s.recognition_result = original_length != 0U ? 1U : 0U;
            s.translation_result = translation_length != 0U ? 1U : 0U;
            if (s.status == 5U) s.translation_result = 3U;
            s.phase = 0U;
        }
        copy_text(s.original, data + header, (uint8_t)original_length);
        copy_text(s.translated, data + header + original_length, (uint8_t)translation_length);
        s.scroll_offset = 0U;
        s.last_state_sequence = sequence;
        s.last_state_hash = hash;
        s.state_seen = true;
        render();
    }
    send_ack(sequence, 0U, 0U);
    return true;
}

static bool send_control(uint8_t action)
{
    uint8_t data[3];
    if (s.pending) return true;
    s.control_sequence = (uint8_t)(s.control_sequence + 1U);
    s.pending_action = action;
    s.pending = true;
    s.attempts = 1U;
    s.retry_ms = 0U;
    data[0] = VERSION; data[1] = s.control_sequence; data[2] = action;
    (void)s.host->bt_send(CONTROL_CHANNEL, data, sizeof(data));
    return true;
}

static void move_translation(bool forward)
{
    uint32_t next;
    uint32_t offset = 0U;
    uint32_t previous = 0U;
    if (s.translated[0] == 0) return;
    if (forward) {
        next = s.ui->text_get_next_line(s.translated + s.scroll_offset,
                  s.ui->font_default, 0, (int16_t)s.text_width, NULL,
                  GM_PLUGIN_LVGL_TEXT_FLAG_NONE);
        if (next == 0U || s.translated[s.scroll_offset + next] == 0) return;
        s.scroll_offset = (uint16_t)(s.scroll_offset + next);
    } else {
        if (s.scroll_offset == 0U) return;
        while (offset < s.scroll_offset) {
            previous = offset;
            next = s.ui->text_get_next_line(s.translated + offset,
                      s.ui->font_default, 0, (int16_t)s.text_width, NULL,
                      GM_PLUGIN_LVGL_TEXT_FLAG_NONE);
            if (next == 0U) break;
            offset += next;
        }
        s.scroll_offset = (uint16_t)previous;
    }
    render();
}

static gm_plugin_result_t on_start(void *context)
{
    gm_plugin_display_info_t display;
    gm_plugin_lvgl_obj_t *root;
    int16_t height, width, font_height, original_y, translated_title_y;
    int16_t translated_y, footer_y;
    gm_plugin_result_t result;
    (void)context;
    if (s.host->display_get_info(&display) != GM_PLUGIN_OK ||
        display.width < 400U || display.width > INT16_MAX ||
        display.height < 300U || display.height > INT16_MAX ||
        s.ui->font_default == NULL || s.ui->font_get_line_height == NULL ||
        s.ui->text_get_next_line == NULL) return GM_PLUGIN_ENOTSUP;
    result = example_call_ui_start(&call_ui);
    if (result != GM_PLUGIN_OK) { example_call_ui_stop(&call_ui); return result; }
    root = s.ui->root_get();
    if (root == NULL) { example_call_ui_stop(&call_ui); return GM_PLUGIN_ESTATE; }
    font_height = s.ui->font_get_line_height(s.ui->font_default);
    if (font_height <= 0 || font_height > 36) {
        example_call_ui_stop(&call_ui); return GM_PLUGIN_ENOTSUP;
    }
    width = (int16_t)display.width - 2 * MARGIN;
    height = (int16_t)display.height;
    original_y = (int16_t)(16 + 3 * font_height);
    translated_title_y = (int16_t)(original_y + 2 * font_height + 8);
    translated_y = (int16_t)(translated_title_y + font_height + 2);
    footer_y = (int16_t)(height - font_height - 6);
    if (translated_y + font_height > footer_y - 6) {
        example_call_ui_stop(&call_ui); return GM_PLUGIN_ENOTSUP;
    }
    s.text_width = (uint16_t)width;
    s.screen = s.ui->obj_create(root);
    if (s.screen == NULL) goto no_memory;
    s.ui->obj_set_size(s.screen, display.width, display.height);
    s.ui->obj_align(s.screen, GM_PLUGIN_LVGL_ALIGN_CENTER, 0, 0);
    style_box(s.screen);
    s.header = make_label(MARGIN, 6, width, font_height, false);
    s.microphone = make_label(MARGIN, 8 + font_height, width, font_height, false);
    s.original_caption = make_label(MARGIN, 12 + 2 * font_height, width, font_height, false);
    s.original_label = make_label(MARGIN, original_y, width, 2 * font_height, true);
    s.translation_caption = make_label(MARGIN, translated_title_y, width, font_height, false);
    s.translation_label = make_label(MARGIN, translated_y, width,
                                     footer_y - translated_y - 6, true);
    s.footer = make_label(MARGIN, footer_y, width, font_height, false);
    if (s.header == NULL || s.microphone == NULL || s.original_caption == NULL ||
        s.original_label == NULL || s.translation_caption == NULL ||
        s.translation_label == NULL || s.footer == NULL) goto no_memory;
    s.mode = 0U; s.status = 0U; s.mic = 0U; s.source = 1U; s.target = 0U;
    s.provider = 0U; s.recognition_result = 0U; s.translation_result = 0U;
    s.phase = 0U; s.state_version = VERSION;
    s.rendered_recognition = 255U; s.rendered_translation = 255U;
    s.original[0] = 0; s.translated[0] = 0;
    s.state_seen = false; s.pending = false; s.scroll_offset = 0U;
    s.connected = true; s.redraw = true;
    render();
    return GM_PLUGIN_OK;
no_memory:
    s.ui->obj_clean(root);
    s.screen = s.header = s.microphone = s.original_caption = NULL;
    s.original_label = s.translation_caption = s.translation_label = s.footer = NULL;
    example_call_ui_stop(&call_ui);
    return GM_PLUGIN_ENOMEM;
}

static void on_loop(void *context, uint32_t elapsed_ms)
{
    uint8_t data[3];
    (void)context;
    if (s.redraw || call_ui.redraw_pending) {
        call_ui.redraw_pending = false;
        render();
    }
    if (!s.pending || !s.connected) return;
    s.retry_ms += elapsed_ms;
    if (s.retry_ms < 600U) return;
    s.retry_ms = 0U;
    if (s.attempts >= 3U) { s.pending = false; return; }
    s.attempts += 1U;
    data[0] = VERSION; data[1] = s.control_sequence; data[2] = s.pending_action;
    (void)s.host->bt_send(CONTROL_CHANNEL, data, sizeof(data));
}

static bool on_event(void *context, const gm_plugin_event_t *event)
{
    (void)context;
    if (event == NULL || event->struct_size < GM_PLUGIN_EVENT_MIN_SIZE) return false;
    if (event->type == GM_PLUGIN_EVENT_BT_MESSAGE) {
        const uint8_t *data = event->data.bt.data;
        uint32_t length = event->data.bt.length;
        if (event->data.bt.channel == STATE_CHANNEL) return receive_state(data, length);
        if (event->data.bt.channel == ACK_CHANNEL && data != NULL && length == 4U &&
            data[0] == VERSION && data[2] == 1U && data[3] <= 1U) {
            if (s.pending && data[1] == s.control_sequence) s.pending = false;
            return true;
        }
        return false;
    }
    if (event->type == GM_PLUGIN_EVENT_CONNECTION) {
        s.connected = event->data.connection.connected;
        if (!s.connected) s.pending = false;
        render();
        return true;
    }
    if (event->type != GM_PLUGIN_EVENT_BUTTON) return false;
    if (event->data.button.button == GM_PLUGIN_BUTTON_PRIMARY) {
        switch (event->data.button.action) {
        case GM_PLUGIN_BUTTON_ACTION_SINGLE: return send_control(1U);
        case GM_PLUGIN_BUTTON_ACTION_DOUBLE: return send_control(2U);
        case GM_PLUGIN_BUTTON_ACTION_TRIPLE: return send_control(3U);
        case GM_PLUGIN_BUTTON_ACTION_LONG: s.host->app_exit(); return true;
        default: return false;
        }
    }
    if (event->data.button.action == GM_PLUGIN_BUTTON_ACTION_TRIGGER) {
        if (event->data.button.button == GM_PLUGIN_BUTTON_DOWN ||
            event->data.button.button == GM_PLUGIN_BUTTON_SCROLL_DOWN ||
            event->data.button.button == GM_PLUGIN_BUTTON_PAGE_DOWN) {
            move_translation(true); return true;
        }
        if (event->data.button.button == GM_PLUGIN_BUTTON_UP ||
            event->data.button.button == GM_PLUGIN_BUTTON_SCROLL_UP ||
            event->data.button.button == GM_PLUGIN_BUTTON_PAGE_UP) {
            move_translation(false); return true;
        }
    }
    return false;
}

static void on_stop(void *context)
{
    gm_plugin_lvgl_obj_t *root;
    (void)context;
    example_call_ui_stop(&call_ui);
    root = s.ui->root_get();
    if (root != NULL) s.ui->obj_clean(root);
    s.screen = s.header = s.microphone = s.original_caption = NULL;
    s.original_label = s.translation_caption = s.translation_label = s.footer = NULL;
    s.pending = false; s.state_seen = false; s.redraw = false;
}

gm_plugin_result_t gm_plugin_entry(const gm_plugin_host_api_t *host,
                                    gm_plugin_descriptor_t *plugin)
{
    const gm_plugin_lvgl_api_t *ui;
    if (host == NULL || plugin == NULL) return GM_PLUGIN_EINVAL;
    if (host->struct_size < GM_PLUGIN_HOST_API_MIN_SIZE ||
        plugin->struct_size < GM_PLUGIN_DESCRIPTOR_MIN_SIZE ||
        !GM_PLUGIN_VERSION_COMPATIBLE(host->abi_version, GM_PLUGIN_ABI_MIN_VERSION))
        return GM_PLUGIN_EVERSION;
    if ((host->capabilities & (GM_PLUGIN_CAP_BUTTON | GM_PLUGIN_CAP_BLUETOOTH)) !=
        (GM_PLUGIN_CAP_BUTTON | GM_PLUGIN_CAP_BLUETOOTH) ||
        host->graphics.lvgl == NULL || host->display_get_info == NULL ||
        host->bt_send == NULL || host->app_exit == NULL || host->extension_get == NULL)
        return GM_PLUGIN_ENOTSUP;
    ui = host->graphics.lvgl;
    if (ui->struct_size < GM_PLUGIN_LVGL_API_MIN_SIZE ||
        !GM_PLUGIN_VERSION_COMPATIBLE(ui->api_version, GM_PLUGIN_LVGL_API_MIN_VERSION))
        return GM_PLUGIN_EVERSION;
    if (ui->root_get == NULL || ui->obj_create == NULL || ui->obj_clean == NULL ||
        ui->obj_set_size == NULL || ui->obj_set_pos == NULL || ui->obj_align == NULL ||
        ui->obj_clear_flag == NULL || ui->obj_add_flag == NULL ||
        ui->style_set == NULL || ui->label_create == NULL ||
        ui->label_set_text == NULL || ui->label_set_long_mode == NULL)
        return GM_PLUGIN_ENOTSUP;
    s.host = host; s.ui = ui; call_ui.host = host;
    plugin->abi_version = GM_PLUGIN_ABI_MIN_VERSION;
    plugin->on_start = on_start;
    plugin->on_loop = on_loop;
    plugin->on_event = on_event;
    plugin->on_stop = on_stop;
    return GM_PLUGIN_OK;
}
