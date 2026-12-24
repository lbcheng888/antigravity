#include <CoreFoundation/CoreFoundation.h>
#include <CoreGraphics/CoreGraphics.h>
#include <dlfcn.h>
#include <limits.h>
#include <math.h>
#include <node_api.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#include <unistd.h>

#define MAX_SAFE_INTEGER_U64 UINT64_C(0x1fffffffffffff) /* 9007199254740991 */
#define MAX_DISPLAY_COUNT    32u
#define MAX_SPACES_PER_DISP  128u
#define MAX_WINDOW_SPACES    64u
#define MAX_DISP_ID_UTF16    256
#define MAX_DISP_ID_UTF8_BUF 1024

#define SKYLIGHT_PATH "/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight"

typedef int32_t (*SLSMainConnectionIDFn)(void);
typedef uint64_t (*SLSGetActiveSpaceFn)(int32_t cid);
typedef CFArrayRef (*SLSCopyManagedDisplaySpacesFn)(int32_t cid);
typedef CFArrayRef (*SLSCopySpacesForWindowsFn)(int32_t cid, int32_t selector, CFArrayRef windowIDs);
typedef int32_t (*SLSMoveWindowsToManagedSpaceFn)(int32_t cid, CFArrayRef windowIDs, uint64_t spaceID);

typedef struct {
    bool loaded;
    SLSMainConnectionIDFn main_connection_id;
    SLSGetActiveSpaceFn get_active_space;
    SLSCopyManagedDisplaySpacesFn copy_managed_display_spaces;
    SLSCopySpacesForWindowsFn copy_spaces_for_windows;
    SLSMoveWindowsToManagedSpaceFn move_windows_to_managed_space;
} sls_api_t;

static pthread_once_t g_sls_once = PTHREAD_ONCE_INIT;
static sls_api_t g_sls = {0};

static void load_sls_once(void) {
    void *handle = dlopen(SKYLIGHT_PATH, RTLD_LAZY | RTLD_LOCAL);
    if (handle == NULL) {
        return;
    }
    (void)dlerror();

    SLSMainConnectionIDFn fn_cid =
        (SLSMainConnectionIDFn)dlsym(handle, "SLSMainConnectionID");
    SLSGetActiveSpaceFn fn_active =
        (SLSGetActiveSpaceFn)dlsym(handle, "SLSGetActiveSpace");
    SLSCopyManagedDisplaySpacesFn fn_managed =
        (SLSCopyManagedDisplaySpacesFn)dlsym(handle, "SLSCopyManagedDisplaySpaces");
    SLSCopySpacesForWindowsFn fn_win_spaces =
        (SLSCopySpacesForWindowsFn)dlsym(handle, "SLSCopySpacesForWindows");
    SLSMoveWindowsToManagedSpaceFn fn_move =
        (SLSMoveWindowsToManagedSpaceFn)dlsym(handle, "SLSMoveWindowsToManagedSpace");

    if (fn_cid == NULL || fn_active == NULL || fn_managed == NULL ||
        fn_win_spaces == NULL || fn_move == NULL) {
        dlclose(handle);
        return;
    }

    g_sls.main_connection_id = fn_cid;
    g_sls.get_active_space = fn_active;
    g_sls.copy_managed_display_spaces = fn_managed;
    g_sls.copy_spaces_for_windows = fn_win_spaces;
    g_sls.move_windows_to_managed_space = fn_move;
    g_sls.loaded = true;
}

static bool cf_number_to_i32(CFTypeRef value, int32_t *out) {
    if (value == NULL || CFGetTypeID(value) != CFNumberGetTypeID()) {
        return false;
    }
    int32_t tmp = 0;
    if (!CFNumberGetValue((CFNumberRef)value, kCFNumberSInt32Type, &tmp)) {
        return false;
    }
    *out = tmp;
    return true;
}

