// GNOME 使用 GTK 已依赖的 GIO。每个实例都有独立的待提交修改，丢弃实例即放弃修改。
use super::{AppResult, MODE, URL};
use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::ptr;

type Handle = *mut c_void;

#[link(name = "gio-2.0")]
extern "C" {
    fn g_settings_schema_source_get_default() -> Handle;
    fn g_settings_schema_source_lookup(
        source: Handle,
        name: *const c_char,
        recursive: c_int,
    ) -> Handle;
    fn g_settings_schema_has_key(schema: Handle, key: *const c_char) -> c_int;
    fn g_settings_schema_unref(schema: Handle);
    fn g_settings_new_full(schema: Handle, backend: Handle, path: *const c_char) -> Handle;
    fn g_settings_delay(settings: Handle);
    fn g_settings_get_string(settings: Handle, key: *const c_char) -> *mut c_char;
    fn g_settings_set_string(settings: Handle, key: *const c_char, value: *const c_char) -> c_int;
    fn g_settings_apply(settings: Handle);
    fn g_settings_sync();
}

#[link(name = "gobject-2.0")]
extern "C" {
    fn g_object_unref(object: Handle);
}

#[link(name = "glib-2.0")]
extern "C" {
    fn g_free(data: Handle);
}

pub(super) struct Proxy(Handle);

impl Drop for Proxy {
    fn drop(&mut self) {
        unsafe { g_object_unref(self.0) }
    }
}

impl Proxy {
    pub(super) fn open() -> AppResult<Self> {
        // 直接 g_settings_new 遇到缺失 schema 会终止进程。先确认 schema 和两个键可用。
        const UNAVAILABLE: &str = "无法读取 GNOME 系统代理设置，请切换至手动模式";
        unsafe {
            let source = g_settings_schema_source_get_default();
            if source.is_null() {
                return Err(UNAVAILABLE.into());
            }
            let schema =
                g_settings_schema_source_lookup(source, c"org.gnome.system.proxy".as_ptr(), 1);
            if schema.is_null() {
                return Err(UNAVAILABLE.into());
            }
            let settings = if g_settings_schema_has_key(schema, MODE.as_ptr()) != 0
                && g_settings_schema_has_key(schema, URL.as_ptr()) != 0
            {
                g_settings_new_full(schema, ptr::null_mut(), ptr::null())
            } else {
                ptr::null_mut()
            };
            g_settings_schema_unref(schema);
            if settings.is_null() {
                return Err(UNAVAILABLE.into());
            }
            g_settings_delay(settings);
            Ok(Self(settings))
        }
    }

    pub(super) fn get(&self, key: &CStr) -> AppResult<String> {
        unsafe {
            let value = g_settings_get_string(self.0, key.as_ptr());
            if value.is_null() {
                return Err("无法读取 GNOME 代理设置".into());
            }
            let text = CStr::from_ptr(value).to_str().map(str::to_owned);
            g_free(value.cast());
            Ok(text.map_err(|_| "无法识别 GNOME 代理设置")?)
        }
    }

    pub(super) fn set(&mut self, key: &CStr, value: &str) -> AppResult<()> {
        let value = CString::new(value).map_err(|_| "无效的 GNOME 代理设置")?;
        if unsafe { g_settings_set_string(self.0, key.as_ptr(), value.as_ptr()) } == 0 {
            return Err("无法写入 GNOME 代理设置，请检查权限".into());
        }
        Ok(())
    }

    pub(super) fn apply(self) {
        unsafe {
            g_settings_apply(self.0);
            // 守护进程很快就会退出，先等待后端提交，再由上层重新读取校验。
            g_settings_sync();
        }
    }
}
