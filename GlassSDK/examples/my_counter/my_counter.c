#include "../common/call_ui.h"
#include "gm_plugin_lvgl_api.h"
#include <stdio.h>

static example_call_ui_t s_call_ui;
static const gm_plugin_host_api_t *s_host;
static const gm_plugin_lvgl_api_t *s_lvgl;
static gm_plugin_lvgl_obj_t *s_label;
static unsigned int s_count;
static char s_text[32];

static void update_display(void)
{
    char digits[16];
    unsigned int value = s_count;
    unsigned int n = 0;
    unsigned int i = 0;

    if (s_label == 0) return;

    do {
        digits[n++] = (char)('0' + value % 10);
        value /= 10;
    } while (value != 0 && n < sizeof(digits));

    s_text[i++] = 'C';
    s_text[i++] = 'o';
    s_text[i++] = 'u';
    s_text[i++] = 'n';
    s_text[i++] = 't';
    s_text[i++] = ':';
    s_text[i++] = ' ';

    while (n > 0)
        s_text[i++] = digits[--n];

    s_text[i] = 0;
    s_lvgl->label_set_text(s_label, s_text);
}

static gm_plugin_result_t counter_start(void *context)
{
    gm_plugin_result_t result;
    gm_plugin_lvgl_obj_t *screen;

    (void)context;

    result = example_call_ui_start(&s_call_ui);
    if (result != GM_PLUGIN_OK) return result;

    screen = s_lvgl->root_get();
    if (screen == 0) {
        example_call_ui_stop(&s_call_ui);
        return GM_PLUGIN_ESTATE;
    }

    s_label = s_lvgl->label_create(screen);
    if (s_label == 0) {
        example_call_ui_stop(&s_call_ui);
        return GM_PLUGIN_ENOMEM;
    }

    s_count = 0;
    s_lvgl->obj_align(
        s_label,
        GM_PLUGIN_LVGL_ALIGN_CENTER,
        0,
        0
    );

    update_display();
    return GM_PLUGIN_OK;
}

static bool counter_event(void *context, const gm_plugin_event_t *event)
{
    (void)context;

    if (event == 0 || event->type != GM_PLUGIN_EVENT_BUTTON)
        return false;

    switch (event->data.button.action) {

    case GM_PLUGIN_BUTTON_ACTION_SINGLE:
        s_count++;
        update_display();
        return true;

    case GM_PLUGIN_BUTTON_ACTION_LONG:
        if (s_host->log != 0)
            s_host->log("My Counter: long press received");
        return false;

    default:
        return false;
    }
}

static void counter_stop(void *context)
{
    (void)context;

    example_call_ui_stop(&s_call_ui);

    if (s_lvgl != 0) {
        gm_plugin_lvgl_obj_t *screen = s_lvgl->root_get();
        if (screen != 0)
            s_lvgl->obj_clean(screen);
    }

    s_label = 0;
    s_count = 0;
}

gm_plugin_result_t gm_plugin_entry(
    const gm_plugin_host_api_t *host,
    gm_plugin_descriptor_t *plugin)
{
    if (host == 0 || plugin == 0 ||
        !GM_PLUGIN_VERSION_COMPATIBLE(
            host->abi_version,
            GM_PLUGIN_ABI_MIN_VERSION) ||
        host->struct_size < GM_PLUGIN_HOST_API_MIN_SIZE ||
        plugin->struct_size < GM_PLUGIN_DESCRIPTOR_MIN_SIZE ||
        host->graphics.lvgl == 0 ||
        (host->capabilities & GM_PLUGIN_CAP_BUTTON) == 0U)
        return GM_PLUGIN_ENOTSUP;

    s_host = host;
    s_lvgl = host->graphics.lvgl;

    if (s_lvgl->struct_size < GM_PLUGIN_LVGL_API_MIN_SIZE ||
        !GM_PLUGIN_VERSION_COMPATIBLE(
            s_lvgl->api_version,
            GM_PLUGIN_LVGL_API_MIN_VERSION))
        return GM_PLUGIN_EVERSION;

    s_call_ui.host = host;

    plugin->abi_version = GM_PLUGIN_ABI_MIN_VERSION;
    plugin->on_start = counter_start;
    plugin->on_event = counter_event;
    plugin->on_stop = counter_stop;

    return GM_PLUGIN_OK;
}
