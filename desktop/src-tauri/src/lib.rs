use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, UserAttentionType, WindowEvent,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

use std::sync::Mutex;
use tauri_plugin_updater::UpdaterExt;

static QUITTING: AtomicBool = AtomicBool::new(false);

/// Paint the native Windows 11 title bar pure black and hide the top-left icon and title text
/// (while keeping the taskbar/Alt-Tab title & icon and native minimize/maximize/close buttons).
/// Windows 10 ignores the DWM color attributes and keeps the dark-mode title bar from `"theme": "Dark"`.
#[cfg(windows)]
fn paint_title_bar_black(window: &tauri::WebviewWindow) {
    use std::ffi::c_void;

    #[repr(C)]
    struct WtaOptions {
        flags: u32,
        mask: u32,
    }

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(hwnd: isize, attr: u32, value: *const c_void, size: u32) -> i32;
    }

    #[link(name = "uxtheme")]
    extern "system" {
        fn SetWindowThemeAttribute(
            hwnd: isize,
            e_attribute: u32,
            pv_attribute: *const c_void,
            cb_attribute: u32,
        ) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn CreateIcon(
            hinstance: isize,
            width: i32,
            height: i32,
            planes: u8,
            bits_pixel: u8,
            lpb_and_bits: *const u8,
            lpb_xor_bits: *const u8,
        ) -> isize;
        fn SendMessageW(hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> isize;
    }

    const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
    const DWMWA_BORDER_COLOR: u32 = 34;
    const DWMWA_CAPTION_COLOR: u32 = 35;
    const DWMWA_TEXT_COLOR: u32 = 36;

    const WTA_NONCLIENT: u32 = 1;
    const WTNCA_NODRAWCAPTION: u32 = 0x0000_0001;
    const WTNCA_NODRAWICON: u32 = 0x0000_0002;
    const WM_SETICON: u32 = 0x0080;
    const ICON_SMALL: usize = 0;

    let Ok(hwnd) = window.hwnd() else { return };
    let hwnd = hwnd.0 as isize;
    // COLORREF is 0x00BBGGRR.
    let settings: [(u32, u32); 4] = [
        (DWMWA_USE_IMMERSIVE_DARK_MODE, 1),
        (DWMWA_CAPTION_COLOR, 0x0000_0000),
        (DWMWA_BORDER_COLOR, 0x001C_1C1C),
        (DWMWA_TEXT_COLOR, 0x00EC_ECEC),
    ];
    for (attr, value) in settings {
        unsafe {
            DwmSetWindowAttribute(hwnd, attr, &value as *const u32 as *const c_void, 4);
        }
    }

    let mask = WTNCA_NODRAWCAPTION | WTNCA_NODRAWICON;
    let opts = WtaOptions { flags: mask, mask };
    unsafe {
        SetWindowThemeAttribute(
            hwnd,
            WTA_NONCLIENT,
            &opts as *const WtaOptions as *const c_void,
            std::mem::size_of::<WtaOptions>() as u32,
        );
        // Windows 11 DWM ignores WTNCA_NODRAWICON for the top-left 16x16 caption icon,
        // so assign a 1x1 transparent icon to ICON_SMALL while keeping ICON_BIG for the taskbar.
        let and_mask: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
        let xor_mask: [u8; 4] = [0x00, 0x00, 0x00, 0x00];
        let empty_icon = CreateIcon(0, 1, 1, 1, 1, and_mask.as_ptr(), xor_mask.as_ptr());
        if empty_icon != 0 {
            SendMessageW(hwnd, WM_SETICON, ICON_SMALL, empty_icon);
        }
    }
}

fn dispatch_native_event(window: &tauri::WebviewWindow, detail_json: &str) {
    let script = format!(
        "window.dispatchEvent(new CustomEvent('jord:native', {{ detail: {} }}));",
        detail_json
    );
    let _ = window.eval(&script);
}

fn show_and_focus(app: &AppHandle, focus_composer: bool) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        let _ = window.request_user_attention(None);
        dispatch_native_event(&window, r#"{"type":"foreground"}"#);
        if focus_composer {
            dispatch_native_event(&window, r#"{"type":"focusComposer"}"#);
        }
    }
}

fn toggle_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let is_visible = window.is_visible().unwrap_or(false);
        let is_focused = window.is_focused().unwrap_or(false);
        if is_visible && is_focused {
            let _ = window.hide();
        } else {
            show_and_focus(app, true);
        }
    }
}

// No remote IPC. The page can supply counts, never notification text.
fn counters(title: &str) -> Option<(u32, u32)> {
    let (chats, inbox) = title.strip_prefix("Jord · ")?.split_once(" · ")?;
    let counts = (chats.parse().ok()?, inbox.parse().ok()?);
    (counts.0 <= 100000 && counts.1 <= 100000).then_some(counts)
}

