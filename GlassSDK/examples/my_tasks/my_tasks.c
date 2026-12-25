#include "call_ui.h"
#include "gm_plugin_lvgl_api.h"

#define TASK_CHANNEL 19796U
#define ACK_CHANNEL 19797U
#define WIRE_VERSION 1U
#define MAX_TASKS 64U
#define TITLE_BYTES 80U
#define DUE_BYTES 16U
#define PROVIDER_BYTES 24U
#define SYNC_BYTES 32U
#define MAX_PACKET 6500U
#define SCREEN_MARGIN 16
#define HEADER_TOP 6
#define HEADER_GAP 2
#define SECTION_GAP 6
#define ROW_GAP 4
#define ROW_PAD_X 10
#define ROW_PAD_Y 6
#define DATE_GAP 12
#define MIN_TITLE_WIDTH 200
#define MAX_VISIBLE_ROWS 5U

typedef struct {
    char title[TITLE_BYTES + 1U];
    char due[DUE_BYTES + 1U];
    uint8_t status;
} task_view_t;

static example_call_ui_t s_call_ui;
static const gm_plugin_host_api_t *host_api;
static const gm_plugin_lvgl_api_t *ui;
static gm_plugin_lvgl_obj_t *screen;
static gm_plugin_lvgl_obj_t *provider_label;
static gm_plugin_lvgl_obj_t *sync_label;
static gm_plugin_lvgl_obj_t *position_label;
typedef struct {
    gm_plugin_lvgl_obj_t *background;
    gm_plugin_lvgl_obj_t *title;
    gm_plugin_lvgl_obj_t *due;
} task_row_t;
static task_row_t rows[MAX_VISIBLE_ROWS];
static task_view_t tasks[MAX_TASKS];
static task_view_t staged[MAX_TASKS];
static char provider[PROVIDER_BYTES + 1U];
static char last_sync[SYNC_BYTES + 1U];
static uint8_t task_count;
static uint8_t selected;
static uint8_t first_visible;
static uint8_t visible_rows;
static int16_t row_width;
static int16_t row_height;
static int16_t row_pitch;
static int16_t row_top;
static int16_t font_height;
static bool redraw_pending;

static void copy_literal(char *out, const char *in)
{
    while ((*out++ = *in++) != 0) { }
}

static void load_samples(void)
{
    copy_literal(provider, "Local JSON (sample)");
    copy_literal(last_sync, "Last sync: Never");
    copy_literal(tasks[0].title, "Review project notes");
    copy_literal(tasks[0].due, "2027-01-03");
    tasks[0].status = 0U;
    copy_literal(tasks[1].title, "Send weekly update");
    copy_literal(tasks[1].due, "2027-01-05");
    tasks[1].status = 1U;
    copy_literal(tasks[2].title, "Plan weekend walk");
    copy_literal(tasks[2].due, "None");
    tasks[2].status = 2U;
    task_count = 3U;
    selected = 0U;
}

static void write_number(char *out, unsigned int value)
{
    if (value >= 10U) {
        *out++ = (char)('0' + value / 10U);
    }
    *out++ = (char)('0' + value % 10U);
    *out = 0;
}

static void ensure_selected_visible(void)
{
    if (task_count == 0U || selected < first_visible)
        first_visible = selected;
    else if ((unsigned int)selected >= (unsigned int)first_visible + visible_rows)
        first_visible = (uint8_t)(selected - visible_rows + 1U);
}

static const char *due_text(const char *due)
{
    if (due[0] == 'D' && due[1] == 'u' && due[2] == 'e' &&
        due[3] == ':' && due[4] == ' ') due += 5;
    if (due[0] == 'N' && due[1] == 'o' && due[2] == 'n' &&
        due[3] == 'e' && due[4] == 0) return "";
    return due;
}

static void set_row_style(task_row_t *row, bool highlighted)
{
    uint8_t background = highlighted ? 0xffU : 0x00U;
    uint8_t foreground = highlighted ? 0x00U : 0xffU;
    ui->style_set(row->background, GM_PLUGIN_LVGL_STYLE_BG_COLOR,
                  gm_plugin_lvgl_style_color(background), GM_PLUGIN_LVGL_SELECTOR_MAIN);
    ui->style_set(row->title, GM_PLUGIN_LVGL_STYLE_TEXT_COLOR,
                  gm_plugin_lvgl_style_color(foreground), GM_PLUGIN_LVGL_SELECTOR_MAIN);
    ui->style_set(row->due, GM_PLUGIN_LVGL_STYLE_TEXT_COLOR,
                  gm_plugin_lvgl_style_color(foreground), GM_PLUGIN_LVGL_SELECTOR_MAIN);
}

