# AGENT ISLAND

## The calm, permission-first AI agent for the Windows desktop

**Hackathon pitch | Aribarshad | Round 3 submission**

> AI that works in the background—without taking over the screen, the keyboard, or the user's trust.

**The ask:** select Agent Island for the next round so we can validate the highest-value Windows workflows with real users and harden the native release.

*Product concept and implementation status are based on the repository plan and current project README, architecture, and run notes. This deck distinguishes verified work from roadmap and commercial assumptions.*

---

# 1 — The problem: work is fragmented; AI is still another destination

Knowledge work is a relay race between documents, browser tabs, email, calendars, and chat. People repeatedly gather context, compare information, prepare drafts, and then switch back to the task they were doing.

AI chat can help, but the user still has to stop, open a separate surface, explain context, copy material in, wait, and carry the answer back. A chat answer is not the same thing as a safe, inspectable workflow.

**The unmet need:** small, useful work should happen in the background, with visible progress and permission at the moment an action matters—not as an always-open dashboard or an autonomous bot with unclear access.

**Real-world example:** before a project meeting, a user needs to review a handful of local project files, compare them with public information, and prepare a concise briefing. Today, this can mean several manual searches, context switching, and copying between apps. Agent Island's target experience is one request, parallel safe reads, one result card, and explicit approval before any consequential action.

*This is a product use case, not a measured productivity claim.*

---

# 2 — Why now: adoption is here; trust and workflow are the gap

Microsoft's 2024 Work Trend Index reported that **75% of surveyed knowledge workers used AI at work**; 46% of AI users said they had started within the prior six months. The research surveyed 31,000 people across 31 countries. This is survey evidence of experimentation—not proof that every user wants a desktop agent.

At the same time, Windows remains a large desktop distribution surface. StatCounter reported Windows at **73.38% of worldwide desktop OS share in December 2024**. This is a share of desktop web traffic, not a count of buyers or a market-size estimate.

The opportunity is to turn episodic AI use into a calm, bounded workflow: the agent stays available, the task stays understandable, and authority stays with the person.

**Timing thesis:** users are learning where AI helps; teams are asking how to make it safe and useful in actual work. A Windows-native, local-first experience can compete on workflow, control, and low interruption—not on model size.

---

# 3 — The solution: an ambient island, not another chatbot

Agent Island is a Windows-first desktop companion in a compact top-center pill. It expands only when the user asks, a task needs attention, or an approval is required.

- **Ask:** direct text now; push-to-talk state flow is present, with transcription not shipped in the current V1.
- **Plan:** a provider proposes a declarative workflow graph—not host code.
- **Check:** local validation and policy enforce registered tools, scopes, grants, and approval rules.
- **Work:** independent safe reads can run concurrently in a local Node.js daemon.
- **Report:** concise, privacy-aware status and a result card; task events and audit history persist locally.

The island's promise is simple: **one glance tells you what is happening, whether you need to decide, and what finished.** It is designed to avoid stealing focus during ordinary hover and interaction; the native Windows behavior still needs real-device validation before being claimed as production-proven.

---

# 4 — The product moment: from request to useful result

**Example request:** “Research my project files and prepare a summary.”

1. The user submits a task in the island. A calm “Planning…” state appears; no fake instant AI result.
2. The provider returns a workflow description. The local engine rejects unknown tools, invalid inputs, cycles, and out-of-scope work.
3. Independent read-only steps run together—such as inspecting explicitly granted files and using the safe research abstraction. Progress stays concise.
4. If a node proposes a write, send, deletion, purchase, or UI automation, execution pauses for an approval card that explains target, impact, and choice.
5. The user receives a short summary, can inspect details and audit history, and can retry or cancel where supported.

**Demo path available in the repository:** deterministic mock provider, interactive state gallery, task lifecycle and approval flow, local persistence, and automated tests. The gallery works without a provider key. Live external integrations and Windows runtime behavior are not implied by the offline demo.

---

# 5 — Built for control: the differentiator is the boundary

**Models propose; local policy disposes.** The product's differentiator is not merely an AI prompt box; it is a visible workflow with bounded authority.

- **Declarative tools only:** models select manifest-declared tools and validated parameters; arbitrary model-generated JavaScript, shell, or Python is not run on the Windows host.
- **Least privilege:** file access is scoped to explicitly granted folders. Tool inputs/outputs are schema-checked, size-limited, and redacted at boundaries.
- **Approval by consequence:** writes, sends, destructive actions, and visible UI automation require approval; UI automation requires fresh per-task approval by design.
- **Local record:** SQLite WAL persists tasks, state changes, approvals, and redacted audit events.
- **Secrets:** the planned Windows shell broker stores provider credentials in Windows Credential Manager; never put API keys in logs or source control.
- **Untrusted content:** webpages and tool output are treated as data, not instructions.

