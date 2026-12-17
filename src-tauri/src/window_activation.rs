use tauri::Manager;

pub(crate) fn show_main_window(app: &tauri::AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.show();
        let _ = main.unminimize();
        let _ = main.set_focus();
    }
}

/// The shell launched this process, but the existing instance will show the file.
/// Grant only that instance permission, before the single-instance plugin forwards argv and exits.
#[cfg(target_os = "windows")]
pub(crate) fn allow_existing_instance_foreground(identifier: &str) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        AllowSetForegroundWindow, FindWindowW, GetWindowThreadProcessId,
    };

    // Match tauri-plugin-single-instance 2.x's hidden receiver, not the changing document title.
    let class: Vec<u16> = format!("{identifier}-sic\0").encode_utf16().collect();
    let title: Vec<u16> = format!("{identifier}-siw\0").encode_utf16().collect();
    let mut pid = 0;
    // SAFETY: both UTF-16 strings are NUL-terminated and pid is a valid output pointer.
    unsafe {
        let receiver = FindWindowW(class.as_ptr(), title.as_ptr());
        if !receiver.is_null() && GetWindowThreadProcessId(receiver, &mut pid) != 0 && pid != 0 {
            // Windows can decline the grant. File forwarding must still proceed.
            let _ = AllowSetForegroundWindow(pid);
        }
    }
}