static void style_flat_box(gm_plugin_lvgl_obj_t *object)
{
    static const gm_plugin_lvgl_style_prop_t properties[] = {
        GM_PLUGIN_LVGL_STYLE_PAD_TOP, GM_PLUGIN_LVGL_STYLE_PAD_BOTTOM,
        GM_PLUGIN_LVGL_STYLE_PAD_LEFT, GM_PLUGIN_LVGL_STYLE_PAD_RIGHT,
        GM_PLUGIN_LVGL_STYLE_BORDER_WIDTH, GM_PLUGIN_LVGL_STYLE_OUTLINE_WIDTH,
        GM_PLUGIN_LVGL_STYLE_RADIUS
    };
    unsigned int i;
    for (i = 0U; i < sizeof(properties) / sizeof(properties[0]); ++i)
        ui->style_set(object, properties[i], gm_plugin_lvgl_style_number(0),
                      GM_PLUGIN_LVGL_SELECTOR_MAIN);
    ui->style_set(object, GM_PLUGIN_LVGL_STYLE_BG_OPA,
                  gm_plugin_lvgl_style_number(GM_PLUGIN_LVGL_OPA_COVER),
                  GM_PLUGIN_LVGL_SELECTOR_MAIN);
    ui->obj_clear_flag(object, GM_PLUGIN_LVGL_FLAG_SCROLLABLE);
}

static void style_text(gm_plugin_lvgl_obj_t *label)
{
    gm_plugin_lvgl_style_value_t font = {0};
    font.ptr = ui->font_default;
    ui->style_set(label, GM_PLUGIN_LVGL_STYLE_TEXT_FONT, font,
                  GM_PLUGIN_LVGL_SELECTOR_MAIN);
    ui->style_set(label, GM_PLUGIN_LVGL_STYLE_BG_OPA,
                  gm_plugin_lvgl_style_number(GM_PLUGIN_LVGL_OPA_TRANSPARENT),
                  GM_PLUGIN_LVGL_SELECTOR_MAIN);
    ui->style_set(label, GM_PLUGIN_LVGL_STYLE_TEXT_OPA,
                  gm_plugin_lvgl_style_number(GM_PLUGIN_LVGL_OPA_COVER),
                  GM_PLUGIN_LVGL_SELECTOR_MAIN);
    ui->style_set(label, GM_PLUGIN_LVGL_STYLE_TEXT_COLOR,
                  gm_plugin_lvgl_style_color(0xffU), GM_PLUGIN_LVGL_SELECTOR_MAIN);
    ui->style_set(label, GM_PLUGIN_LVGL_STYLE_BORDER_WIDTH,
                  gm_plugin_lvgl_style_number(0), GM_PLUGIN_LVGL_SELECTOR_MAIN);
    ui->style_set(label, GM_PLUGIN_LVGL_STYLE_PAD_TOP,
                  gm_plugin_lvgl_style_number(0), GM_PLUGIN_LVGL_SELECTOR_MAIN);
    ui->style_set(label, GM_PLUGIN_LVGL_STYLE_PAD_BOTTOM,
                  gm_plugin_lvgl_style_number(0), GM_PLUGIN_LVGL_SELECTOR_MAIN);
    ui->style_set(label, GM_PLUGIN_LVGL_STYLE_PAD_LEFT,
                  gm_plugin_lvgl_style_number(0), GM_PLUGIN_LVGL_SELECTOR_MAIN);
    ui->style_set(label, GM_PLUGIN_LVGL_STYLE_PAD_RIGHT,
                  gm_plugin_lvgl_style_number(0), GM_PLUGIN_LVGL_SELECTOR_MAIN);
}