These are architectural controls documented in the repository. Security still requires threat modeling, review, and platform testing before broad release.

---

# 6 — Who feels this problem first?

**Beachhead: Windows-first individual knowledge workers** who do repeatable research and synthesis across local documents and public sources: independent consultants, founders, analysts, project leads, and technical contributors.

**Next: small teams** that need reusable task workflows, reviewable approvals, and local auditability without immediately buying a company-wide AI platform.

**Later, only after the control model is proven:** IT-managed organizations, developer teams, and personal operator workflows involving calendar, email, or other accounts.

**Early adopter profile:** already tries generative AI, spends meaningful time assembling context, uses Windows as the primary work computer, and is uneasy about giving a black-box agent broad access.

**Not the initial target:** fully offline users who require local models, highly regulated deployments needing certified controls, or anyone expecting autonomous email sending, purchases, or unattended desktop control. Those needs require additional engineering and assurance.

---

# 7 — Market: a large context, a deliberately modest first wedge

**Top-down context (not Agent Island revenue):** Grand View Research's AI productivity tools category and broad productivity-software reports indicate substantial, growing spend. Category definitions differ, and broad market totals should not be presented as this product's TAM.

**Reach signal:** StatCounter's December 2024 estimate places Windows at 73.38% of worldwide desktop OS share. Microsoft Work Trend Index's 75% AI-at-work result signals experimentation among surveyed knowledge workers. Neither number is a count of reachable Agent Island buyers.

**Bottom-up planning model (assumptions, to validate):**
- Initial reachable audience: 10,000 Windows knowledge workers through developer communities, productivity creators, and direct beta recruitment.
- Hypothetical paid conversion: 5%–10% = 500–1,000 paying users.
- At a test price of $8–$12 per month: **$48,000–$144,000 annualized gross subscription revenue** at that cohort size, before churn, taxes, payment fees, support, and model costs.
- Three-year SOM is not forecast yet: adoption, willingness to pay, retention, support burden, and acquisition cost have not been measured.

**Investor/judge honesty:** no defensible user-count TAM or revenue traction is claimed. First validate task frequency, retained weekly use, trust, and paid intent; then size the market from actual segments and conversion data.

---

# 8 — Alternatives and positioning

Users can solve parts of this problem with general chat assistants, Windows Copilot, automation products, or utility launchers. These products evolve quickly; positioning is a testable hypothesis, not a claim that competitors lack features.

- **General AI chat:** strong for answers and drafting; Agent Island focuses on persistent task state, local workflow policy, and a glanceable desktop surface.
- **Platform copilots (including Microsoft Copilot):** benefit from first-party OS/productivity integration. Agent Island's proposed wedge is provider choice, inspectable manifest-based tools, and local-first task/audit design.
- **Automation platforms:** useful for repeatable integrations; Agent Island starts with a low-friction desktop task and explicit approval rather than broad unattended automation.
- **Launchers/assistant utilities:** fast command entry; Agent Island aims to own the full activity lifecycle—request, work, approval, result.

**Positioning line:** “The quiet Windows agent that shows its work and asks before it acts.”

**Defensibility to earn:** a trusted interaction model, useful first-party workflows, reliable integrations, and user-permissioned task history—not a proprietary foundation model.

---

# 9 — Business model: start transparent, avoid hidden inference subsidy

**Prototype / community beta:** free, deterministic mock mode; users can assess the interaction without keys or usage charges.

**Individual Pro hypothesis:** $8–$12/month for a polished desktop experience, saved workflows, history, and supported integrations. Test price and feature packaging; this is not validated willingness to pay.

**Team hypothesis (later):** $15–$25/seat/month for shared policy templates, managed deployment, team audit controls, and support—only after security, admin, and compliance needs are understood.

**Provider economics:** launch with bring-your-own-key (BYOK) for live model calls so provider consumption is billed to the user/provider account, not silently subsidized by the app. A hosted plan would need usage limits, model routing, metering, cost controls, and clear retention disclosures.

**Revenue options to validate:** subscription for product features and management; enterprise licensing/support later. No ads or sale of user task content in the product thesis.

**Unit economics gate:** measure support cost, retained paid usage, API cost under each workflow, refund/churn, and acquisition cost before scaling spend.

---

# 10 — Dependencies: what is free, what can change, what can block launch

