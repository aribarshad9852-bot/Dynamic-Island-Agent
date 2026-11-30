# Running and building Agent Island

## Development prerequisites

- Node.js ≥ 22.5 (the daemon uses the built-in `node:sqlite`; no native modules)
- pnpm ≥ 10 (enable via `corepack enable`)
- UI-only development works on any OS: `pnpm dev:ui` + a browser
- Full shell development needs **Windows 10/11** with Rust (MSVC toolchain),
  and WebView2 (preinstalled on current Windows)

## Day-to-day commands

```bash
pnpm install                # workspace setup
pnpm build                  # build contracts → core → daemon → island
pnpm test                   # full test suite (97 tests)
pnpm dev:ui                 # Vite dev server on http://localhost:1420
pnpm dev:daemon             # run the daemon standalone (speaks stdio)
```

### The state gallery (development control panel)

Open `http://localhost:1420/#gallery` while `pnpm dev:ui` runs. Every island
state renders through the real provider, state machine, and components with
a deterministic scripted transport — no API key, no daemon, no Windows.
Toggle 100% / 125% / 150% scaling and reduced motion to check layout and
accessibility.

In the packaged debug build, the tray also has a "State gallery (dev)"
entry that opens the same page in a window.

### Driving the daemon manually

```bash
pnpm build:daemon
printf '%s\n' \
 '{"v":1,"kind":"hello","msgId":"m1","payload":{"shellVersion":"t","platform":"linux","protocol":1,"dataDir":"/tmp/ai","devMode":true}}' \
 '{"v":1,"kind":"task.create","msgId":"m2","payload":{"objective":"research my files and summarize","origin":"text","sensitive":false}}' \
 | node apps/daemon/dist/main.js
```

The daemon replies with one JSON envelope per line (`ready`,
`event.island`, `task.updated`, `result.card`, …). The full message table
is in `packages/contracts/src/ipc.ts`.

## Windows desktop shell

```powershell
# one-time: Rust MSVC + WebView2 (standard Tauri prerequisites)
pnpm install
pnpm build:daemon           # produces apps/daemon/dist
pnpm --filter @agent-island/island tauri dev    # dev shell (spawns daemon via node)
pnpm --filter @agent-island/island tauri build # release MSI/NSIS bundle
```

The shell looks for the daemon in this order:

1. `$AGENT_ISLAND_DAEMON_CMD` — explicit override (`node <path>/main.js`)
2. `agent-island-daemon(.exe)` next to the app binary — the packaged sidecar
3. (debug builds) `apps/daemon/dist/main.js` discovered upward from `target/`

For a packaged release, bundle the daemon as a Tauri sidecar: compile it
into a single executable (for example with Node's Single Executable
Applications or a bundler) named `agent-island-daemon-x86_64-pc-windows-msvc.exe`
and declare it under `bundle.externalBin` in `tauri.conf.json`, then
`pnpm tauri build`. (Not done in this sandbox — see limitations.)

## How this workspace verified the Rust shell

This sandbox is Linux without GTK/WebView system libraries, so the shell was
verified with:

```bash
rustup target add x86_64-pc-windows-msvc
cargo check --target x86_64-pc-windows-msvc   # in apps/island/src-tauri
```

plus a sandbox-only stub `llvm-rc` (writes an empty `.res`) at
`.toolchain/bin/llvm-rc` so tauri-build's resource embedding step can run
on a Linux host. `cargo check` fully typechecks the shell (all modules:
window management, Win32 integration, daemon bridge, credentials, tray,
hotkey) for the Windows target; linking and running require a real Windows
machine. The stub is a verification tool only and ships nowhere.

## Packaging for distribution

```powershell
pnpm --filter @agent-island/island tauri build
# → MSI and NSIS installers in apps/island/src-tauri/target/release/bundle/
```

`tauri.conf.json` is code-signing-ready: add your certificate details under
`bundle.windows.certificateThumbprint` (and `signCommand`) before shipping.
Autostart is registered through the official `tauri-plugin-autostart`
(HKCU Run key on Windows), toggleable from the app when a settings entry is
added for it.

## Honest limitations (verified in this workspace, 2026-11-28)

- The desktop shell was **compile-verified only** (Windows target
  `cargo check` clean, zero warnings). Tray, global hotkey, WS_EX_NOACTIVATE
  behavior, focus borrow/return, and window morphing need manual validation
  on a real Windows machine.
- **Voice input is scaffolding in V1**: the push-to-talk hotkey drives the
  listening state and the island opens text entry as the keyboard fallback;
  on-device transcription is deliberately not shipped (per the spec's
  day-2 fallback rule) rather than shipping something unverifiable.
- `demo.send` is a **simulated send** (records a `.eml` draft locally). No
  email/account integration ships in V1.
- No unreviewed runtime plugin installation (per spec).
- The gallery uses a scripted transport on purpose: it exercises the real
  UI/machine code paths, not the daemon.