static void place_row_text(task_row_t *row, const char *due)
{
    gm_plugin_lvgl_point_t measured = {0};
    int16_t date_width = 0;
    int16_t title_width;
    int16_t text_y = (int16_t)((row_height - font_height) / 2);
    if (due[0] != 0 && row_width >= MIN_TITLE_WIDTH + 2 * ROW_PAD_X + DATE_GAP) {
        ui->text_get_size(&measured, due, ui->font_default, 0, 0,
                          INT16_MAX, GM_PLUGIN_LVGL_TEXT_FLAG_NONE);
        if (measured.x > 0 && measured.x <=
            row_width - 2 * ROW_PAD_X - DATE_GAP - MIN_TITLE_WIDTH)
            date_width = measured.x;
    }
    title_width = (int16_t)(row_width - 2 * ROW_PAD_X -
                            (date_width != 0 ? date_width + DATE_GAP : 0));
    ui->obj_set_size(row->title, title_width, font_height);
    ui->obj_set_pos(row->title, ROW_PAD_X, text_y);
    ui->obj_set_size(row->due, date_width != 0 ? date_width : 1, font_height);
    ui->obj_set_pos(row->due, row_width - ROW_PAD_X - date_width, text_y);
    ui->label_set_text(row->due, date_width != 0 ? due : "");
}

static void render_list(void)
{
    char footer[24];
    char row_title[TITLE_BYTES + 5U];
    char *tail;
    uint8_t row_index;
    if (s_call_ui.active || rows[0].background == NULL) {
        redraw_pending = true;
        return;
    }
    ensure_selected_visible();
    ui->label_set_text(provider_label, provider);
    ui->label_set_text(sync_label, last_sync);
    for (row_index = 0U; row_index < visible_rows; ++row_index) {
        task_row_t *row = &rows[row_index];
        uint8_t task_index = (uint8_t)(first_visible + row_index);
        if (task_count == 0U && row_index == 0U) {
            ui->obj_clear_flag(row->background, GM_PLUGIN_LVGL_FLAG_HIDDEN);
            set_row_style(row, false);
            place_row_text(row, "");
            ui->label_set_text(row->title, "No tasks for this provider");
        } else if (task_index < task_count) {
            const char *source = tasks[task_index].title;
            unsigned int offset = 0U;
            const char *indicator = tasks[task_index].status == 2U ? "[x] " :
                                    tasks[task_index].status == 1U ? "[~] " : "[ ] ";
            ui->obj_clear_flag(row->background, GM_PLUGIN_LVGL_FLAG_HIDDEN);
            set_row_style(row, task_index == selected);
            while (*indicator != 0) row_title[offset++] = *indicator++;
            while (*source != 0 && offset < sizeof(row_title) - 1U)
                row_title[offset++] = *source++;
            row_title[offset] = 0;
            place_row_text(row, due_text(tasks[task_index].due));
            ui->label_set_text(row->title, row_title);
        } else {
            ui->obj_add_flag(row->background, GM_PLUGIN_LVGL_FLAG_HIDDEN);
        }
    }
    copy_literal(footer, "Task ");
    tail = footer + 5;
    write_number(tail, task_count == 0U ? 0U : (unsigned int)selected + 1U);
    while (*tail != 0) ++tail;
    copy_literal(tail, " of ");
    tail += 4;
    write_number(tail, task_count);
    ui->label_set_text(position_label, footer);
    redraw_pending = false;
}

static gm_plugin_lvgl_obj_t *make_label(int16_t width, int16_t x, int16_t y)
{
    gm_plugin_lvgl_obj_t *label = ui->label_create(screen);
    if (label == NULL) return NULL;
    style_text(label);
    ui->obj_set_size(label, width, font_height);
    ui->obj_set_pos(label, x, y);
    ui->label_set_long_mode(label, GM_PLUGIN_LVGL_LABEL_DOT);
    return label;
}

static void clear_ui_handles(void)
{
    uint8_t i;
    screen = NULL;
    provider_label = sync_label = position_label = NULL;
    for (i = 0U; i < MAX_VISIBLE_ROWS; ++i) {
        rows[i].background = NULL;
        rows[i].title = NULL;
        rows[i].due = NULL;
    }
}

