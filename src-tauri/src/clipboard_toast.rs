//! 剪贴板快捷打开：右下角不抢焦点提示窗

use tauri::{AppHandle, Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const CLIPBOARD_TOAST_LABEL: &str = "clipboard-toast-window";
const TOAST_WIDTH: f64 = 392.0;
const TOAST_HEIGHT: f64 = 96.0;
const TOAST_MARGIN: i32 = 16;

/// 启动时预创建隐藏窗口，保证第一次复制就能弹出
pub fn ensure_clipboard_toast_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(CLIPBOARD_TOAST_LABEL) {
        return Ok(window);
    }

    let window = WebviewWindowBuilder::new(
        app,
        CLIPBOARD_TOAST_LABEL,
        WebviewUrl::App("index.html".into()),
    )
    .title("ReFast 剪贴板提示")
    .inner_size(TOAST_WIDTH, TOAST_HEIGHT)
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false)
    .focusable(false)
    .visible(false)
    .shadow(false)
    .build()
    .map_err(|e| format!("创建剪贴板提示窗失败: {}", e))?;

    apply_no_activate(&window);
    Ok(window)
}

fn apply_no_activate(window: &WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        if let Ok(hwnd) = window.hwnd() {
            let hwnd = hwnd.0 as isize;
            unsafe {
                apply_no_activate_hwnd(hwnd);
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
    }
}

#[cfg(target_os = "windows")]
unsafe fn apply_no_activate_hwnd(hwnd: isize) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
        WS_EX_TOPMOST,
    };

    let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
    let next = ex_style
        | (WS_EX_NOACTIVATE as isize)
        | (WS_EX_TOOLWINDOW as isize)
        | (WS_EX_TOPMOST as isize);
    SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
}

#[cfg(target_os = "windows")]
fn cursor_work_area() -> Option<(i32, i32, i32, i32)> {
    use windows_sys::Win32::Foundation::{POINT, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;

    unsafe {
        let mut point = POINT { x: 0, y: 0 };
        if GetCursorPos(&mut point) == 0 {
            return None;
        }
        let monitor = MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST);
        if monitor == 0 {
            return None;
        }
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            rcMonitor: RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            },
            rcWork: RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            },
            dwFlags: 0,
        };
        if GetMonitorInfoW(monitor, &mut info) == 0 {
            return None;
        }
        Some((
            info.rcWork.left,
            info.rcWork.top,
            info.rcWork.right,
            info.rcWork.bottom,
        ))
    }
}

fn position_bottom_right(window: &WebviewWindow) -> Result<(), String> {
    let size = window
        .outer_size()
        .map_err(|e| format!("读取提示窗尺寸失败: {}", e))?;
    let width = size.width as i32;
    let height = size.height as i32;

    #[cfg(target_os = "windows")]
    let work = cursor_work_area();
    #[cfg(not(target_os = "windows"))]
    let work: Option<(i32, i32, i32, i32)> = None;

    let (left, top, right, bottom) = if let Some(area) = work {
        area
    } else if let Ok(Some(monitor)) = window.primary_monitor() {
        let pos = monitor.position();
        let mon = monitor.size();
        (
            pos.x,
            pos.y,
            pos.x + mon.width as i32,
            pos.y + mon.height as i32,
        )
    } else {
        return Err("找不到可用显示器".to_string());
    };

    let x = (right - width - TOAST_MARGIN).max(left + TOAST_MARGIN);
    let y = (bottom - height - TOAST_MARGIN).max(top + TOAST_MARGIN);
    window
        .set_position(PhysicalPosition::new(x, y))
        .map_err(|e| format!("放置提示窗失败: {}", e))?;
    Ok(())
}

fn hwnd_of(window: &WebviewWindow) -> Option<isize> {
    #[cfg(target_os = "windows")]
    {
        window.hwnd().ok().map(|hwnd| hwnd.0 as isize)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
        None
    }
}

fn show_without_activating(window: &WebviewWindow) -> Result<(), String> {
    position_bottom_right(window)?;
    apply_no_activate(window);

    // 先走 Tauri show，让内部可见状态和系统窗口一致；再用 SW_SHOWNOACTIVATE 避免抢焦点。
    window
        .show()
        .map_err(|e| format!("显示提示窗失败: {}", e))?;

    #[cfg(target_os = "windows")]
    {
        if let Some(hwnd) = hwnd_of(window) {
            unsafe {
                use windows_sys::Win32::UI::WindowsAndMessaging::{
                    SetWindowPos, ShowWindow, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
                    SWP_SHOWWINDOW, SW_SHOWNOACTIVATE,
                };
                ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                SetWindowPos(
                    hwnd,
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
            }
        }
    }

    Ok(())
}

fn hide_toast_window(window: &WebviewWindow) -> Result<(), String> {
    window
        .hide()
        .map_err(|e| format!("隐藏提示窗失败: {}", e))?;

    // Tauri hide 若内部状态不同步，再用 Win32 藏一次，避免提示窗留在屏幕上。
    #[cfg(target_os = "windows")]
    {
        if let Some(hwnd) = hwnd_of(window) {
            unsafe {
                use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE};
                ShowWindow(hwnd, SW_HIDE);
            }
        }
    }

    Ok(())
}

fn clipboard_toast_enabled(app: &AppHandle) -> bool {
    let dir = match app.path().app_data_dir() {
        Ok(path) => path,
        Err(_) => return true,
    };
    match crate::settings::load_settings(&dir) {
        Ok(settings) => settings.clipboard_toast_enabled,
        Err(_) => true,
    }
}

/// 显示右下角提示窗，不抢当前输入焦点
#[tauri::command]
pub async fn show_clipboard_toast(app: AppHandle) -> Result<(), String> {
    if !clipboard_toast_enabled(&app) {
        return Ok(());
    }

    if let Some(launcher) = app.get_webview_window("launcher") {
        if launcher.is_visible().unwrap_or(false) {
            return Ok(());
        }
    }

    let window = ensure_clipboard_toast_window(&app)?;
    show_without_activating(&window)
}

/// 隐藏右下角提示窗
#[tauri::command]
pub async fn hide_clipboard_toast(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(CLIPBOARD_TOAST_LABEL) {
        hide_toast_window(&window)?;
    }
    Ok(())
}
