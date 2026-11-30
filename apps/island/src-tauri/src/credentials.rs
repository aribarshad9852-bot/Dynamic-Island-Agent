//! Windows Credential Manager bridge. API keys and OAuth refresh tokens
//! never touch disk, logs, or the daemon database — the shell resolves them
//! per provider call and the daemon holds them only transiently.
//!
//! On non-Windows development machines the keyring crate uses the OS
//! keychain (secret service / macOS keychain); without any keychain the
//! error is surfaced honestly instead of falling back to a plain file.

use keyring::Entry;

pub const SERVICE: &str = "agent-island";

pub fn set_secret(account: &str, secret: &str) -> Result<(), String> {
    Entry::new(SERVICE, account)
        .and_then(|e| e.set_password(secret))
        .map_err(|e| e.to_string())
}

/// Fetch a secret for the shell itself (never logged, never forwarded).
pub fn get_secret(account: &str) -> Result<Option<String>, String> {
    match Entry::new(SERVICE, account).map_err(|e| e.to_string())?.get_password() {
        Ok(s) => Ok(Some(s)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(keyring::Error::Ambiguous(_)) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

pub fn delete_secret(account: &str) -> Result<bool, String> {
    match Entry::new(SERVICE, account).map_err(|e| e.to_string())?.delete_credential() {
        Ok(()) => Ok(true),
        Err(keyring::Error::NoEntry) => Ok(false),
        Err(e) => Err(e.to_string()),
    }
}
