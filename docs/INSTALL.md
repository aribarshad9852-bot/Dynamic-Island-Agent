# Installing and running Agent Island

Ways to run it, from fastest to most hands-on. The app targets
**Windows 10/11** for the desktop shell; the Docker demo and browser preview
work anywhere.

---

## Option D — one-command Docker demo (any OS, no build tools)

```bash
docker compose up --build
# → open http://localhost:8080
```

Serves the real island UI with the full state gallery as the landing page,
the settings window, and the live island (`#island`) — all interactive via
the deterministic in-page mock daemon (no API key, no Windows). This is the
fastest way to evaluate the product; the Windows desktop shell is built
from the same sources (Options 0–B below).

---

## Option 0 — the shipped preview build (fastest way to see it run)

A `agent-island-windows-preview.zip` is delivered alongside this source:
a real Windows executable cross-compiled from these sources, plus the
bundled daemon and a launcher. **Unzip, install Node.js LTS if you don't
have it, and double-click `start-agent-island.bat`.** Read
`README-WINDOWS-PREVIEW.txt` inside first — this build was not executed on
a Windows machine before packaging (this build environment cannot run
Windows binaries), so treat it as a preview; the polished path is Option A.

---

## Option A — get the installers from GitHub Actions (recommended)

You do not need to install anything to *build*; a free GitHub runner with
Windows does it for you and hands you the `.msi` / setup `.exe`.

1. Create a GitHub repository and push this project to it (or upload the
   source ZIP's contents).
2. On GitHub, open **Actions → Build Windows installers → Run workflow**.
3. Wait ~10–15 minutes, then download the **`agent-island-windows`**
   artifact from the run page. It contains:
   - `Agent Island_0.1.0_x64_en-US.msi` — the Windows installer
   - `Agent Island_0.1.0_x64-setup.exe` — the NSIS setup executable
   - the raw `agent-island.exe` shell binary, for testing without installing

The workflow (`.github/workflows/release.yml`) also runs the full test suite
before packaging, so a green run means 97/97 tests passed on Windows.

**First run notes**

- The installers are **unsigned**, so SmartScreen shows "Windows protected
  your PC" → *More info → Run anyway*. (Add a code-signing certificate in
  `tauri.conf.json → bundle.windows` to remove this.)
- WebView2 is preinstalled on current Windows 10/11; the MSI embeds a
  bootstrapper that installs it if missing.
- After install: Agent Island starts in the system tray and the compact
  island pill appears top-center. Hotkey: **Ctrl+Shift+Space**
  (push-to-talk scaffolding — it opens the island; type your task and press
  Enter). Right-click the tray icon for Open / Settings / Pause all /
  History / Quit.
- Data lives in `%LOCALAPPDATA%\app.agentisland.desktop\` (SQLite database,
  drafts). Uninstall removes the app but keeps that folder.

**Important (honest limitation):** the packaged installers contain the shell
and UI, but the Node agent daemon must be shipped alongside as a *sidecar*
binary. Without it, the island runs and every native feature works, but
task execution fails with an honest error. See "Packaging the daemon
sidecar" below — or use Option B, where the daemon runs from your local
Node.js automatically.

---

## Option B — build and run on your own Windows machine (full functionality)

Prerequisites (one-time):

| Tool | Get it | Notes |
| --- | --- | --- |
| Node.js ≥ 22.5 | https://nodejs.org (LTS) | daemon uses built-in `node:sqlite` |
| pnpm | `corepack enable` after installing Node | or `npm i -g pnpm` |
| Rust (MSVC) | https://rustup.rs | default `stable-x86_64-pc-windows-msvc` |
| Visual Studio Build Tools | https://visualstudio.microsoft.com/visual-cpp-build-tools/ | "Desktop development with C++" workload |
| WebView2 | preinstalled on Win 10/11 | Edge runtime |

Then, in the project folder:

```powershell
pnpm install        # workspace dependencies
pnpm build          # contracts → core → daemon → island UI
pnpm test           # optional: run the 97-test suite

# Daily development (hot reload, daemon runs from your local Node):
pnpm --filter @agent-island/island tauri dev

# Production build on your machine (creates MSI + NSIS in
# apps/island/src-tauri/target/release/bundle/):
pnpm --filter @agent-island/island tauri build
```

In `tauri dev`, everything works end-to-end: tasks, approvals, history,
settings — the shell finds `apps/daemon/dist/main.js` automatically and runs
it with your Node.js. The default provider is the **local mock** (no API
key needed): try typing *"research my project files and summarize"* in the
island, or *"draft a note about the quarterly plan"* to see the approval
card, or *"send a message"* for the full approval-gated demo flow.

To use a real provider: tray → Settings → Provider → pick Anthropic/OpenAI/
Gemini, paste the key (stored in **Windows Credential Manager**, never on
disk), and pick a model.

---

## Option C — preview the UI in a browser (no Windows, no build tools)

```bash
pnpm install
pnpm dev:ui
# open http://localhost:1420            → the live island (mock daemon)
# open http://localhost:1420/#gallery   → every state, 100/125/150% scaling
# open http://localhost:1420/#settings  → the settings window
```

This runs the real React UI and state machine against a deterministic
in-page daemon — same code paths as the shipped app, minus the native shell.

---

## Packaging the daemon sidecar (for a fully self-contained installer)

The release build looks for a daemon binary named
`agent-island-daemon.exe` next to the app executable. To ship one:

1. Compile the daemon into a standalone executable, e.g. with Node's
   Single Executable Application feature, or bundle with esbuild/rolldown
   into one `.cjs` and wrap it. (Bun's `bun build --compile
   --target=bun-windows-x64` also works if you switch `node:sqlite` usage to
   a bundled SQLite driver — Bun does not implement `node:sqlite`.)
2. Name it `agent-island-daemon-x86_64-pc-windows-msvc.exe`.
3. Add to `apps/island/src-tauri/tauri.conf.json`:
   ```json
   "bundle": { "externalBin": ["binaries/agent-island-daemon"] }
   ```
   (place the binary in `src-tauri/binaries/` with the target triple suffix)
4. `pnpm tauri build` — the shell then prefers the sidecar automatically.

---

## Verification status of what you're running

- **UI + state machine + workflow/policy/scheduler engine + daemon**: verified
  by 97 automated tests including a spawned-process end-to-end test.
- **Rust shell**: typechecks clean for the Windows target; window management,
  tray, hotkey, and non-activation behavior are implemented per the Tauri 2
  and Win32 APIs but need a quick manual pass on a real Windows machine
  (this Linux sandbox cannot run Windows binaries).
- **Voice input**: scaffolding only in V1 — push-to-talk opens the island;
  typing is the intended V1 input path. `demo.send` records a local `.eml`
  draft (no live email integration).
