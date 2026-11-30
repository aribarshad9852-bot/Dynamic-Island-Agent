/**
 * State gallery — development-only control panel (spec §4).
 *
 * Every island state rendered through the REAL provider, machine, and
 * components: each card gets its own transport that replays a canned event
 * sequence matching that state. No API key, no daemon, no Windows.
 * Open in the packaged app via the tray, or at #gallery in `vite dev`.
 */
import { useEffect, useState, type JSX } from "react";
import type { AgentTask, ApprovalRequest, ResultCard } from "@agent-island/contracts";
import { initialSnapshot, reduce, type IslandMachineEvent } from "@agent-island/core";
import { IslandProvider, useIsland } from "../state/IslandProvider.js";
import { Island } from "../island/Island.js";
import { applyMotionMode, type MotionPreference } from "../motion/motion.js";
import type { IslandTransport, ShellEvent, UiCommand } from "../transport/transport.js";
import { AUTHOR_DISPLAY, PROJECT_STORY } from "../credits.js";

/**
 * States that render in the compact stage. These are the pills that really
 * occur: dormant, capture, mid-run, and the quiet completion dot. States
 * like hovered/failed/cancelled always present expanded (per the machine's
 * presentation rules), so they live in the expanded section below.
 */
const COMPACT_STATES: Array<{ name: string; setup: () => IslandMachineEvent[] }> = [
  { name: "Dormant", setup: () => [] },
  { name: "Listening", setup: () => [{ type: "pushToTalkStart" }] },
  { name: "Transcribing", setup: () => [{ type: "pushToTalkStart" }, { type: "transcriptDelta", text: "research…" }, { type: "pushToTalkEnd", hadAudio: true }] },
  { name: "Running", setup: () => [{ type: "taskSubmitted", objective: "Research my project files", taskId: "t_run" }, { type: "workflowPlanned", taskId: "t_run", stepCount: 7 }, { type: "progress", taskId: "t_run", completed: 3, total: 7, activityLabel: "Reading files" }] },
  { name: "Complete (quiet)", setup: () => [{ type: "taskSubmitted", objective: "Research my project files", taskId: "t_done" }, { type: "workflowPlanned", taskId: "t_done", stepCount: 7 }, { type: "taskComplete", taskId: "t_done", resultText: "Done — 12 files summarized" }, { type: "resultTimerFired" }] },
];

/** States rendered with the full expanded panel. */
const EXPANDED_STATES: Array<{ name: string; events: ShellEvent[] }> = [
  {
    name: "Hovered — text entry",
    events: [],
  },
  {
    name: "Planning",
    events: [taskEvent("planning", { objective: "Research my project files and prepare a summary" })],
  },
  {
    name: "Running",
    events: [
      taskEvent("planning", { objective: "Research my project files and prepare a summary" }),
      taskEvent("running", {
        activityLabel: "Reading files 3/7",
        progress: { completed: 3, total: 7 },
        nodeRuns: [
          { nodeId: "n1", state: "succeeded", title: "Scan granted folder", resultLabel: "12 files" },
          { nodeId: "n2", state: "running", title: "Read note: project-brief.md" },
          { nodeId: "n3", state: "pending", title: "Summarize findings" },
        ],
      }),
    ],
  },
  {
    name: "Completing",
    events: [
      taskEvent("planning", { objective: "Research my project files and prepare a summary" }),
      taskEvent("completing", {
        activityLabel: "Preparing your result",
        progress: { completed: 7, total: 7 },
        nodeRuns: [
          { nodeId: "n1", state: "succeeded", title: "Scan granted folder", resultLabel: "12 files" },
          { nodeId: "n2", state: "succeeded", title: "Read notes", resultLabel: "3 relevant" },
          { nodeId: "n3", state: "succeeded", title: "Summarize findings", resultLabel: "1 draft" },
        ],
      }),
    ],
  },
  {
    name: "Awaiting approval",
    events: [
      taskEvent("planning", { objective: "Send the weekly update" }),
      taskEvent("running", { objective: "Send the weekly update", progress: { completed: 2, total: 4 } }),
      { kind: "approval", approval: approvalEvent() },
    ],
  },
  {
    name: "Complete",
    events: [
      taskEvent("planning", { objective: "Research my project files and prepare a summary" }),
      taskEvent("running", { objective: "Research my project files and prepare a summary", progress: { completed: 4, total: 4 } }),
      { kind: "result", card: resultEvent() },
      taskEvent("complete", { safeTitle: "Research complete" }),
    ],
  },
  {
    name: "Failed",
    events: [
      taskEvent("planning", { objective: "Research my project files" }),
      taskEvent("running", { objective: "Research my project files", progress: { completed: 2, total: 4 } }),
      taskEvent("failed", { failureReason: "Provider unreachable — check your API key in Settings" }),
    ],
  },
  {
    name: "Cancelled",
    events: [
      taskEvent("planning", { objective: "Research my project files" }),
      taskEvent("running", { objective: "Research my project files", progress: { completed: 1, total: 4 } }),
      taskEvent("cancelled", {}),
    ],
  },
];

function taskEvent(state: AgentTask["state"], extra: Partial<AgentTask> = {}): ShellEvent {
  return {
    kind: "task",
    task: {
      id: "t_gal",
      objective: "Research my project files and prepare a summary",
      state,
      safeTitle: "Research task",
      sensitive: false,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      providerId: "mock",
      nodeRuns: [],
      ...extra,
    },
  };
}

