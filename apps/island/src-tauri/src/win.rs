//! Windows-specific integration, isolated behind one module (spec §0:
//! platform capabilities live in explicit adapters).
//!
//! - WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW so the island never steals focus.
//! - True per-monitor work area via MonitorFromWindow + GetMonitorInfoW.
//! - Foreground remember/restore for the text-entry focus borrowing path.

#![cfg(windows)]

use tauri::WebviewWindow;
use windows_sys::Win32::Foundation::{HWND, RECT};
use windows_sys::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows_sys::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowLongPtrW, SetForegroundWindow, SetWindowLongPtrW,
    GetWindowThreadProcessId, GWL_EXSTYLE, SetWindowPos, SWP_NOMOVE, SWP_NOSIZE,
    SWP_FRAMECHANGED, HWND_NOTOPMOST, HWND_TOPMOST,
    WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
};

const WS_EX_NOACTIVATE_TOOLWINDOW: u32 = WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;

fn hwnd_of(window: &WebviewWindow) -> Option<HWND> {
    window.hwnd().ok().map(|h| h.0 as HWND)
}

/// Add or remove the no-activate + tool-window extended styles.
pub fn set_no_activate(window: &WebviewWindow, no_activate: bool) {
    let Some(hwnd) = hwnd_of(window) else { return };
    unsafe {
        let mut ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        if no_activate {
            ex_style |= WS_EX_NOACTIVATE_TOOLWINDOW as isize;
        } else {
            ex_style &= !(WS_EX_NOACTIVATE_TOOLWINDOW as isize);
        }
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex_style);
        // Re-apply topmost so the style change keeps z-order stable.
        let after = if no_activate { HWND_TOPMOST } else { HWND_NOTOPMOST };
        SetWindowPos(hwnd, after, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_FRAMECHANGED);
        if no_activate {
            SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
        }
    }
}

/// The previously focused window, remembered before borrowing focus.
static PREVIOUS_FOREGROUND: std::sync::atomic::AtomicIsize =
    std::sync::atomic::AtomicIsize::new(0);
static HAS_PREVIOUS: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn remember_foreground() {
    unsafe {
        let hwnd = GetForegroundWindow() as isize;
        PREVIOUS_FOREGROUND.store(hwnd, std::sync::atomic::Ordering::SeqCst);
        HAS_PREVIOUS.store(hwnd != 0, std::sync::atomic::Ordering::SeqCst);
    }
}

/// Focus the island window even though it was NOACTIVATE until now.
pub fn focus_foreground_to(window: &WebviewWindow) {
    let Some(hwnd) = hwnd_of(window) else { return };
    unsafe {
        // Classic foreground dance: attach to the current foreground
        // thread, set ourselves foreground, detach.
        let mut fg_pid = 0u32;
        let fg_thread = GetWindowThreadProcessId(GetForegroundWindow(), &mut fg_pid);
        let our_thread = GetCurrentThreadId();
        if fg_thread != 0 && fg_thread != our_thread {
            AttachThreadInput(our_thread, fg_thread, 1);
        }
        SetForegroundWindow(hwnd);
        let _ = window.set_focus();
        if fg_thread != 0 && fg_thread != our_thread {
            AttachThreadInput(our_thread, fg_thread, 0);
        }
    }
}

/// Give focus back to the application that had it before the island borrowed it.
pub fn restore_foreground() {
    let hwnd = PREVIOUS_FOREGROUND.load(std::sync::atomic::Ordering::SeqCst);
    if HAS_PREVIOUS.load(std::sync::atomic::Ordering::SeqCst) && hwnd != 0 {
        unsafe {
            SetForegroundWindow(hwnd as HWND);
        }
        HAS_PREVIOUS.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

/// True work area of the monitor hosting the island (taskbar excluded).
pub fn work_area_for_hwnd(window: &WebviewWindow) -> Option<(f64, f64, f64, f64)> {
    let Some(hwnd) = hwnd_of(window) else { return None };
    unsafe {
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if monitor.is_null() {
            return None;
        }
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            rcMonitor: RECT { left: 0, top: 0, right: 0, bottom: 0 },
            rcWork: RECT { left: 0, top: 0, right: 0, bottom: 0 },
            dwFlags: 0,
        };
        if GetMonitorInfoW(monitor, &mut info) == 0 {
            return None;
        }
        let RECT { left, top, right, bottom } = info.rcWork;
        Some((left as f64, top as f64, (right - left) as f64, (bottom - top) as f64))
    }
}
