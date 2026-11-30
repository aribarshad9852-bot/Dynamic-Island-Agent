Agent Island — Windows preview build (cross-compiled)
======================================================

WHAT THIS IS
  agent-island.exe          The Tauri 2 native shell (island window, tray,
                            push-to-talk hotkey, daemon broker) cross-compiled
                            for x86_64 Windows from the project sources.
  agent-island-daemon.cjs   The agent daemon bundled into one portable file.
  start-agent-island.bat    Launches everything (recommended).

REQUIREMENTS
  - Windows 10/11 with the WebView2 runtime (preinstalled on current
    Windows; if missing, install "Evergreen WebView2 Runtime" from Microsoft).
  - Node.js LTS on PATH (the daemon is JavaScript; the launcher checks).

HOW TO RUN
  1. Double-click  start-agent-island.bat
  2. The compact island pill appears at the top-center of your screen.
  3. Click it (or press Ctrl+Shift+Space) and type a task, then Enter:
       research my project files and summarize     (read-only demo)
       draft a note about the quarterly plan       (shows the approval card)
  4. Tray icon (bottom-right): Open / Settings / Pause all / History / Quit.

HONEST STATUS OF THIS BUILD
  - Cross-compiled on Linux with the windows-gnu toolchain; it was NOT
    executed on a Windows machine before packaging (this build environment
    cannot run Windows binaries). Treat it as a preview.
  - Debug build of the shell; release installers (MSI/NSIS) from GitHub
    Actions are the polished path.
  - If the island does not appear, check that WebView2 is installed and
    start the exe from a terminal to see error output.
  - The default provider is the local deterministic mock (no API key needed).
    Live providers (Anthropic/OpenAI/Gemini) can be configured in Settings;
    keys are stored in Windows Credential Manager.

DATA LOCATION
  %LOCALAPPDATA%\app.agentisland.desktop\   (SQLite database, drafts, dev files)