fn connect_window(app: &tauri::App) -> tauri::Result<()> {
    let handle = app.handle().clone();
    let previous = Mutex::new(None);
    let mut config = app.config().app.windows[0].clone();
    // Optional local provisioning for a managed desktop. Never include this file in the bundle.
    let origin_file = app.path().app_config_dir()?.join("bridge-origin.txt");
    if let Ok(origin) = std::fs::read_to_string(origin_file) {
        if let Ok(url) = tauri::Url::parse(origin.trim()) {
            if url.scheme() == "https"
                && url.username().is_empty()
                && url.password().is_none()
                && url.path() == "/"
                && url.query().is_none()
                && url.fragment().is_none()
            {
                config.url = tauri::WebviewUrl::External(url);
            }
        }
    }
    tauri::WebviewWindowBuilder::from_config(app, &config)?
        .initialization_script("Object.defineProperty(window,'__JORD_SHELL__',{value:true});")
        .on_new_window(move |url, _| {
            if matches!(url.scheme(), "https" | "http")
                && url.username().is_empty()
                && url.password().is_none()
            {
                let _ = handle.opener().open_url(url.as_str(), None::<String>);
            }
            tauri::webview::NewWindowResponse::Deny
        })
        .on_document_title_changed(move |window, title| {
            let Some((chats, inbox)) = counters(&title) else {
                return;
            };
            let total = chats + inbox;
            let caption = if total > 0 {
                format!("({total}) Jord")
            } else {
                "Jord".into()
            };
            let _ = window.set_title(&caption);
            if let Some(tray) = window.app_handle().tray_by_id("jord-tray") {
                let _ = tray.set_tooltip(Some(format!("{caption} (Ctrl+Shift+J)")));
            }
            let Ok(mut prev) = previous.lock() else {
                return;
            };
            let Some((old_chats, old_inbox)) = prev.replace((chats, inbox)) else {
                return;
            };
            if window.is_focused().unwrap_or(true) || (inbox <= old_inbox && chats <= old_chats) {
                return;
            }
            let (message, attention) = if inbox > old_inbox {
                (
                    "A pending request is waiting in your inbox.",
                    UserAttentionType::Critical,
                )
            } else {
                (
                    "New response ready in Jord.",
                    UserAttentionType::Informational,
                )
            };
            let _ = window
                .app_handle()
                .notification()
                .builder()
                .title("Jord")
                .body(message)
                .show();
            let _ = window.request_user_attention(Some(attention));
        })
        .build()?;
    Ok(())
}

static CHECKING: AtomicBool = AtomicBool::new(false);

fn check_update(app: AppHandle, item: MenuItem<tauri::Wry>, install: bool) {
    if CHECKING.swap(true, Ordering::SeqCst) {
        return;
    }
    let _ = item.set_enabled(false);
    let _ = item.set_text("Checking for updates…");
    tauri::async_runtime::spawn(async move {
        let result: tauri_plugin_updater::Result<String> = async {
            let updater = app
                .updater_builder()
                .timeout(std::time::Duration::from_secs(60))
                .build()?;
            let Some(update) = updater.check().await? else {
                return Ok(format!(
                    "Jord {} · Check for updates",
                    app.package_info().version
                ));
            };
            let label = format!("Install {} and restart", update.version);
            if install {
                let _ = item.set_text("Downloading update…");
                update.download_and_install(|_, _| {}, || {}).await?;
            } else {
                let _ = app
                    .notification()
                    .builder()
                    .title("Jord update available")
                    .body("Use the tray menu to update when you’re ready.")
                    .show();
            }
            Ok(label)
        }
        .await;
        let _ = item.set_text(result.unwrap_or_else(|_| "Update unavailable · Retry".to_string()));
        CHECKING.store(false, Ordering::SeqCst);
        let _ = item.set_enabled(true);
    });
}

#[cfg(test)]
mod tests {
    use super::counters;
    #[test]
    fn accepts_counts_only() {
        assert_eq!(counters("Jord · 2 · 3"), Some((2, 3)));
        for input in [
            "Jord",
            "Jord · 2 · -1",
            "Jord · 999999 · 0",
            "Jord · 3 · 4 · 5",
        ] {
            assert_eq!(counters(input), None);
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_and_focus(app, true);
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        toggle_window(app);
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                if !QUITTING.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            connect_window(app)?;
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                paint_title_bar_black(&window);
            }

            // Register Ctrl+Shift+J global hotkey to summon/toggle Jord from anywhere
            let shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyJ);
            let _ = app.global_shortcut().register(shortcut);

            // System tray menu: Open Jord, New Chat, Reload, Quit
            let open_item = MenuItem::with_id(app, "open", "Open Jord", true, None::<&str>)?;
            let new_chat_item = MenuItem::with_id(app, "new_chat", "New Chat", true, None::<&str>)?;
            let reload_item = MenuItem::with_id(app, "reload", "Reload UI", true, None::<&str>)?;
            let setup_item = MenuItem::with_id(app, "setup", "Change bridge", true, None::<&str>)?;
            let update_item =
                MenuItem::with_id(app, "update", "Check for updates", true, None::<&str>)?;
            let update_menu = update_item.clone();
            let quit_item = MenuItem::with_id(app, "quit", "Quit Jord", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[
                    &open_item,
                    &new_chat_item,
                    &reload_item,
                    &setup_item,
                    &update_item,
                    &quit_item,
                ],
            )?;

            let mut tray_builder = TrayIconBuilder::with_id("jord-tray")
                .menu(&menu)
                .tooltip("Jord (Ctrl+Shift+J)")
                .show_menu_on_left_click(false)
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "open" => show_and_focus(app, true),
                    "new_chat" => {
                        show_and_focus(app, false);
                        if let Some(win) = app.get_webview_window("main") {
                            dispatch_native_event(&win, r#"{"type":"openNewChat"}"#);
                        }
                    }
                    "reload" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.eval("window.location.reload()");
                        }
                    }
                    "setup" => {
                        if let Some(win) = app.get_webview_window("main") {
                            if let Ok(url) = "http://tauri.localhost/index.html?setup".parse() {
                                let _ = win.navigate(url);
                            }
                            show_and_focus(app, false);
                        }
                    }
                    "update" => {
                        let install = update_menu
                            .text()
                            .is_ok_and(|text| text.starts_with("Install "));
                        check_update(app.clone(), update_menu.clone(), install);
                    }
                    "quit" => {
                        QUITTING.store(true, Ordering::SeqCst);
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_and_focus(tray.app_handle(), true);
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }

            let _ = tray_builder.build(app)?;
            check_update(app.handle().clone(), update_item, false);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Jord desktop");
}
