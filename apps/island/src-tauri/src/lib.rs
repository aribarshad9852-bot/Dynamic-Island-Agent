//! Agent Island shell (Tauri 2).
//!
//! Responsibilities (everything native lives here, never in the webview):
//!  - the island window: frameless, transparent, always-on-top,
//!    non-activating (WS_EX_NOACTIVATE), top-center of the monitor work area
//!  - system tray with Open / Settings / Pause all / History / Quit
//!  - global push-to-talk hotkey (default Ctrl+Shift+Space)
//!  - the agent daemon child process + typed versioned JSON-lines bridge
//!  - Windows Credential Manager (all key material, never on disk)

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Arc;

use tauri::{
    AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_global_shortcut::ShortcutState;

mod credentials;
mod daemon;
mod island;
mod protocol;
#[cfg(windows)]
mod win;

use daemon::DaemonHandle;
use parking_lot::Mutex;

pub struct ShellState {
    pub daemon: Arc<DaemonHandle>,
    pub island_expanded: Mutex<bool>,
}

#[tauri::command]
async fn ui_command(app: AppHandle, state: tauri::State<'_, ShellState>, command: serde_json::Value) -> Result<(), String> {
    let kind = protocol::payload_str(&command, "kind");
    match kind.as_str() {
        // ---- shell-native window management ----
        protocol::ui_kinds::PRESENTATION => {
            let mode = protocol::payload_str(&command, "mode");
            if let Some(window) = app.get_webview_window("island") {
                island::place(&window, &mode);
                *state.island_expanded.lock() = mode == "expanded";
            }
        }
        protocol::ui_kinds::WINDOW_HIDE => {
            if let Some(window) = app.get_webview_window("island") {
                let _ = window.hide();
            }
        }
        protocol::ui_kinds::SETTINGS_OPEN => open_settings(&app)?,
        protocol::ui_kinds::HISTORY_OPEN => open_settings(&app)?, // History is a settings section
        protocol::ui_kinds::GALLERY_OPEN => open_gallery(&app)?,
        protocol::ui_kinds::FOCUS_BORROW => {
            if let Some(window) = app.get_webview_window("island") {
                island::borrow_focus(&window);
            }
        }
        protocol::ui_kinds::FOCUS_RELEASE => {
            if let Some(window) = app.get_webview_window("island") {
                island::return_focus(&window);
            }
        }
        // ---- credentials: Windows Credential Manager (via keyring) ----
        protocol::ui_kinds::SECRET_SET => {
            let account = protocol::payload_str(&command, "account");
            let secret = protocol::payload_str(&command, "secret");
            if secret.is_empty() {
                return Err("empty secret".into());
            }
            // Never log the secret; only its outcome.
            credentials::set_secret(&account, &secret).map_err(|e| e.to_string())?;
            let _ = tauri::Emitter::emit(
                &app,
                "shell://event",
                daemon::ShellEventPayload {
                    channel: "secret.settled".into(),
                    data: serde_json::json!({ "ok": true, "message": "Saved to Windows Credential Manager" }),
                },
            );
        }
        protocol::ui_kinds::SECRET_DELETE => {
            let account = protocol::payload_str(&command, "account");
            let removed = credentials::delete_secret(&account).map_err(|e| e.to_string())?;
            let _ = tauri::Emitter::emit(
                &app,
                "shell://event",
                daemon::ShellEventPayload {
                    channel: "secret.settled".into(),
                    data: serde_json::json!({ "ok": removed, "message": if removed { "Removed" } else { "Nothing stored" } }),
                },
            );
        }
        // ---- everything else is forwarded to the agent daemon ----
        _ => {
            let frame_kind = daemon_forward_kind(&kind);
            daemon::send(&state.daemon, &frame_kind, command).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// Map UI command kinds onto daemon protocol kinds.
fn daemon_forward_kind(kind: &str) -> String {
    match kind {
        "task.create" => "task.create".into(),
        "task.cancel" => "task.cancel".into(),
        "task.pause" => "task.pause".into(),
        "task.resume" => "task.resume".into(),
        "task.retry" => "task.retry".into(),
        "approval.decide" => "approval.decide".into(),
        "settings.get" => "settings.get".into(),
        "settings.update" => "settings.update".into(),
        "grants.list" => "grants.list".into(),
        "grants.grant" => "grants.grant".into(),
        "grants.revoke" => "grants.revoke".into(),
        "history.list" => "history.list".into(),
        "history.get" => "history.get".into(),
        "history.clear" => "history.clear".into(),
        "diag.snapshot" => "diag.snapshot".into(),
        "tasks.pauseAll" => "tasks.pauseAll".into(),
        "tasks.resumeAll" => "tasks.resumeAll".into(),
        other => other.to_string(),
    }
}

fn open_settings(app: &AppHandle) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window("settings") {
        let _ = existing.set_focus();
        return Ok(());
    }
    WebviewWindowBuilder::new(
        app,
        "settings",
        WebviewUrl::App("index.html#settings".into()),
    )
    .title("Agent Island — Settings")
    .inner_size(760.0, 560.0)
    .min_inner_size(560.0, 420.0)
    .resizable(true)
    .decorations(true)
    .skip_taskbar(false)
    .build()
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// The state gallery is a development-only window (spec §4).
fn open_gallery(app: &AppHandle) -> Result<(), String> {
    if std::env::var("AGENT_ISLAND_ENABLE_GALLERY").is_err() && !cfg!(debug_assertions) {
        return Ok(()); // silent no-op in release builds
    }
    if let Some(existing) = app.get_webview_window("gallery") {
        let _ = existing.set_focus();
        return Ok(());
    }
    WebviewWindowBuilder::new(
        app,
        "gallery",
        WebviewUrl::App("index.html#gallery".into()),
    )
    .title("Agent Island — state gallery (development)")
    .inner_size(740.0, 620.0)
    .min_inner_size(520.0, 400.0)
    .resizable(true)
    .decorations(true)
    .build()
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let open = MenuItem::with_id(app, "open", "Open island", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "Settings", true, None::<&str>)?;
    let pause_all = MenuItem::with_id(app, "pause_all", "Pause all agents", true, None::<&str>)?;
    let history = MenuItem::with_id(app, "history", "History", true, None::<&str>)?;
    #[cfg(debug_assertions)]
    let gallery = MenuItem::with_id(app, "gallery", "State gallery (dev)", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Agent Island", true, None::<&str>)?;

    let items: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> = vec![
        &open, &settings, &pause_all, &history,
    ];
    let menu = Menu::with_items(app, &items)?;
    #[cfg(debug_assertions)]
    menu.append(&gallery)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&quit)?;

    let mut tray = TrayIconBuilder::with_id("island-tray")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => {
                if let Some(window) = app.get_webview_window("island") {
                    let _ = window.show();
                    island::place(&window, "expanded");
                }
            }
            "settings" => {
                let _ = open_settings(app);
            }
            "history" => {
                let _ = open_settings(app);
            }
            "pause_all" => {
                if let Some(state) = app.try_state::<ShellState>() {
                    let _ = daemon::send(&state.daemon, "tasks.pauseAll", serde_json::json!({}));
                }
            }
            #[cfg(debug_assertions)]
            "gallery" => {
                let _ = open_gallery(app);
            }
            "quit" => {
                if let Some(state) = app.try_state::<ShellState>() {
                    daemon::shutdown(&state.daemon);
                }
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
                let app = tray.app_handle();
                if let Some(window) = app.get_webview_window("island") {
                    let _ = window.show();
                    island::place(&window, "expanded");
                }
            }
        });
    if let Some(icon) = app.default_window_icon().cloned() {
        tray = tray.icon(icon);
    }
    tray = tray.tooltip("Agent Island");
    tray.build(app)?;
    Ok(())
}

pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![ui_command]);

    builder
        .setup(|app| {
            let handle = app.handle();

            // 1) The island window: non-activating, top-center, compact.
            let island_window = handle
                .get_webview_window("island")
                .ok_or("island window missing from config")?;
            island::apply_no_focus_steal(&island_window);
            island::place(&island_window, "compact");

            // 2) Daemon (spawn + stdio bridge) — a real, live handle now.
            let daemon = daemon::spawn_and_start(handle.clone());
            let state = ShellState {
                daemon,
                island_expanded: Mutex::new(false),
            };
            handle.manage(state);

            // 3) Push-to-talk hotkey: press starts capture, release stops.
            use tauri_plugin_global_shortcut::GlobalShortcutExt;
            handle.global_shortcut().on_shortcut(
                "ctrl+shift+space",
                |app, _shortcut, event| {
                    let active = event.state == ShortcutState::Pressed;
                    // Never steal focus: the island listens via the event.
                    if let Some(window) = app.get_webview_window("island") {
                        let _ = window.show();
                    }
                    let _ = tauri::Emitter::emit(
                        app,
                        "shell://event",
                        daemon::ShellEventPayload {
                            channel: "ptt".into(),
                            data: serde_json::json!({ "active": active }),
                        },
                    );
                },
            )?;

            // 4) Tray.
            build_tray(handle)?;

            // 5) Keep the island centered across monitor/DPI changes.
            island::watch_geometry(handle);

            Ok(())
        })
        .on_window_event(|window, event| {
            // The island never takes focus on show; text entry borrows it
            // explicitly via focus.borrow / focus.release commands. When the
            // island loses focus and no panel is expanded, give focus back to
            // the app that had it and re-arm non-activation.
            if window.label() == "island" {
                if let WindowEvent::Focused(false) = event {
                    let app = window.app_handle().clone();
                    if let Some(state) = app.try_state::<ShellState>() {
                        let expanded = *state.island_expanded.lock();
                        if !expanded {
                            if let Some(w) = app.get_webview_window("island") {
                                island::return_focus(&w);
                            }
                        }
                    }
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("failed to run Agent Island shell");
}