static gm_plugin_result_t tasks_start(void *context)
{
    gm_plugin_display_info_t display;
    gm_plugin_lvgl_obj_t *root;
    gm_plugin_result_t result;
    int16_t footer_top;
    int16_t available_height;
    int16_t minimum_pitch;
    uint32_t row_capacity;
    uint8_t i;
    (void)context;
    if (host_api->display_get_info(&display) != GM_PLUGIN_OK ||
        display.width < 320U || display.width > INT16_MAX ||
        display.height < 300U || display.height > INT16_MAX)
        return GM_PLUGIN_ENOTSUP;
    result = example_call_ui_start(&s_call_ui);
    if (result != GM_PLUGIN_OK) {
        example_call_ui_stop(&s_call_ui);
        return result;
    }
    root = ui->root_get();
    if (root == NULL) {
        example_call_ui_stop(&s_call_ui);
        return GM_PLUGIN_ESTATE;
    }
    if (ui->font_default == NULL || ui->font_get_line_height == NULL ||
        ui->text_get_size == NULL) {
        example_call_ui_stop(&s_call_ui);
        return GM_PLUGIN_ENOTSUP;
    }
    font_height = ui->font_get_line_height(ui->font_default);
    if (font_height <= 0 || font_height > 64) {
        example_call_ui_stop(&s_call_ui);
        return GM_PLUGIN_ENOTSUP;
    }
    row_width = (int16_t)display.width - SCREEN_MARGIN * 2;
    row_top = HEADER_TOP + 2 * font_height + HEADER_GAP + SECTION_GAP;
    footer_top = (int16_t)display.height - font_height - HEADER_TOP;
    available_height = footer_top - SECTION_GAP - row_top;
    minimum_pitch = font_height + 2 * ROW_PAD_Y + ROW_GAP;
    row_capacity = available_height > 0 ? (uint32_t)(available_height / minimum_pitch) : 0U;
    if (row_capacity < 3U) {
        example_call_ui_stop(&s_call_ui);
        return GM_PLUGIN_ENOTSUP;
    }
    visible_rows = (uint8_t)(row_capacity > MAX_VISIBLE_ROWS ? MAX_VISIBLE_ROWS : row_capacity);
    row_pitch = available_height / visible_rows;
    row_height = row_pitch - ROW_GAP;
    screen = ui->obj_create(root);
    if (screen == NULL) goto no_memory;
    ui->obj_set_size(screen, display.width, display.height);
    ui->obj_align(screen, GM_PLUGIN_LVGL_ALIGN_CENTER, 0, 0);
    style_flat_box(screen);
    ui->style_set(screen, GM_PLUGIN_LVGL_STYLE_BG_COLOR,
                  gm_plugin_lvgl_style_color(0x00U), GM_PLUGIN_LVGL_SELECTOR_MAIN);
    provider_label = make_label(row_width, SCREEN_MARGIN, HEADER_TOP);
    sync_label = make_label(row_width, SCREEN_MARGIN, HEADER_TOP + font_height + HEADER_GAP);
    position_label = make_label(row_width, SCREEN_MARGIN, footer_top);
    if (provider_label == NULL || sync_label == NULL || position_label == NULL)
        goto no_memory;
    for (i = 0U; i < visible_rows; ++i) {
        task_row_t *row = &rows[i];
        row->background = ui->obj_create(screen);
        if (row->background == NULL) goto no_memory;
        ui->obj_set_size(row->background, row_width, row_height);
        ui->obj_set_pos(row->background, SCREEN_MARGIN, row_top + i * row_pitch);
        style_flat_box(row->background);
        row->title = ui->label_create(row->background);
        row->due = ui->label_create(row->background);
        if (row->title == NULL || row->due == NULL) goto no_memory;
        style_text(row->title);
        style_text(row->due);
        ui->label_set_long_mode(row->title, GM_PLUGIN_LVGL_LABEL_DOT);
        ui->label_set_long_mode(row->due, GM_PLUGIN_LVGL_LABEL_DOT);
    }
    load_samples();
    first_visible = 0U;
    redraw_pending = true;
    render_list();
    return GM_PLUGIN_OK;

no_memory:
    ui->obj_clean(root);
    clear_ui_handles();
    example_call_ui_stop(&s_call_ui);
    return GM_PLUGIN_ENOMEM;
}