function approvalEvent(): ApprovalRequest {
  return {
    id: "ap_gal",
    taskId: "t_gal",
    nodeId: "n_send",
    toolId: "demo.send",
    toolTitle: "Send message",
    capability: "send",
    summary: "Send the drafted weekly update by email",
    target: "outlook.office.com — your work account",
    dataInvolved: "The draft note created from your files; recipient: your team alias",
    consequence: "The email will be sent and cannot be unsent",
    createdAt: "2026-01-01T00:00:00Z",
  };
}

function resultEvent(): ResultCard {
  return {
    taskId: "t_gal",
    title: "Research complete",
    text: "Found 12 files and 3 relevant notes; summarized them into one draft (340 words).",
    outputs: [
      { id: "o1", kind: "note", text: "Draft note created", location: "Documents/AgentIslandDev/summary.md" },
    ],
    privacy: "normal",
    createdAt: "2026-01-01T00:00:00Z",
  };
}

/** Transport that replays canned shell events once a handler subscribes. */
class GalleryTransport implements IslandTransport {
  readonly mode = "mock" as const;
  constructor(private events: ShellEvent[]) {}
  onEvent(handler: (e: ShellEvent) => void): () => void {
    for (const e of this.events) handler(e);
    return () => undefined;
  }
  send(_cmd: UiCommand): void {
    void _cmd;
  }
}

function GalleryStage({
  name,
  events,
  machineEvents = [],
  expanded,
  scale,
}: {
  name: string;
  events: ShellEvent[];
  machineEvents?: IslandMachineEvent[];
  expanded: boolean;
  scale: number;
}): JSX.Element {
  const transport = new GalleryTransport(events);
  return (
    <div className="gallery-item">
      <div
        className={`gallery-stage ${expanded ? "expanded-stage" : ""}`}
        data-stage={name}
        style={{ transform: `scale(${scale})`, transformOrigin: "top center" }}
      >
        <IslandProvider key={`${name}-${scale}`} transport={transport}>
          <GalleryDriver machineEvents={machineEvents} />
        </IslandProvider>
      </div>
      <span className="label">{name}</span>
    </div>
  );
}

/** Applies the machine setup events after mount, inside the provider. */
function GalleryDriver({
  machineEvents,
}: {
  machineEvents: IslandMachineEvent[];
}): JSX.Element {
  const { dispatchForDev } = useIsland();
  // Drive the shared machine into this stage's state after mount.
  useEffect(() => {
    for (const e of machineEvents) dispatchForDev(e);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once.
  }, []);
  return <Island />;
}

export function StateGallery(): JSX.Element {
  const [scale, setScale] = useState(1);
  const [motion, setMotion] = useState<MotionPreference>("system");

  useEffect(() => {
    applyMotionMode(motion === "on");
  }, [motion]);

  return (
    <main className="gallery">
      <header className="gallery-hero">
        <h1>Agent Island</h1>
        <p className="tagline">A calm, always-on AI agent that lives at the top of your screen.</p>
        <div className="gallery-badges">
          <span className="badge">11 island states</span>
          <span className="badge">97 automated tests</span>
          <span className="badge">Tauri 2 · React 19</span>
          <span className="badge" data-tone="ok">Works offline — no API key</span>
        </div>
        <p className="lede">
          Every state below is rendered by the real provider, state machine, and
          components — the same code the shipped Windows app runs. Toggle reduced
          motion and DPI scaling to check layout and accessibility at 100%,
          125%, and 150%.
        </p>
        <nav className="gallery-nav" aria-label="Demo pages">
          <a href="#island">→ Try the live island</a>
          <a href="#settings">→ Settings window</a>
        </nav>
      </header>

      <div className="input-row" style={{ maxWidth: 520, marginBottom: 20 }}>
        <label htmlFor="scale">Scaling</label>
        <select
          id="scale"
          value={scale}
          onChange={(e) => setScale(Number(e.target.value))}
        >
          <option value={1}>100%</option>
          <option value={1.25}>125%</option>
          <option value={1.5}>150%</option>
        </select>
        <label htmlFor="motion">Motion</label>
        <select id="motion" value={motion} onChange={(e) => setMotion(e.target.value as MotionPreference)}>
          <option value="system">System</option>
          <option value="on">Reduce motion</option>
          <option value="off">Full motion</option>
        </select>
      </div>

      <h2 style={{ fontSize: 14 }}>Compact island — 236 × 42 DIPs</h2>
      <div className="gallery-grid">
        {COMPACT_STATES.map((s) => (
          <GalleryStage key={s.name} name={s.name} events={[]} machineEvents={s.setup()} expanded={false} scale={scale} />
        ))}
      </div>

      <h2 style={{ fontSize: 14, marginTop: 24 }}>Expanded island — 640 × 344 DIPs</h2>
      <div className="gallery-grid">
        {EXPANDED_STATES.map((s) => (
          <GalleryStage
            key={s.name}
            name={s.name}
            events={s.events}
            machineEvents={s.name.startsWith("Hovered") ? [{ type: "hoverStart" }] : []}
            expanded
            scale={scale}
          />
        ))}
      </div>

      <footer className="gallery-credits" aria-label="Credits">
        <div className="credits-title">Built by {AUTHOR_DISPLAY}</div>
        <p>{PROJECT_STORY}</p>
        <p className="credits-tech">
          Tauri 2 · Rust · React 19 · TypeScript · node:sqlite — local-first, private by design.
        </p>
      </footer>
    </main>
  );
}
