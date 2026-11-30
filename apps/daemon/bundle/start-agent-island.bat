@echo off
rem ============================================================
rem  Agent Island - Windows preview launcher
rem
rem  Requirements on this machine:
rem    - Node.js LTS installed and on PATH  (for the agent daemon)
rem    - WebView2 runtime (preinstalled on Windows 10/11)
rem
rem  This launcher points the shell at the bundled daemon
rem  (agent-island-daemon.cjs) and starts the island.
rem ============================================================
setlocal
set "SCRIPT_DIR=%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found on PATH. Install the LTS from https://nodejs.org and run this again.
  pause
  exit /b 1
)

rem Per-user data directory (SQLite database, drafts, logs)
set "DATA_DIR=%LOCALAPPDATA%\app.agentisland.desktop"
if not exist "%DATA_DIR%" mkdir "%DATA_DIR%"

rem Tell the shell where the daemon runs (quoted path is supported)
set "AGENT_ISLAND_DAEMON_CMD=node "%SCRIPT_DIR%agent-island-daemon.cjs""

start "" "%SCRIPT_DIR%agent-island.exe"
endlocal
