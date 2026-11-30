//! Daemon process management: spawn the packaged Node agent daemon
//! (sidecar binary in release; `node dist/main.js` in development), speak
//! the versioned JSON-lines protocol over stdio, and restart it safely
//! with capped backoff if it crashes.
//!
//! The shell is the broker: the UI never talks to the daemon directly,
//! and the daemon never touches the OS keychain — credential resolution
//! round-trips through the shell (`secret.resolve` → `secret.value`).

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use parking_lot::Mutex;
use tauri::{AppHandle, Emitter, Manager};

use crate::protocol::{Envelope, PROTOCOL_VERSION};

/// Shared handle to the running daemon: the writer half for commands and
/// the child for lifecycle management.
pub struct DaemonHandle {
    child: Mutex<Child>,
    writer: Mutex<ChildStdin>,
    msg_counter: AtomicU64,
    data_dir: std::path::PathBuf,
    shutdown: AtomicBool,
}

#[derive(serde::Serialize, Clone)]
pub struct ShellEventPayload {
    pub channel: String,
    pub data: serde_json::Value,
}

pub fn shell_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

fn daemon_binary_name() -> &'static str {
    if cfg!(windows) {
        "agent-island-daemon.exe"
    } else {
        "agent-island-daemon"
    }
}

/// Spawn the daemon child process. Order of preference:
///   1. $AGENT_ISLAND_DAEMON_CMD (development override)
///   2. packaged sidecar binary next to the exe (release)
///   3. bundled `agent-island-daemon.cjs` resource next to the exe,
///      run with the machine's Node.js
///   4. `node apps/daemon/dist/main.js` discovered from the repo (dev builds)
fn spawn_child(data_dir: &std::path::Path) -> std::io::Result<Child> {
    if let Ok(cmd) = std::env::var("AGENT_ISLAND_DAEMON_CMD") {
        if !cmd.is_empty() {
            return spawn_from_cmd(&cmd, data_dir);
        }
    }

    let sidecar = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .map(|dir| dir.join(daemon_binary_name()));
    if let Some(path) = sidecar {
        if path.exists() {
            return Command::new(&path)
                .env("AGENT_ISLAND_DATA_DIR", data_dir)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn();
        }
    }

    // Packaged resource: the daemon bundled as `agent-island-daemon.cjs`,
    // installed next to the exe (or under resources\) by the installer, and
    // run with the machine's Node.js (present on any machine that built it).
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));
    if let Some(dir) = &exe_dir {
        for candidate in [
            dir.join("agent-island-daemon.cjs"),
            dir.join("resources/agent-island-daemon.cjs"),
        ] {
            if candidate.exists() {
                let path_str = candidate.display().to_string();
                if path_str.contains(' ') {
                    return spawn_from_cmd(&format!("node \"{}\"", path_str), data_dir);
                }
                return spawn_from_cmd(&format!("node {}", path_str), data_dir);
            }
        }
    }

    // Dev builds: find the workspace daemon from target/debug upward.
    if cfg!(debug_assertions) {
        if let Some(dir) = dev_workspace_root() {
            let main = dir.join("apps/daemon/dist/main.js");
            if main.exists() {
                return spawn_from_cmd(&format!("node {}", main.display()), data_dir);
            }
        }
    }

    Err(std::io::Error::new(
        std::io::ErrorKind::NotFound,
        "agent daemon binary not found (build it with `pnpm build:daemon`, or set AGENT_ISLAND_DAEMON_CMD)",
    ))
}

