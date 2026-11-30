# Agent Island — Architecture

## System diagram

```
┌──────────────────────────────── Windows desktop ────────────────────────────────┐
│                                                                                 │
│  ┌─────────────── WebView2 (GPU-composited) ───────────────┐                    │
│  │  React 19 + TypeScript                                  │                    │
│  │   Island window  Settings window  State gallery (dev)    │                    │
│  │   island state machine (packages/core, pure)             │                    │
│  └──────────────▲───────────────────────────▲──────────────┘                    │
│                 │ typed invoke ui_command    │ events  shell://event            │
│  ┌──────────────┴───────────────────────────┴──────────────┐                    │
│  │  Rust shell (Tauri 2) — the broker                       │                    │
│  │   • island window: frameless, transparent, topmost,      │                    │
│  │     WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW, work-area       │                    │
│  │     centered, 236×42 ↔ 640×344 DIP morph                  │                    │
│  │   • tray (open/settings/pause all/history/quit)          │                    │
│  │   • global push-to-talk hotkey (Ctrl+Shift+Space)        │                    │
│  │   • Windows Credential Manager (keyring)                 │                    │
│  │   • notifications                                        │                    │
│  │   • autostart (HKCU Run key)                             │                    │
│  └──────────────▲───────────────────────────▲──────────────┘                    │
│                 │ stdout: JSON-lines frames │ stdin: JSON-lines frames          │
│  ┌──────────────┴───────────────────────────┴──────────────┐                    │
│  │  Node.js agent daemon (packaged, TypeScript)             │                    │
│  │   • task engine: queue → plan → validate → policy →      │                    │
│  │     schedule → execute → summarize                       │                    │
│  │   • provider gateway: mock / anthropic / openai /        │                    │
│  │     gemini / openai-compatible                           │                    │
│  │   • safe tools (manifest-declared)                        │                    │
│  │   • SQLite (WAL): tasks, node runs, approvals, audit,    │                    │
│  │     grants, settings, results                            │                    │
│  └──────────────────────────────────────────────────────────┘                    │
└─────────────────────────────────────────────────────────────────────────────────┘
```

## The protocol (versioned, validated at every boundary)

One JSON envelope per line over stdio (and the same shapes over the
`ui_command` invoke):

```jsonc
{ "v": 1, "kind": "task.create", "msgId": "shell-42", "payload": { … } }
```

- Defined once in `packages/contracts/src/ipc.ts` (Zod) and mirrored in Rust
  (`src-tauri/src/protocol.rs`, serde) and TypeScript.
- `hello` handshake refuses on major-version mismatch; unknown kinds within
  the same major version are ignored (forward compatibility).
- The daemon validates every inbound frame; the Rust broker validates
  `v` on every frame; the UI only ever receives typed `ShellEvent`s.

## Island state machine (packages/core)

States: `dormant, hovered, listening, transcribing, planning, running,
awaitingApproval, completing, complete, failed, cancelled`.

- Pure reducer: `reduce(snapshot, event) → { state, context, effects }`.
  Fully unit-tested; the UI interprets effects (expand/collapse, timers,
  announcements, task submission) and never mutates state directly.
- Presentation is derived, not stored ad hoc: approvals and fresh results
  stay expanded; running tasks collapse to the compact pill; hover intent
  is debounced 100 ms; collapse waits 550 ms.
- Privacy rules: sensitive tasks show a generic compact sentence; the
  expanded panel shows only the safe title; results carry a `privacy` flag.

## Workflow execution pipeline

1. **Plan** — a provider adapter turns the objective into a declarative
   `WorkflowGraph` (tool nodes + local reduce nodes). Providers never emit
   executable host code; the local engine is the default path for every
   provider.
2. **Validate** (`packages/core/validateWorkflow`) — registered tools only,
   inputs checked against manifests, acyclic dependencies, ≤32 nodes,
   duplicate/unknown references rejected. The daemon deep-validates every
   tool input with the tool's Zod schema.
3. **Policy** (`packages/core/policy.ts`) — decisions from the tool
   manifest + user grants only:
   - `read` within granted scope → allow; outside scope → approval
   - `draft` → allow (local-only)
   - `write` / `send` / `destructive` → approval (or pre-approved
     "always allow" capability grant)
   - `uiAutomation` → always a fresh per-task approval