| Dependency | Role | Cost / availability risk | Mitigation |
|---|---|---|---|
| Tauri 2, React, TypeScript, Rust | Desktop shell and UI | Open-source core; plugin licenses and maintenance still need review | Pin versions; audit dependencies; keep adapters replaceable |
| WebView2 | Windows web UI runtime | Windows distribution/runtime compatibility and update behavior | Validate supported Windows versions; test installer/runtime detection |
| Node.js LTS | Packaged daemon | Free, but security fixes and supported-version upgrades are ongoing | Track LTS lifecycle; bundle/ship a supported runtime |
| SQLite | Local task/audit data | Public-domain software; operational data integrity remains a product risk | WAL, migrations, backup/recovery tests, data deletion controls |
| Windows Credential Manager | Provider secret storage | OS-specific; shell integration and credential recovery must be tested | Keep secrets out of daemon persistence/logs; test Windows credential flows |
| Anthropic / OpenAI / Gemini APIs | Optional model planning | Paid, usage-based, changing prices, rate limits, outages, policy changes; BYOK still depends on provider access | Multiple adapters, mock/offline mode, budget controls, provider-neutral workflow graph |
| Code signing / distribution | Trustworthy installer | Certificate/store process, identity validation, fees and SmartScreen reputation can delay launch | Pilot signed distribution; evaluate Store/MSIX; budget before public release |

**Key cost boundary:** core stack has low license-cost exposure; inference, signing/distribution, support, and security work are the real recurring or launch costs. Exact provider prices change—check official pricing before each release. No current vendor quote is represented here.

---

# 11 — Go-to-market: earn trust in a narrow workflow first

**Phase 1 — Hackathon and design partners (0–6 weeks):** demonstrate the offline mock flow; recruit 20–30 Windows-first knowledge workers from developer, founder, and productivity communities. Conduct task walkthroughs, not just preference surveys.

**Phase 2 — Private beta (6–12 weeks):** ship Windows builds to a small opt-in cohort after native focus, installation, key handling, and update behavior are validated. Lead with file-scoped summaries and safe research; do not launch account integrations prematurely.

**Phase 3 — Public beta (quarter 2, conditional):** publish short task demos, docs, security boundaries, and a transparent roadmap. Distribute through developer/productivity communities, creator demos, referrals, and the Microsoft Store or signed direct download after release readiness.

**Phase 4 — Team pilot (after retention evidence):** invite a handful of small teams to test shared workflows and governance. Build admin features only from observed needs.

**Loop:** useful first task → clear approval/result → shareable demo → referral → repeat usage. Do not promise “fully autonomous”; market visible, bounded delegation.

---

# 12 — Launch experiments and success metrics

**Three experiments before spending on growth:**
1. **Problem interviews:** 20 interviews; collect the last real task that required gathering information across apps. Pass signal: repeated, painful workflow with a clear starting point and result.
2. **Concierge/mock beta:** 30 users complete the file-summary/research demo. Pass signal: at least half voluntarily repeat the workflow in week two (hypothesis, not a forecast).
3. **Price and trust test:** present $8, $10, and $12 monthly options after users complete a task; measure stated intent and, later, actual conversion. No fake checkout or implied commitment.

**North-star candidate:** weekly completed, user-accepted tasks per active user—paired with trust guardrails.

**Guardrails:** approval rejection rate; policy-denial correctness; task failure/cancel rate; time to first useful result; weekly retention; support incidents; provider spend per completed task; secret/privacy incidents (target zero).

**Do not optimize** raw task count, time-in-app, or unattended actions. Success means a useful result with the right level of user control.

---

# 13 — Roadmap: prove the calm loop, then widen capability

**Now / hackathon vertical slice:** island states and state gallery; typed protocol; deterministic mock provider; declarative workflow validation; safe local tools; approval/policy flow; SQLite persistence; automated tests.

**Next — release hardening:** Windows-device QA for non-activation, DPI, hotkey, tray, startup, installer, sleep/wake, and screen readers; recovery, data deletion, update strategy, and signed build.

**V1 productivity:** reliable folder-scoped analysis, safe web research adapter, notes/reminders, result/history window, provider settings, budget controls, and documentation. Add live provider use only with credential and privacy checks.

**Later:** voice transcription, calendar/email OAuth, isolated browser research, team controls, and optional developer tools. Every pack inherits scopes, audit, approvals, and revocation.

**Not V1:** arbitrary host code execution, unattended sending/purchasing/deleting, unreviewed plugins, or claims of production-grade compliance.

**Gate at each stage:** evidence of reliability and user trust before breadth.

---

# 14 — Execution and evidence: what exists versus what must be proven

The repository README reports **97 automated tests green** across state machine, workflow, policy, approvals, cancellation, timeout/retry, scheduling, persistence/recovery, UI, and end-to-end daemon behavior. It also reports 56 Playwright layout assertions at 100%, 125%, and 150% display scaling. These are repository-reported test results, not independently rerun for this pitch.

