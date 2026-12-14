use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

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

fn show_and_focus(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn toggle_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let is_visible = window.is_visible().unwrap_or(false);
        let is_focused = window.is_focused().unwrap_or(false);
        if is_visible && is_focused {
            let _ = window.minimize();
        } else {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        toggle_window(app);
                    }
                })
                .build(),
        )
        .setup(|app| {
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                paint_title_bar_black(&window);
            }

            // Register Ctrl+Shift+J global hotkey to summon/toggle Jord from anywhere
            let shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyJ);
            let _ = app.global_shortcut().register(shortcut);

            // System tray menu: Open Jord, Reload, Quit
            let open_item = MenuItem::with_id(app, "open", "Open Jord", true, None::<&str>)?;
            let reload_item = MenuItem::with_id(app, "reload", "Reload", true, None::<&str>)?;
            let setup_item = MenuItem::with_id(app, "setup", "Change bridge", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open_item, &reload_item, &setup_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Jord (Ctrl+Shift+J)")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show_and_focus(app),
                    "reload" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.eval("window.location.reload()");
                        }
                    }
                    "setup" => {
                        if let Some(win) = app.get_webview_window("main") {
                            if let Ok(url) = "http://tauri.localhost/index.html".parse() { let _ = win.navigate(url); }
                            show_and_focus(app);
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_and_focus(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }

            let _ = tray_builder.build(app)?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Jord desktop");
}
