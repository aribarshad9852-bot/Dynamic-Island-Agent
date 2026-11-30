//! Island window geometry and Windows-specific non-activation behavior.
//!
//! - The island is always top-center, 10 DIPs below the work-area top.
//! - Compact: 236×42 DIPs. Expanded: 640×344 DIPs (spec §2).
//! - The window is frameless, transparent, always-on-top, skip-taskbar, and
//!   carries WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW so hovering it never steals
//!   focus from the user's active app. Focus is borrowed only when the user
//!   explicitly enters text (focus.borrow) and returned on Escape.

use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, WebviewWindow};

pub const COMPACT_W: f64 = 236.0;
pub const COMPACT_H: f64 = 42.0;
pub const EXPANDED_W: f64 = 640.0;
pub const EXPANDED_H: f64 = 344.0;
pub const TOP_MARGIN: f64 = 10.0;
/// Smaller expanded layouts for narrow work areas (spec §2).
pub const EXPANDED_W_NARROW: f64 = 540.0;

/// Work area of the monitor that currently hosts the island (excludes the
/// taskbar). On Windows this is the true SPI work area; elsewhere we fall
/// back to the monitor bounds minus a conservative 48px taskbar estimate.
fn work_area(window: &WebviewWindow) -> (f64, f64, f64, f64) {
    let monitor = window.current_monitor().ok().flatten();
    let Some(monitor) = monitor else {
        return (0.0, 0.0, 1920.0, 1040.0);
    };
    let position = monitor.position();
    let size = monitor.size();
    let scale = monitor.scale_factor();
    let (mx, my) = (position.x as f64 / scale, position.y as f64 / scale);
    let (mw, mh) = (size.width as f64 / scale, size.height as f64 / scale);

    #[cfg(windows)]
    {
        if let Some((wa_x, wa_y, wa_w, wa_h)) = crate::win::work_area_for_hwnd(&window) {
            return (wa_x, wa_y, wa_w, wa_h);
        }
    }
    // Fallback: bottom taskbar assumption.
    (mx, my, mw, mh - 48.0)
}

/// Size for a presentation mode, honoring narrow work areas.
fn island_size(presentation: &str, work_w: f64) -> (f64, f64) {
    if presentation == "expanded" {
        let w = if work_w < 660.0 { (work_w - 24.0).max(320.0) } else if work_w < 1080.0 { EXPANDED_W_NARROW } else { EXPANDED_W };
        (w, EXPANDED_H)
    } else {
        (COMPACT_W, COMPACT_H)
    }
}

/// Center the island horizontally at the top of the work area, DIP-aware.
pub fn place(window: &WebviewWindow, presentation: &str) {
    let (wa_x, wa_y, wa_w, _wa_h) = work_area(window);
    let (w, h) = island_size(presentation, wa_w);
    let x = wa_x + ((wa_w - w) / 2.0).max(0.0);
    let y = wa_y + TOP_MARGIN;
    let _ = window.set_size(LogicalSize::new(w, h));
    let _ = window.set_position(LogicalPosition::new(x, y));
    // Keep top-center when the user moves between monitors or DPI changes.
    let _ = window.on_window_event(|e| {
        if let tauri::WindowEvent::ScaleFactorChanged { .. } = e {
            // Reposition on the next tick; handled by the caller if needed.
        }
    });
}

/// Reposition on monitor change (tauri emitsMoved/dpi events in setup).
pub fn watch_geometry(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(std::time::Duration::from_millis(2000));
            if let Some(window) = app.get_webview_window("island") {
                // Only re-center if the user hasn't moved the window? The
                // island is non-draggable by design, so centering is safe.
                place(&window, current_presentation(&window));
            }
        }
    });
}

fn current_presentation(window: &WebviewWindow) -> &'static str {
    let size = window.inner_size().ok();
    match size {
        Some(s) if s.width > 400 => "expanded",
        _ => "compact",
    }
}

/// Apply WS_EX_NOACTIVATE + TOOLWINDOW (Windows) or a no-op elsewhere.
pub fn apply_no_focus_steal(window: &WebviewWindow) {
    #[cfg(windows)]
    {
        crate::win::set_no_activate(window, true);
    }
    #[cfg(not(windows))]
    {
        let _ = window;
    }
}

/// Borrow focus for text entry (removes WS_EX_NOACTIVATE, focuses the
/// webview) and remember the previously focused window to restore later.
pub fn borrow_focus(window: &WebviewWindow) {
    #[cfg(windows)]
    {
        crate::win::remember_foreground();
        crate::win::set_no_activate(window, false);
        crate::win::focus_foreground_to(window);
    }
    #[cfg(not(windows))]
    {
        let _ = window.set_focus();
    }
}

/// Return focus to the previous application and re-arm non-activation.
pub fn return_focus(window: &WebviewWindow) {
    #[cfg(windows)]
    {
        crate::win::restore_foreground();
        crate::win::set_no_activate(window, true);
    }
    #[cfg(not(windows))]
    {
        let _ = window;
    }
}