static uint64_t dict_space_id(CFDictionaryRef dict) {
    if (dict == NULL || CFGetTypeID(dict) != CFDictionaryGetTypeID()) {
        return 0;
    }

    CFTypeRef id64_ref = CFDictionaryGetValue(dict, CFSTR("id64"));
    if (id64_ref != NULL && CFGetTypeID(id64_ref) == CFNumberGetTypeID()) {
        int64_t v = 0;
        if (CFNumberGetValue((CFNumberRef)id64_ref, kCFNumberSInt64Type, &v) &&
            v >= 1 && (uint64_t)v <= MAX_SAFE_INTEGER_U64) {
            return (uint64_t)v;
        }
    }

    CFTypeRef managed_ref = CFDictionaryGetValue(dict, CFSTR("ManagedSpaceID"));
    if (managed_ref != NULL && CFGetTypeID(managed_ref) == CFNumberGetTypeID()) {
        int64_t v = 0;
        if (CFNumberGetValue((CFNumberRef)managed_ref, kCFNumberSInt64Type, &v) &&
            v >= 1 && (uint64_t)v <= MAX_SAFE_INTEGER_U64) {
            return (uint64_t)v;
        }
    }

    return 0;
}

static CFArrayRef create_single_wid_array(uint32_t wid) {
    if (wid == 0) {
        return NULL;
    }
    int64_t wid64 = (int64_t)wid;
    CFNumberRef num = CFNumberCreate(kCFAllocatorDefault, kCFNumberSInt64Type, &wid64);
    if (num == NULL) {
        return NULL;
    }
    const void *values[1] = {num};
    CFArrayRef arr = CFArrayCreate(kCFAllocatorDefault, values, 1, &kCFTypeArrayCallBacks);
    CFRelease(num);
    return arr;
}

static napi_value copy_window_space_ids_js(
    napi_env env,
    const sls_api_t *sls,
    int32_t cid,
    CFArrayRef wid_array,
    uint64_t target_space_id,
    bool *out_matched
) {
    if (out_matched != NULL) {
        *out_matched = false;
    }

    napi_value result = NULL;
    if (napi_create_array(env, &result) != napi_ok || result == NULL) {
        return NULL;
    }
    if (cid < 1) {
        return result;
    }

    /* selector 7 = kCGSSpaceAll (user + fullscreen + other managed spaces) */
    CFArrayRef spaces = sls->copy_spaces_for_windows(cid, 7, wid_array);
    if (spaces == NULL) {
        return result;
    }

    if (CFGetTypeID(spaces) == CFArrayGetTypeID()) {
        CFIndex count = CFArrayGetCount(spaces);
        uint32_t out_idx = 0;
        for (CFIndex i = 0; i < count && out_idx < MAX_WINDOW_SPACES; i++) {
            CFTypeRef elem = CFArrayGetValueAtIndex(spaces, i);
            if (elem == NULL || CFGetTypeID(elem) != CFNumberGetTypeID()) {
                continue;
            }
            int64_t sid = 0;
            if (!CFNumberGetValue((CFNumberRef)elem, kCFNumberSInt64Type, &sid)) {
                continue;
            }
            if (sid < 1 || (uint64_t)sid > MAX_SAFE_INTEGER_U64) {
                continue;
            }
            napi_value js_sid = NULL;
            if (napi_create_double(env, (double)sid, &js_sid) != napi_ok || js_sid == NULL) {
                continue;
            }
            if (napi_set_element(env, result, out_idx, js_sid) != napi_ok) {
                continue;
            }
            out_idx++;
            if (target_space_id != 0 && out_matched != NULL && (uint64_t)sid == target_space_id) {
                *out_matched = true;
            }
        }
    }

    CFRelease(spaces);
    return result;
}

static napi_value make_move_result(
    napi_env env,
    bool ok,
    bool verified,
    napi_value space_ids,
    const char *reason
) {
    napi_value obj = NULL;
    napi_value js_ok = NULL;
    napi_value js_verified = NULL;

    if (napi_create_object(env, &obj) != napi_ok || obj == NULL) {
        return NULL;
    }
    if (napi_get_boolean(env, ok, &js_ok) != napi_ok || js_ok == NULL) {
        return NULL;
    }
    if (napi_get_boolean(env, verified, &js_verified) != napi_ok || js_verified == NULL) {
        return NULL;
    }
    if (napi_set_named_property(env, obj, "ok", js_ok) != napi_ok) {
        return NULL;
    }
    if (napi_set_named_property(env, obj, "verified", js_verified) != napi_ok) {
        return NULL;
    }
    if (space_ids == NULL) {
        if (napi_create_array(env, &space_ids) != napi_ok || space_ids == NULL) {
            return NULL;
        }
    }
    if (napi_set_named_property(env, obj, "spaceIds", space_ids) != napi_ok) {
        return NULL;
    }
    if (reason != NULL) {
        napi_value js_reason = NULL;
        if (napi_create_string_utf8(env, reason, NAPI_AUTO_LENGTH, &js_reason) == napi_ok &&
            js_reason != NULL) {
            (void)napi_set_named_property(env, obj, "reason", js_reason);
        }
    }
    return obj;
}