fn spawn_from_cmd(cmd: &str, data_dir: &std::path::Path) -> std::io::Result<Child> {
    // Support Windows paths with spaces: `node "C:\path with spaces\daemon.js"`.
    // When the remainder after the program is a single quoted path, treat it
    // as one argument instead of splitting on whitespace.
    let cmd_trimmed = cmd.trim();
    if let Some(rest) = cmd_trimmed.strip_prefix("node ") {
        let path = rest.trim().trim_matches('"');
        if path.contains(' ') && std::path::Path::new(path).exists() {
            return Command::new("node")
                .arg(path)
                .env("AGENT_ISLAND_DATA_DIR", data_dir)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn();
        }
        if path.contains(' ') {
            // Quoted path that does not exist as-is: use it verbatim anyway
            // (single-argument semantics), so the error is honest.
            return Command::new("node")
                .arg(path)
                .env("AGENT_ISLAND_DATA_DIR", data_dir)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn();
        }
    }
    let mut parts = cmd_trimmed.split_whitespace();
    let program = parts.next().unwrap_or("node");
    let args: Vec<&str> = parts.collect();
    Command::new(program)
        .args(&args)
        .env("AGENT_ISLAND_DATA_DIR", data_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
}

/// Walk up from the executable looking for the monorepo root (pnpm-workspace.yaml).
fn dev_workspace_root() -> Option<std::path::PathBuf> {
    let mut dir = std::env::current_exe().ok()?;
    dir.pop(); // strip the exe filename
    for _ in 0..8 {
        if dir.join("pnpm-workspace.yaml").exists() {
            return Some(dir);
        }
        if !dir.pop() {
            break;
        }
    }
    None
}

/// Spawn the daemon, wire the stdio bridge, and return the live handle.
/// Restarts with capped backoff if the process exits unexpectedly; stops
/// restarting after a deliberate [`shutdown`].
pub fn spawn_and_start(app: AppHandle) -> Arc<DaemonHandle> {
    let data_dir = daemon_data_dir(&app);
    let handle: Arc<DaemonHandle> = match spawn_child(&data_dir) {
        Ok(mut child) => {
            let stdin = child.stdin.take();
            let stdout = child.stdout.take();
            let stderr = child.stderr.take();
            match (stdin, stdout) {
                (Some(stdin), Some(stdout)) => {
                    let handle = Arc::new(DaemonHandle {
                        child: Mutex::new(child),
                        writer: Mutex::new(stdin),
                        msg_counter: AtomicU64::new(0),
                        data_dir: data_dir.clone(),
                        shutdown: AtomicBool::new(false),
                    });
                    // Handshake: the daemon needs the data dir + protocol version.
                    if let Err(e) = send_hello(&handle) {
                        log_to_ui(&app, "error", &format!("daemon handshake failed: {e}"));
                    }
                    if let Some(stderr) = stderr {
                        spawn_stderr_pump(stderr);
                    }
                    let reader_handle = handle.clone();
                    thread::spawn(move || pump_stdout(app, reader_handle, stdout));
                    handle
                }
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    placeholder(&app, &data_dir)
                }
            }
        }
        Err(e) => {
            log_to_ui(&app, "error", &format!("failed to spawn daemon: {e}"));
            placeholder(&app, &data_dir)
        }
    };
    handle
}

/// A non-running handle used when the first spawn fails; the writer is a
/// broken pipe so commands fail visibly instead of vanishing.
fn placeholder(app: &AppHandle, data_dir: &std::path::PathBuf) -> Arc<DaemonHandle> {
    let _ = app;
    let mut child = Command::new(std::env::current_exe().unwrap_or_else(|_| "true".into()))
        .arg("--daemon-placeholder")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("placeholder daemon");
    let stdin = child.stdin.take().expect("placeholder stdin");
    Arc::new(DaemonHandle {
        child: Mutex::new(child),
        writer: Mutex::new(stdin),
        msg_counter: AtomicU64::new(0),
        data_dir: data_dir.clone(),
        shutdown: AtomicBool::new(false),
    })
}

/// Read frames from the daemon forever; restart the process on unexpected exit.
fn pump_stdout(app: AppHandle, handle: Arc<DaemonHandle>, stdout: std::process::ChildStdout) {
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {
                if handle.shutdown.load(Ordering::SeqCst) {
                    return;
                }
                relay_line(&app, &handle, line.trim_end());
            }
            Err(e) => {
                log_to_ui(&app, "error", &format!("daemon stdout read error: {e}"));
                break;
            }
        }
    }

    if handle.shutdown.load(Ordering::SeqCst) {
        return; // deliberate shutdown: do not restart
    }

    // Unexpected exit: capped-backoff restart with a fresh child.
    let mut backoff_ms = 500u64;
    let mut attempt = 0u32;
    loop {
        attempt += 1;
        log_to_ui(&app, "warn", &format!("daemon exited; restarting (attempt {attempt})"));
        thread::sleep(Duration::from_millis(backoff_ms));
        backoff_ms = (backoff_ms * 2).min(10_000);
        if handle.shutdown.load(Ordering::SeqCst) {
            return;
        }
        match respawn(&handle) {
            Ok(Some(stdout)) => {
                // Re-handshake and continue pumping.
                let _ = send_hello(&handle);
                pump_stdout_inner(app, handle, stdout);
                return;
            }
            Ok(None) => return, // shell is shutting down
            Err(e) => {
                log_to_ui(&app, "error", &format!("daemon restart failed: {e}"));
                if attempt >= 5 {
                    log_to_ui(&app, "error", "giving up on daemon restarts; island UI is offline");
                    return;
                }
            }
        }
    }
}

fn pump_stdout_inner(app: AppHandle, handle: Arc<DaemonHandle>, stdout: std::process::ChildStdout) {
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {
                if handle.shutdown.load(Ordering::SeqCst) {
                    return;
                }
                relay_line(&app, &handle, line.trim_end());
            }
            Err(_) => break,
        }
    }
}

/// Replace the dead child with a fresh one, reusing the handle's writer.
fn respawn(handle: &Arc<DaemonHandle>) -> std::io::Result<Option<std::process::ChildStdout>> {
    let mut child = spawn_child(&handle.data_dir)?;
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::BrokenPipe, "no stdin"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::BrokenPipe, "no stdout"))?;
    if let Some(stderr) = child.stderr.take() {
        spawn_stderr_pump(stderr);
    }
    *handle.writer.lock() = stdin;
    *handle.child.lock() = child;
    Ok(Some(stdout))
}

