//! Versioned JSON-lines protocol between the shell and the Node agent daemon
//! (mirror of `packages/contracts/src/ipc.ts`).
//!
//! Frames are `{ v, kind, msgId, inReplyTo?, payload }`. The shell validates
//! `v` against [`PROTOCOL_VERSION`] and forwards unknown kinds as debug logs
//! (forward compatibility within the same major version).

use serde::{Deserialize, Serialize};

pub const PROTOCOL_VERSION: i64 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Envelope {
    pub v: i64,
    pub kind: String,
    #[serde(rename = "msgId")]
    pub msg_id: String,
    #[serde(rename = "inReplyTo", skip_serializing_if = "Option::is_none")]
    pub in_reply_to: Option<String>,
    #[serde(default)]
    pub payload: serde_json::Value,
}

impl Envelope {
    pub fn new(kind: &str, msg_id: String, payload: serde_json::Value) -> Self {
        Self {
            v: PROTOCOL_VERSION,
            kind: kind.to_string(),
            msg_id,
            in_reply_to: None,
            payload,
        }
    }

    /// Wire-compatible major version check (handshake + every frame).
    pub fn protocol_compatible(&self) -> bool {
        self.v == PROTOCOL_VERSION
    }
}

/// Kinds the UI can send through `ui_command` (mirror of `UiCommand` in
/// transport.ts). Shell-native kinds are handled here; the rest is forwarded
/// to the daemon verbatim.
pub mod ui_kinds {
    pub const PRESENTATION: &str = "presentation";
    pub const WINDOW_HIDE: &str = "window.hide";
    pub const SETTINGS_OPEN: &str = "settings.ui.open";
    pub const GALLERY_OPEN: &str = "gallery.ui.open";
    pub const HISTORY_OPEN: &str = "history.ui.open";
    pub const FOCUS_BORROW: &str = "focus.borrow";
    pub const FOCUS_RELEASE: &str = "focus.release";
    pub const SECRET_SET: &str = "secret.set";
    pub const SECRET_DELETE: &str = "secret.delete";
}

/// Kinds the daemon sends that the shell handles natively (credentials),
/// everything else is forwarded to the UI windows.
pub mod daemon_kinds {
    pub const READY: &str = "ready";
    pub const LOG: &str = "log";
    pub const ERROR: &str = "error";
}

/// Extract a string field from a JSON payload (`""` when absent).
pub fn payload_str(payload: &serde_json::Value, field: &str) -> String {
    payload
        .get(field)
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string()
}