static bool copy_field(char *out, uint32_t capacity, const uint8_t *data,
                       uint32_t length, uint32_t *offset, uint32_t count)
{
    uint32_t i;
    if (count == 0U || count >= capacity || *offset > length ||
        count > length - *offset) return false;
    for (i = 0U; i < count;) {
        uint8_t ch = data[*offset + i];
        if (ch == 0U || ch < 32U || ch == 127U) return false;
        if (ch < 128U) {
            ++i;
        } else {
            uint32_t continuation;
            uint32_t j;
            if (ch >= 194U && ch <= 223U) continuation = 1U;
            else if (ch >= 224U && ch <= 239U) continuation = 2U;
            else if (ch >= 240U && ch <= 244U) continuation = 3U;
            else return false;
            if (continuation >= count - i) return false;
            if ((ch == 224U && data[*offset + i + 1U] < 160U) ||
                (ch == 237U && data[*offset + i + 1U] > 159U) ||
                (ch == 240U && data[*offset + i + 1U] < 144U) ||
                (ch == 244U && data[*offset + i + 1U] > 143U)) return false;
            for (j = 1U; j <= continuation; ++j) {
                uint8_t next = data[*offset + i + j];
                if (next < 128U || next > 191U ||
                    (ch == 194U && next < 160U)) return false;
            }
            i += continuation + 1U;
        }
    }
    for (i = 0U; i < count; ++i) out[i] = (char)data[*offset + i];
    out[count] = 0;
    *offset += count;
    return true;
}

static bool receive_snapshot(const uint8_t *data, uint32_t length)
{
    char next_provider[PROVIDER_BYTES + 1U];
    char next_sync[SYNC_BYTES + 1U];
    uint32_t offset = 5U;
    uint32_t i;
    uint8_t count;
    if (data == NULL || length < 5U || length > MAX_PACKET ||
        data[0] != WIRE_VERSION) return false;
    count = data[4];
    if (count > MAX_TASKS ||
        !copy_field(next_provider, sizeof(next_provider), data, length,
                    &offset, data[2]) ||
        !copy_field(next_sync, sizeof(next_sync), data, length,
                    &offset, data[3])) return false;
    for (i = 0U; i < count; ++i) {
        uint8_t title_length;
        uint8_t due_length;
        if (offset >= length) return false;
        title_length = data[offset++];
        if (!copy_field(staged[i].title, sizeof(staged[i].title), data,
                        length, &offset, title_length) || offset >= length)
            return false;
        due_length = data[offset++];
        if (!copy_field(staged[i].due, sizeof(staged[i].due), data,
                        length, &offset, due_length) || offset >= length ||
            data[offset] > 2U) return false;
        staged[i].status = data[offset++];
    }
    if (offset != length) return false;
    copy_literal(provider, next_provider);
    copy_literal(last_sync, next_sync);
    for (i = 0U; i < count; ++i) {
        copy_literal(tasks[i].title, staged[i].title);
        copy_literal(tasks[i].due, staged[i].due);
        tasks[i].status = staged[i].status;
    }
    task_count = count;
    selected = 0U;
    first_visible = 0U;
    render_list();
    return true;
}

static void tasks_loop(void *context, uint32_t elapsed_ms)
{
    (void)context;
    (void)elapsed_ms;
    if (redraw_pending || s_call_ui.redraw_pending) {
        s_call_ui.redraw_pending = false;
        render_list();
    }
}