static bool is_live_user_desktop_space(const sls_api_t *sls, int32_t cid, uint64_t target_space_id) {
    if (cid < 1 || target_space_id == 0) {
        return false;
    }
    CFArrayRef displays = sls->copy_managed_display_spaces(cid);
    if (displays == NULL) {
        return false;
    }

    bool found = false;
    if (CFGetTypeID(displays) == CFArrayGetTypeID()) {
        CFIndex disp_count = CFArrayGetCount(displays);
        for (CFIndex i = 0; i < disp_count && !found; i++) {
            CFTypeRef disp_ref = CFArrayGetValueAtIndex(displays, i);
            if (disp_ref == NULL || CFGetTypeID(disp_ref) != CFDictionaryGetTypeID()) {
                continue;
            }
            CFTypeRef spaces_ref = CFDictionaryGetValue((CFDictionaryRef)disp_ref, CFSTR("Spaces"));
            if (spaces_ref == NULL || CFGetTypeID(spaces_ref) != CFArrayGetTypeID()) {
                continue;
            }
            CFIndex space_count = CFArrayGetCount((CFArrayRef)spaces_ref);
            for (CFIndex j = 0; j < space_count; j++) {
                CFTypeRef space_ref = CFArrayGetValueAtIndex((CFArrayRef)spaces_ref, j);
                if (space_ref == NULL || CFGetTypeID(space_ref) != CFDictionaryGetTypeID()) {
                    continue;
                }
                CFDictionaryRef space_dict = (CFDictionaryRef)space_ref;
                uint64_t sid = dict_space_id(space_dict);
                int32_t type = -1;
                CFTypeRef type_ref = CFDictionaryGetValue(space_dict, CFSTR("type"));
                if (!cf_number_to_i32(type_ref, &type)) {
                    continue;
                }
                if (sid == target_space_id && type == 0) {
                    found = true;
                    break;
                }
            }
        }
    }

    CFRelease(displays);
    return found;
}

static bool parse_strict_u32(napi_env env, napi_value value, uint32_t *out) {
    if (value == NULL) {
        return false;
    }
    napi_valuetype vt = napi_undefined;
    if (napi_typeof(env, value, &vt) != napi_ok || vt != napi_number) {
        return false;
    }
    double d = 0.0;
    if (napi_get_value_double(env, value, &d) != napi_ok) {
        return false;
    }
    if (!isfinite(d) || d < 1.0 || d > (double)UINT32_MAX || trunc(d) != d) {
        return false;
    }
    uint64_t u = (uint64_t)d;
    if (u > UINT32_MAX || (double)u != d) {
        return false;
    }
    *out = (uint32_t)u;
    return true;
}

static bool parse_strict_space_id(napi_env env, napi_value value, uint64_t *out) {
    if (value == NULL) {
        return false;
    }
    napi_valuetype vt = napi_undefined;
    if (napi_typeof(env, value, &vt) != napi_ok || vt != napi_number) {
        return false;
    }
    double d = 0.0;
    if (napi_get_value_double(env, value, &d) != napi_ok) {
        return false;
    }
    if (!isfinite(d) || d < 1.0 || d > (double)MAX_SAFE_INTEGER_U64 || trunc(d) != d) {
        return false;
    }
    uint64_t u = (uint64_t)d;
    if (u > MAX_SAFE_INTEGER_U64 || (double)u != d) {
        return false;
    }
    *out = u;
    return true;
}