4. **Schedule** (`WorkflowScheduler`) — independent read nodes run
   concurrently; exclusive/scoped-write nodes serialize; approvals freeze
   the task (and cancellation unfreezes it via an abort race);
   timeouts/retries per tool policy; outputs schema-checked; every step
   audited with redaction + payload hashes; dependencies of failed nodes
   are skipped.
5. **Summarize** — a local reducer produces the glanceable sentence and the
   result card; provider models never see tool results unless they need
   them.

## Security model

| Rule | Enforcement point |
| --- | --- |
| No arbitrary model-generated code on the host | Graph-only planning; `WorkflowGraph` validated against the tool registry |
| High-risk capabilities require approval | Policy engine + scheduler re-check immediately before execution (TOCTOU-safe; forged "allow" decisions cannot bypass) |
| UI automation never pre-approved | `decideNode` hard-codes fresh approval for `uiAutomation` |
| Keys never on disk / in logs | Windows Credential Manager via the Rust `keyring` adapter; daemon resolves per call through the shell; `redactSecrets` scrubs token-shaped strings at boundaries |
| Untrusted tool/web/clipboard content | All tool outputs are typed, size-capped, and secret-redacted before they enter results, audit, or the island |
| No unreviewed runtime plugins | None in V1 |
| Non-interruption | `WS_EX_NOACTIVATE` window; focus borrowed only via explicit `focus.borrow` for text entry, returned via `focus.release`/Escape to the previously focused window |

## Claude Code Mode (opt-in acceleration — NOT enabled by default)

Design (see `docs/research/anthropic-programmatic-tool-calling.md` for the
source-verified details):

- Default for every provider: the generic **local workflow engine**.
- Claude programmatic tool calling is an *acceleration adapter*: when the
  user enables it in Settings → Provider, only tools marked
  `programmaticEligible` are exposed to the code-execution path, and the
  manifest invariant enforces `capability === "read" && idempotency ===
  "idempotent"` (throws at registration otherwise; covered by tests).
- Writes, sends, deletions, credentials, and UI automation can never be
  programmaticEligible.
- The live adapter is intentionally not implemented in V1; the setting
  carries the verified privacy/retention summary above the fold.

## Data flow example: "draft a note about the quarterly plan"

```
island → task.create → daemon
  mock provider plans: research(read) → note(write) → reduce
  validation OK, policy: research=allow, note=requireApproval
  scheduler: research runs (60ms) … note triggers approval card
  island expands, user clicks "Allow once"
  note writes <data>/drafts/quarterly-plan-*.md, audit node.completed
  reduce summarizes → result card → island shows "Done" + card
```

## Testing strategy

| Layer | Tests |
| --- | --- |
| State machine | transitions, guards, timers, approval-stickiness, Escape, sensitive redaction (23 tests) |
| Workflow validation | cycles, duplicates, unknown tools/inputs, limits, recovery plan (9 tests) |
| Policy | capability rules, grant scoping, dev-grant handling, unregistered denial (12 tests) |
| Scheduler | ordering, parallel reads (overlap measured), exclusive serialization, approvals incl. forged-decision bypass attempt and reject/cancel-at-approval, timeouts, retries, output schema failures, crash recovery, audit redaction (22 tests) |
| Daemon engine | full lifecycle, approval flow with real file writes, sensitive privacy, cancel, retry, restart recovery, tool contracts (13 tests) |
| Daemon process | spawned end-to-end stdio protocol: handshake, task run, approval gate, history, diagnostics, clean shutdown + restart persistence (5 tests) |
| Island UI | rendering of every state, approval card contents and decisions, queue badge, Escape, hover expand/collapse, reduced motion, keyboard tab order, mock end-to-end flow (17 tests + 56 Playwright layout assertions) |

## File map (main entry points)

- `packages/core/src/island/machine.ts` — island state machine
- `packages/core/src/workflow/{validate,policy,scheduler}.ts` — engine trio
- `apps/daemon/src/main.ts` — daemon entry / protocol server
- `apps/daemon/src/engine.ts` — task orchestration
- `apps/daemon/src/tools/index.ts` — sample safe tools
- `apps/daemon/src/providers/{mock,gateway}.ts` — providers
- `apps/island/src/island/*` — island UI (compact/expanded/approval/waveform)
- `apps/island/src/gallery/StateGallery.tsx` — dev state gallery
- `apps/island/src/settings/SettingsApp.tsx` — settings window
- `apps/island/src-tauri/src/{lib,daemon,island,win,credentials,protocol}.rs` — shell
