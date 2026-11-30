# Claude programmatic tool calling — verification note (2026-11-28)

Recorded per the spec's rule: verify the current official documentation
before implementing any live Claude Code Execution / programmatic-tool-calling
integration, and record privacy/retention behavior in the app's settings copy.

## Sources opened

1. Anthropic announcement "Introducing advanced tool use on the Claude
   Developer Platform" — https://www.anthropic.com/research/advanced-tool-use
   (fetched and read in full)
2. Official docs pages (platform.claude.com / docs.claude.com) currently
   redirect to a region block from this environment — findings below are from
   source 1 and search snippets of the docs pages; re-verify the docs pages
   from an allowed region before enabling the live adapter.

## Verified facts

- Mechanism: Claude writes Python orchestration code that runs in Anthropic's
  server-side **code execution sandbox** (`code_execution_20250825`). When the
  script calls one of your tools, the API surfaces a normal `tool_use` request
  to your infrastructure; only the result value returns to the sandbox, and
  the model's context receives only the script's final output.
- Opt-in is **per tool** via `allowed_callers: ["code_execution_20250825"]`,
  with the `code_execution` tool declared alongside and beta header
  `advanced-tool-use-2025-11-20`.
- Anthropic's own guidance for eligible tools: **independent operations that
  can run in parallel** and **operations safe to retry (idempotent)** — this
  maps exactly onto Agent Island's `programmaticEligible` invariant
  (read-only AND idempotent, enforced at tool registration and by tests).
- Claimed benefit: ~37% average token reduction on complex research tasks;
  final context receives only script output.

## Privacy / retention

- The announcement **does not state any sandbox data-retention or privacy
  policy**. Tool inputs and results transit Anthropic's API and sandbox.
- Therefore the app's Settings → Privacy copy states exactly that, and the
  live adapter stays unimplemented in V1 until the platform terms (and any
  sandbox retention policy) are verified from the official docs.

## Decision for Agent Island V1

- The generic local workflow engine remains the default for every provider.
- Claude Code Mode ships as an opt-in setting with the verified summary
  above; no live `allowed_callers` code is shipped in V1.