static bool is_own_window(uint32_t wid) {
    if (wid == 0) {
        return false;
    }
    CFArrayRef info = CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, wid);
    if (info == NULL) {
        return false;
    }

    pid_t my_pid = getpid();
    bool owned = false;
    CFIndex count = CFArrayGetCount(info);
    for (CFIndex i = 0; i < count; i++) {
        CFTypeRef entry_ref = CFArrayGetValueAtIndex(info, i);
        if (entry_ref == NULL || CFGetTypeID(entry_ref) != CFDictionaryGetTypeID()) {
            continue;
        }
        CFDictionaryRef entry = (CFDictionaryRef)entry_ref;

        int32_t owner_pid = 0;
        if (!cf_number_to_i32(CFDictionaryGetValue(entry, kCGWindowOwnerPID), &owner_pid)) {
            continue;
        }

        CFTypeRef num_ref = CFDictionaryGetValue(entry, kCGWindowNumber);
        if (num_ref == NULL || CFGetTypeID(num_ref) != CFNumberGetTypeID()) {
            continue;
        }
        int64_t win_num = 0;
        if (!CFNumberGetValue((CFNumberRef)num_ref, kCFNumberSInt64Type, &win_num)) {
            continue;
        }
        if (win_num < 1 || (uint64_t)win_num > UINT32_MAX) {
            continue;
        }
        if ((uint64_t)win_num == wid && owner_pid >= 1 && owner_pid == (int32_t)my_pid) {
            owned = true;
            break;
        }
    }

    CFRelease(info);
    return owned;
}

static napi_value js_is_available(napi_env env, napi_callback_info info) {
    (void)info;
    bool avail = false;
    if (pthread_once(&g_sls_once, load_sls_once) == 0 && g_sls.loaded) {
        avail = g_sls.main_connection_id() > 0;
    }
    napi_value result = NULL;
    if (napi_get_boolean(env, avail, &result) != napi_ok) {
        return NULL;
    }
    return result;
}

static napi_value js_disclosed_symbols(napi_env env, napi_callback_info info) {
    (void)info;
    static const char *const kSymbols[5] = {
        "SLSMainConnectionID",
        "SLSGetActiveSpace",
        "SLSCopyManagedDisplaySpaces",
        "SLSCopySpacesForWindows",
        "SLSMoveWindowsToManagedSpace",
    };
    napi_value arr = NULL;
    if (napi_create_array_with_length(env, 5, &arr) != napi_ok || arr == NULL) {
        return NULL;
    }
    for (uint32_t i = 0; i < 5; i++) {
        napi_value str = NULL;
        if (napi_create_string_utf8(env, kSymbols[i], NAPI_AUTO_LENGTH, &str) != napi_ok ||
            str == NULL) {
            return NULL;
        }
        if (napi_set_element(env, arr, i, str) != napi_ok) {
            return NULL;
        }
    }
    return arr;
}

static napi_value js_get_active_space_id(napi_env env, napi_callback_info info) {
    (void)info;
    double sid_double = 0.0;
    if (pthread_once(&g_sls_once, load_sls_once) == 0 && g_sls.loaded) {
        int32_t cid = g_sls.main_connection_id();
        if (cid >= 1) {
            uint64_t sid = g_sls.get_active_space(cid);
            if (sid >= 1 && sid <= MAX_SAFE_INTEGER_U64) {
                sid_double = (double)sid;
            }
        }
    }
    napi_value result = NULL;
    if (napi_create_double(env, sid_double, &result) != napi_ok) {
        return NULL;
    }
    return result;
}

