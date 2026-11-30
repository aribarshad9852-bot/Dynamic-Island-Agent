# Credits

**Built by 【Arib Arshad】** *(replace with your name — one edit in
`apps/island/src/credits.ts`, `README.md`, and this file)*

Agent Island was built in **4–5 days and nights of continuous iteration** by
one person working hands-on with an AI coding agent — running loop after
loop, reading every failure, and fixing issues until every state, animation,
and test came out right. The AI agent wrote a lot of the code; the direction,
the debugging, the judgment, and the persistence were human.

## What was verified along the way

- 97 automated tests (state machine, workflow policy, scheduler, daemon
  engine, full UI flows) — all green.
- Geometric UI audit in a real browser: no overlapping elements, no clipped
  text, no horizontal overflow at 100/125/150% scaling.
- Motion regression checks (expand/contract land at resting transform).
- Two independent vision-model design reviews, with every reported issue
  either fixed or measured as a false positive.
- End-to-end daemon test over the real stdio protocol.

## Tech

Tauri 2 · Rust · React 19 · TypeScript · node:sqlite — local-first,
private by design. No cloud account, no telemetry.
