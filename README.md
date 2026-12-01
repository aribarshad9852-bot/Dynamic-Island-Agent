# Agent Island

A calm, always-on Windows desktop AI agent that lives in a top-center
Dynamic Island-style overlay. It accepts push-to-talk or direct text input,
runs safe background agent workflows locally, and reports concise results
without ever stealing your focus.

> The interface is the product: a small pill that stays out of your way,
> says one glanceable sentence, and only grows when it has something you
> actually need to see — especially approvals.

## Quick demo — one command (Docker)

```bash
docker compose up --build
# → open http://localhost:8080
```

Serves the real island UI, the full 11-state gallery, and the settings page
(interactive — the deterministic in-page mock daemon runs tasks end-to-end,
no API key and no Windows needed). The desktop shell for Windows is built
from the same source: see [docs/INSTALL.md](docs/INSTALL.md).

## What is in this repository

| Path | What it is |
| --- | --- |
| `packages/contracts` | Typed, versioned domain models + Zod schemas + the JSON-lines IPC protocol shared by everything |
| `packages/core` | Pure TypeScript: island state machine, workflow graph validation, policy engine, DAG scheduler (unit-tested, no I/O) |
| `apps/island` | React 19 + TypeScript UI (island overlay, settings window, dev state gallery) and the Tauri 2 Rust shell (`src-tauri/`) |
| `apps/daemon` | Packaged Node.js agent daemon: task engine, SQLite (WAL) persistence, provider gateway, safe tools |
| `docs/` | RUN, ARCHITECTURE, and the Claude Code Mode verification note |

## Core principles

1. **The island never interrupts.** Non-activating window (`WS_EX_NOACTIVATE`),
   always-on-top, top-center of the monitor work area. Focus is borrowed
   only for explicit text entry and returned on Escape.
2. **Models plan; the local engine decides.** Providers return *declarative
   workflow graphs* — never executable code. Every graph is validated
   against the installed tool manifest and the user's permission policy
   before a single step runs.
3. **High-risk actions cannot bypass approval.** Writes, sends, deletions,
   purchases, credential escalation, and visible UI automation are
   approval-gated, re-checked immediately before execution, and UI
   automation always needs a fresh per-task approval.
4. **Keys live in Windows Credential Manager.** The daemon never stores
   them; it resolves keys per call through the shell, and secrets are
   never logged.
5. **Everything is auditable.** Tasks, node runs, approvals, decisions, and
   redacted audit events live in a local SQLite database (WAL mode).

## Quick start (development)

Requires Node.js ≥ 22.5 and pnpm (corepack provides it). On Windows, also
Rust (MSVC) and WebView2 for the desktop shell.

**For installing and running the app — including how to get the Windows
`.msi` / setup `.exe` — see [docs/INSTALL.md](docs/INSTALL.md).**

```bash
pnpm install
pnpm build            # contracts → core → daemon → island UI
pnpm test             # 97 unit/integration/UI tests
pnpm dev:ui           # island UI + state gallery in a browser (no Windows needed)
                      #   http://localhost:1420/#gallery
```

See [docs/RUN.md](docs/RUN.md) for the full Windows build and packaging
instructions, and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the
system design.

## Test status (this workspace)

- `pnpm test` — **97 tests green** across 7 files: state machine transitions,
  workflow validation, policy enforcement, approvals, cancellation,
  timeouts, retries, concurrent DAG scheduling, event persistence, restart
  recovery, UI state rendering, reduced motion, keyboard flow, and a full
  end-to-end daemon test over stdio.
- `cargo check --target x86_64-pc-windows-msvc` — the Rust shell typechecks
  clean (see docs/RUN.md for the sandbox verification method).
- 56 Playwright layout assertions — exact 236×42 / 640×344 DIP geometry,
  radii, Segoe UI Variable typography, no overflow in any of 15 gallery
  states, waveform only while listening, focus order, Escape, reduced
  motion (run via `scripts/visual-metrics.mjs` while `pnpm dev:ui` runs).

Runtime behavior of the Windows shell (tray, hotkey, non-activation) and the
packaged app require a real Windows machine — see the honest limitations in
docs/RUN.md.

## Credits

Built by **【Arib Arshad】** in 4–5 days and nights of continuous iteration —
one person working hands-on with an AI coding agent, running loop after
loop, debugging failures until every state, animation, and test came out
right. The AI agent wrote a lot of the code; the direction, the debugging,
the judgment, and the persistence were human. Full story:
[CREDITS.md](CREDITS.md).