static napi_value js_get_managed_spaces(napi_env env, napi_callback_info info) {
    (void)info;
    napi_value result = NULL;
    if (napi_create_array(env, &result) != napi_ok || result == NULL) {
        return NULL;
    }
    if (pthread_once(&g_sls_once, load_sls_once) != 0 || !g_sls.loaded) {
        return result;
    }
    int32_t cid = g_sls.main_connection_id();
    if (cid < 1) {
        return result;
    }
    CFArrayRef displays = g_sls.copy_managed_display_spaces(cid);
    if (displays == NULL) {
        return result;
    }

    if (CFGetTypeID(displays) == CFArrayGetTypeID()) {
        CFIndex disp_count = CFArrayGetCount(displays);
        uint32_t out_disp_idx = 0;

        for (CFIndex i = 0; i < disp_count && out_disp_idx < MAX_DISPLAY_COUNT; i++) {
            CFTypeRef disp_ref = CFArrayGetValueAtIndex(displays, i);
            if (disp_ref == NULL || CFGetTypeID(disp_ref) != CFDictionaryGetTypeID()) {
                continue;
            }
            CFDictionaryRef disp_dict = (CFDictionaryRef)disp_ref;

            napi_value js_disp = NULL;
            if (napi_create_object(env, &js_disp) != napi_ok || js_disp == NULL) {
                continue;
            }

            napi_value js_empty = NULL;
            if (napi_create_string_utf8(env, "", 0, &js_empty) != napi_ok) {
                continue;
            }
            napi_value js_disp_id = js_empty;
            CFTypeRef id_ref = CFDictionaryGetValue(disp_dict, CFSTR("Display Identifier"));
            if (id_ref != NULL && CFGetTypeID(id_ref) == CFStringGetTypeID()) {
                CFStringRef cf_id = (CFStringRef)id_ref;
                CFIndex len = CFStringGetLength(cf_id);
                if (len >= 1 && len <= MAX_DISP_ID_UTF16) {
                    CFIndex max_bytes =
                        CFStringGetMaximumSizeForEncoding(len, kCFStringEncodingUTF8);
                    if (max_bytes >= 1 && max_bytes < MAX_DISP_ID_UTF8_BUF) {
                        char buf[MAX_DISP_ID_UTF8_BUF];
                        buf[0] = '\0';
                        if (CFStringGetCString(cf_id, buf, sizeof(buf), kCFStringEncodingUTF8)) {
                            buf[sizeof(buf) - 1] = '\0';
                            napi_value tmp = NULL;
                            if (napi_create_string_utf8(env, buf, NAPI_AUTO_LENGTH, &tmp) == napi_ok &&
                                tmp != NULL) {
                                js_disp_id = tmp;
                            }
                        }
                    }
                }
            }
            if (js_disp_id == NULL ||
                napi_set_named_property(env, js_disp, "displayIdentifier", js_disp_id) != napi_ok) {
                continue;
            }

            double current_space_id = 0.0;
            CFTypeRef cur_ref = CFDictionaryGetValue(disp_dict, CFSTR("Current Space"));
            if (cur_ref != NULL && CFGetTypeID(cur_ref) == CFDictionaryGetTypeID()) {
                current_space_id = (double)dict_space_id((CFDictionaryRef)cur_ref);
            }
            napi_value js_cur_sid = NULL;
            if (napi_create_double(env, current_space_id, &js_cur_sid) != napi_ok ||
                js_cur_sid == NULL ||
                napi_set_named_property(env, js_disp, "currentSpaceId", js_cur_sid) != napi_ok) {
                continue;
            }

            napi_value js_spaces = NULL;
            if (napi_create_array(env, &js_spaces) != napi_ok || js_spaces == NULL) {
                continue;
            }
            CFTypeRef spaces_ref = CFDictionaryGetValue(disp_dict, CFSTR("Spaces"));
            if (spaces_ref != NULL && CFGetTypeID(spaces_ref) == CFArrayGetTypeID()) {
                CFIndex space_count = CFArrayGetCount((CFArrayRef)spaces_ref);
                uint32_t out_space_idx = 0;
                for (CFIndex j = 0; j < space_count && out_space_idx < MAX_SPACES_PER_DISP; j++) {
                    CFTypeRef space_ref = CFArrayGetValueAtIndex((CFArrayRef)spaces_ref, j);
                    if (space_ref == NULL || CFGetTypeID(space_ref) != CFDictionaryGetTypeID()) {
                        continue;
                    }
                    CFDictionaryRef space_dict = (CFDictionaryRef)space_ref;
                    uint64_t sid = dict_space_id(space_dict);
                    if (sid == 0) {
                        continue;
                    }
                    int32_t type = -1;
                    CFTypeRef type_ref = CFDictionaryGetValue(space_dict, CFSTR("type"));
                    if (!cf_number_to_i32(type_ref, &type)) {
                        type = -1;
                    }
                    napi_value js_space = NULL;
                    napi_value js_id = NULL;
                    napi_value js_type = NULL;
                    if (napi_create_object(env, &js_space) != napi_ok || js_space == NULL) {
                        continue;
                    }
                    if (napi_create_double(env, (double)sid, &js_id) != napi_ok || js_id == NULL) {
                        continue;
                    }
                    if (napi_create_int32(env, type, &js_type) != napi_ok || js_type == NULL) {
                        continue;
                    }
                    if (napi_set_named_property(env, js_space, "id", js_id) != napi_ok) {
                        continue;
                    }
                    if (napi_set_named_property(env, js_space, "type", js_type) != napi_ok) {
                        continue;
                    }
                    if (napi_set_element(env, js_spaces, out_space_idx, js_space) == napi_ok) {
                        out_space_idx++;
                    }
                }
            }

            if (napi_set_named_property(env, js_disp, "spaces", js_spaces) != napi_ok) {
                continue;
            }
            if (napi_set_element(env, result, out_disp_idx, js_disp) == napi_ok) {
                out_disp_idx++;
            }
        }
    }

    CFRelease(displays);
    return result;
}