The documented project includes Tauri 2/Rust shell code, React/TypeScript UI, Node daemon, SQLite task storage, provider adapter architecture, mock mode, state gallery, and local workflow policy. The project docs state that the Windows shell has been compile-checked but not manually validated on a real Windows machine.

**Known gaps disclosed:** push-to-talk currently drives a listening state with text fallback; on-device transcription is not shipped. The “send” demo is simulated and records a local draft; no email account integration ships in V1. Claude programmatic tool calling is documented as an optional future adapter, not implemented live.

**Next proof:** install and runtime test on real Windows 10/11 devices; validate focus does not change; measure startup, idle CPU/memory, and frame-time; test recovery and key handling; run user sessions and publish results honestly.

---

# 15 — Risks and how we reduce them

- **Platform risk:** native focus/topmost/DPI behavior differs across Windows builds. *Mitigate:* real-device matrix, separate platform adapter, fail safe if non-activation cannot be guaranteed.
- **Agent risk:** malformed plans, prompt injection, or model errors. *Mitigate:* schemas, registered tools only, local policy checks, untrusted-content boundaries, audit, human approval.
- **Provider risk:** price, rate limits, outages, terms, and model quality change. *Mitigate:* provider-neutral graph, BYOK, mock mode, retries/timeouts, cost budgets, provider fallback where configured.
- **Privacy risk:** local files or task content may be sent to a chosen provider when a live model is used. *Mitigate:* explain data flow, minimize context, opt-in grants, sensitive-task restrictions, local-only mode roadmap.
- **Distribution risk:** unsigned downloads and SmartScreen warnings reduce trust. *Mitigate:* test Store/MSIX and signing routes early; budget and publish provenance.
- **Adoption risk:** Windows users may prefer native Copilot or chat. *Mitigate:* validate a sharply differentiated workflow; do not scale before retention and willingness-to-pay evidence.
- **Solo execution risk:** build, support, security, and distribution exceed one person. *Mitigate:* narrow V1, recruit design partners, prioritize externally reviewed security and release help.

---

# 16 — The ask: help prove the right first product

**For the next round, select Agent Island to demonstrate that ambient AI can be useful without being intrusive.**

The next milestone is not “automate everything.” It is to prove one repeatable loop with a small Windows-first cohort:

**Ask → safe parallel work → clear approval when needed → useful result → inspectable record.**

**What support unlocks:** access to Windows test devices and user feedback; mentorship in security, desktop distribution, and product-led growth; and a small set of design partners for workflow validation.

**What success looks like:** users return to complete the same useful class of task; users understand what data is accessed and why; approval gates work; installation and focus behavior are dependable; costs are measurable.

**Aribarshad**  
Builder, Agent Island  
**A calm desktop surface for work that should happen in the background—and a clear human decision whenever it matters.**

---

# Sources and assumptions

**Product facts and implementation status (repository):**
- Agent Island README: https://github.com/aribarshad9852-bot/Dynamic-Island-Agent/blob/main/README.md
- Architecture: https://github.com/aribarshad9852-bot/Dynamic-Island-Agent/blob/main/docs/ARCHITECTURE.md
- Run instructions and limitations: https://github.com/aribarshad9852-bot/Dynamic-Island-Agent/blob/main/docs/RUN.md
- Credits and verification notes: https://github.com/aribarshad9852-bot/Dynamic-Island-Agent/blob/main/CREDITS.md

**Market context:**
- Microsoft, 2024 Work Trend Index, “AI at Work Is Here. Now Comes the Hard Part.” Survey and methodology: https://www.microsoft.com/en-us/worklab/work-trend-index/2024/ai-at-work-is-here-now-comes-the-hard-part
- StatCounter Global Stats, desktop OS share worldwide; December 2024 figure cited in this deck: https://gs.statcounter.com/os-market-share/desktop/worldwide
- Grand View Research, AI productivity tools market (category context; not used as Agent Island TAM): https://www.grandviewresearch.com/industry-analysis/ai-productivity-tools-market-report

**Dependency and release references:**
- Tauri license policy: https://tauri.app/policies/licenses/
- Microsoft WebView2 distribution: https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution
- Node.js release schedule: https://nodejs.org/en/about/previous-releases
- SQLite: https://www.sqlite.org/copyright.html
- OpenAI API pricing: https://openai.com/api/pricing/
- Anthropic pricing: https://docs.anthropic.com/en/docs/about-claude/pricing
- Gemini API pricing: https://ai.google.dev/gemini-api/docs/pricing
- Tauri Windows signing: https://v2.tauri.app/distribute/sign/windows/
- Microsoft Windows code-signing options: https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options

**Assumptions:** early audience size, conversion, subscription prices, experiment thresholds, phases, and revenue examples are planning hypotheses created for this pitch—not actual traction, market research, vendor quotes, or commitments. Validate before making investment or launch decisions.