static bool tasks_event(void *context, const gm_plugin_event_t *event)
{
    gm_plugin_button_t button;
    gm_plugin_button_action_t action;
    bool next = false;
    bool previous = false;
    bool first = false;
    (void)context;
    if (event == NULL || event->struct_size < GM_PLUGIN_EVENT_MIN_SIZE)
        return false;
    if (event->type == GM_PLUGIN_EVENT_BT_MESSAGE) {
        uint8_t ack[3] = {WIRE_VERSION, 0U, 1U};
        if (event->data.bt.channel != TASK_CHANNEL) return false;
        if (event->data.bt.data != NULL && event->data.bt.length >= 2U)
            ack[1] = event->data.bt.data[1];
        if (receive_snapshot(event->data.bt.data, event->data.bt.length))
            ack[2] = 0U;
        (void)host_api->bt_send(ACK_CHANNEL, ack, sizeof(ack));
        return true;
    }
    if (event->type != GM_PLUGIN_EVENT_BUTTON) return false;
    button = event->data.button.button;
    action = event->data.button.action;
    if (button == GM_PLUGIN_BUTTON_PRIMARY) {
        if (action == GM_PLUGIN_BUTTON_ACTION_LONG) {
            host_api->app_exit();
            return true;
        }
        next = action == GM_PLUGIN_BUTTON_ACTION_SINGLE;
        previous = action == GM_PLUGIN_BUTTON_ACTION_DOUBLE;
        first = action == GM_PLUGIN_BUTTON_ACTION_TRIPLE;
    } else if (action == GM_PLUGIN_BUTTON_ACTION_TRIGGER) {
        next = button == GM_PLUGIN_BUTTON_DOWN || button == GM_PLUGIN_BUTTON_RIGHT ||
               button == GM_PLUGIN_BUTTON_PAGE_DOWN || button == GM_PLUGIN_BUTTON_SCROLL_DOWN;
        previous = button == GM_PLUGIN_BUTTON_UP || button == GM_PLUGIN_BUTTON_LEFT ||
                   button == GM_PLUGIN_BUTTON_PAGE_UP || button == GM_PLUGIN_BUTTON_SCROLL_UP;
    }
    if (task_count == 0U) return next || previous || first;
    if (first) selected = 0U;
    else if (next) selected = (uint8_t)((selected + 1U) % task_count);
    else if (previous) selected = (uint8_t)((selected + task_count - 1U) % task_count);
    else return false;
    render_list();
    return true;
}

static void tasks_stop(void *context)
{
    gm_plugin_lvgl_obj_t *root;
    (void)context;
    example_call_ui_stop(&s_call_ui);
    root = ui->root_get();
    if (root != NULL) ui->obj_clean(root);
    clear_ui_handles();
    task_count = selected = first_visible = visible_rows = 0U;
    redraw_pending = false;
}

gm_plugin_result_t gm_plugin_entry(const gm_plugin_host_api_t *host,
                                    gm_plugin_descriptor_t *plugin)
{
    const gm_plugin_lvgl_api_t *lvgl;
    if (host == NULL || plugin == NULL) return GM_PLUGIN_EINVAL;
    if (host->struct_size < GM_PLUGIN_HOST_API_MIN_SIZE ||
        plugin->struct_size < GM_PLUGIN_DESCRIPTOR_MIN_SIZE ||
        !GM_PLUGIN_VERSION_COMPATIBLE(host->abi_version,
                                      GM_PLUGIN_ABI_MIN_VERSION)) return GM_PLUGIN_EVERSION;
    if ((host->capabilities & (GM_PLUGIN_CAP_BUTTON | GM_PLUGIN_CAP_BLUETOOTH)) !=
        (GM_PLUGIN_CAP_BUTTON | GM_PLUGIN_CAP_BLUETOOTH) ||
        host->display_get_info == NULL || host->app_exit == NULL ||
        host->bt_send == NULL || host->extension_get == NULL ||
        host->graphics.lvgl == NULL) return GM_PLUGIN_ENOTSUP;
    lvgl = host->graphics.lvgl;
    if (lvgl->struct_size < GM_PLUGIN_LVGL_API_MIN_SIZE ||
        !GM_PLUGIN_VERSION_COMPATIBLE(lvgl->api_version,
                                      GM_PLUGIN_LVGL_API_MIN_VERSION)) return GM_PLUGIN_EVERSION;
    if (lvgl->root_get == NULL || lvgl->obj_clean == NULL ||
        lvgl->obj_add_flag == NULL || lvgl->obj_clear_flag == NULL ||
        lvgl->obj_create == NULL || lvgl->obj_set_pos == NULL ||
        lvgl->style_set == NULL || lvgl->label_create == NULL ||
        lvgl->label_set_text == NULL ||
        lvgl->label_set_long_mode == NULL || lvgl->obj_set_size == NULL ||
        lvgl->obj_align == NULL) return GM_PLUGIN_ENOTSUP;
    host_api = host;
    ui = lvgl;
    s_call_ui.host = host;
    plugin->abi_version = GM_PLUGIN_ABI_MIN_VERSION;
    plugin->on_start = tasks_start;
    plugin->on_loop = tasks_loop;
    plugin->on_event = tasks_event;
    plugin->on_stop = tasks_stop;
    return GM_PLUGIN_OK;
}