static napi_value js_get_window_space_ids(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1] = {NULL};
    uint32_t wid = 0;

    if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok ||
        argc < 1 || !parse_strict_u32(env, argv[0], &wid)) {
        napi_value empty = NULL;
        (void)napi_create_array(env, &empty);
        return empty;
    }

    if (pthread_once(&g_sls_once, load_sls_once) != 0 || !g_sls.loaded) {
        napi_value empty = NULL;
        (void)napi_create_array(env, &empty);
        return empty;
    }
    int32_t cid = g_sls.main_connection_id();
    if (cid < 1) {
        napi_value empty = NULL;
        (void)napi_create_array(env, &empty);
        return empty;
    }

    CFArrayRef wid_array = create_single_wid_array(wid);
    if (wid_array == NULL) {
        napi_value empty = NULL;
        (void)napi_create_array(env, &empty);
        return empty;
    }

    napi_value result = copy_window_space_ids_js(env, &g_sls, cid, wid_array, 0, NULL);
    CFRelease(wid_array);
    return result;
}

static napi_value js_move_own_window_to_space(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2] = {NULL, NULL};
    uint32_t wid = 0;
    uint64_t target_space_id = 0;

    if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok ||
        argc < 2 ||
        !parse_strict_u32(env, argv[0], &wid) ||
        !parse_strict_space_id(env, argv[1], &target_space_id)) {
        return make_move_result(env, false, false, NULL, "invalid_args");
    }

    if (!is_own_window(wid)) {
        return make_move_result(env, false, false, NULL, "not_own_pid");
    }

    if (pthread_once(&g_sls_once, load_sls_once) != 0 || !g_sls.loaded) {
        return make_move_result(env, false, false, NULL, "unavailable");
    }
    int32_t cid = g_sls.main_connection_id();
    if (cid < 1) {
        return make_move_result(env, false, false, NULL, "unavailable");
    }

    if (!is_live_user_desktop_space(&g_sls, cid, target_space_id)) {
        return make_move_result(env, false, false, NULL, "invalid_target_space");
    }

    CFArrayRef wid_array = create_single_wid_array(wid);
    if (wid_array == NULL) {
        return make_move_result(env, false, false, NULL, "alloc_failed");
    }

    (void)g_sls.move_windows_to_managed_space(cid, wid_array, target_space_id);

    bool matched = false;
    napi_value readback =
        copy_window_space_ids_js(env, &g_sls, cid, wid_array, target_space_id, &matched);
    CFRelease(wid_array);

    if (readback == NULL) {
        return make_move_result(env, false, false, NULL, "readback_failed");
    }
    /* On verified success, the original binary omits `reason` (sets NULL). */
    return make_move_result(env, matched, matched, readback, matched ? NULL : "readback_mismatch");
}

int32_t node_api_module_get_api_version_v1(void) {
    return 8;
}

napi_value napi_register_module_v1(napi_env env, napi_value exports) {
    static const struct {
        const char *name;
        napi_callback cb;
    } kExports[] = {
        {"isAvailable", js_is_available},
        {"disclosedSymbols", js_disclosed_symbols},
        {"getActiveSpaceId", js_get_active_space_id},
        {"getManagedSpaces", js_get_managed_spaces},
        {"getWindowSpaceIds", js_get_window_space_ids},
        {"moveOwnWindowToSpace", js_move_own_window_to_space},
    };

    for (size_t i = 0; i < sizeof(kExports) / sizeof(kExports[0]); i++) {
        napi_value fn = NULL;
        if (napi_create_function(env, kExports[i].name, NAPI_AUTO_LENGTH, kExports[i].cb, NULL, &fn) == napi_ok &&
            fn != NULL) {
            (void)napi_set_named_property(env, exports, kExports[i].name, fn);
        }
    }
    return exports;
}