/// Read frames from the daemon and forward UI-relevant ones to every window.
fn relay_line(app: &AppHandle, handle: &Arc<DaemonHandle>, line: &str) {
    if line.is_empty() {
        return;
    }
    let envelope: Envelope = match serde_json::from_str(line) {
        Ok(e) => e,
        Err(e) => {
            log_to_ui(app, "warn", &format!("daemon sent a non-JSON line: {e}"));
            return;
        }
    };
    if !envelope.protocol_compatible() {
        log_to_ui(
            app,
            "error",
            &format!(
                "daemon protocol mismatch: v{} (shell v{PROTOCOL_VERSION})",
                envelope.v
            ),
        );
        return;
    }

    match envelope.kind.as_str() {
        crate::protocol::daemon_kinds::READY => {
            log_to_ui(app, "info", &format!("daemon ready: {}", envelope.payload));
        }
        crate::protocol::daemon_kinds::LOG => {
            let level = crate::protocol::payload_str(&envelope.payload, "level");
            let message = crate::protocol::payload_str(&envelope.payload, "message");
            log_to_ui(app, &level, &message);
        }
        crate::protocol::daemon_kinds::ERROR => {
            let message = crate::protocol::payload_str(&envelope.payload, "message");
            log_to_ui(app, "error", &message);
        }
        // The daemon asks the shell (keychain owner) for provider keys.
        // The value is sent back over stdio only; it is never logged and
        // never forwarded to the UI. The account is echoed so the daemon
        // can correlate replies.
        "secret.resolve" => {
            let account = crate::protocol::payload_str(&envelope.payload, "account");
            let value = match crate::credentials::get_secret(&account) {
                Ok(Some(secret)) => serde_json::json!({ "account": account, "found": true, "secret": secret }),
                Ok(None) => serde_json::json!({ "account": account, "found": false }),
                Err(e) => serde_json::json!({ "account": account, "found": false, "error": e }),
            };
            let _ = send(handle, "secret.value", value);
        }
        // Native toast notifications (quiet, no focus steal).
        "toast" => {
            let level = crate::protocol::payload_str(&envelope.payload, "level");
            let title = crate::protocol::payload_str(&envelope.payload, "title");
            let body = crate::protocol::payload_str(&envelope.payload, "body");
            show_notification(app, &level, &title, &body);
        }
        _ => {
            // Forward all task/island/approval/history/settings events to
            // the UI (channel-prefixed envelope consumed by TauriTransport).
            let _ = app.emit(
                "shell://event",
                ShellEventPayload {
                    channel: envelope.kind.clone(),
                    data: envelope.payload,
                },
            );
        }
    }
}

fn show_notification(app: &AppHandle, level: &str, title: &str, body: &str) {
    use tauri_plugin_notification::NotificationExt;
    let result = app
        .notification()
        .builder()
        .title(title)
        .body(body)
        .show();
    if let Err(e) = result {
        log_to_ui(app, "warn", &format!("notification ({level}) failed: {e}"));
    }
}

/// stderr pump: daemon panics/crash text goes to the shell log only.
fn spawn_stderr_pump(stderr: std::process::ChildStderr) {
    thread::spawn(move || {
        let reader = BufReader::new(stderr);
        for line in reader.lines().map_while(Result::ok) {
            eprintln!("[daemon] {line}");
        }
    });
}

/// Send the handshake envelope.
fn send_hello(handle: &Arc<DaemonHandle>) -> std::io::Result<()> {
    let payload = serde_json::json!({
        "shellVersion": shell_version(),
        "platform": std::env::consts::OS,
        "protocol": PROTOCOL_VERSION,
        "dataDir": handle.data_dir,
        "devMode": cfg!(debug_assertions),
    });
    send(handle, "hello", payload)
}

/// Send a typed frame to the daemon (thread-safe).
pub fn send(handle: &Arc<DaemonHandle>, kind: &str, payload: serde_json::Value) -> std::io::Result<()> {
    let id = handle.msg_counter.fetch_add(1, Ordering::SeqCst);
    let envelope = Envelope::new(kind, format!("shell-{id}"), payload);
    let mut line = serde_json::to_string(&envelope)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    line.push('\n');
    let mut writer = handle.writer.lock();
    writer.write_all(line.as_bytes())?;
    writer.flush()
}

/// Ask the daemon to stop cleanly, then stop restarting.
pub fn shutdown(handle: &Arc<DaemonHandle>) {
    handle.shutdown.store(true, Ordering::SeqCst);
    let _ = send(handle, "shutdown", serde_json::json!({}));
    thread::sleep(Duration::from_millis(400));
    if let Some(mut child) = handle.child.try_lock() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// Per-user data directory for the daemon database (never Program Files).
pub fn daemon_data_dir(app: &AppHandle) -> std::path::PathBuf {
    let dir = app
        .path()
        .app_local_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("agent-island"));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn log_to_ui(app: &AppHandle, level: &str, message: &str) {
    // Shell-side diagnostics go to stderr only; secrets never appear here.
    eprintln!("[daemon:{level}] {message}");
    if level == "error" || level == "warn" {
        let _ = app.emit(
            "shell://event",
            ShellEventPayload {
                channel: "log".into(),
                data: serde_json::json!({ "level": level, "message": message }),
            },
        );
    }
}
