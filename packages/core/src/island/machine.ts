/**
 * Island state machine — event-driven, typed, side-effect-free.
 *
 * `reduce` is a pure function: (context, event) → { context, effects }.
 * The UI/shell layer interprets effects (window resize, capture start, TTS
 * announcements…). All transitions and guards are unit-tested.
 *
 * Presentation model (per spec §2/§4):
 *  - The island window is compact by default; expansion happens on hover
 *    intent (100 ms), during planning, approvals, and fresh results.
 *  - Listening keeps the compact pill (waveform runs only while capturing).
 *  - Complete shows the result for 12 s, then a quiet success dot for 45 s.
 *  - Escape always returns to dormant and releases capture.
 */
import type { ApprovalRequest, IslandState } from "@agent-island/contracts";

export interface MachineContext {
  /** Pointer is currently over the island. */
  pointerInside: boolean;
  /** Window presentation the shell should apply. */
  presentation: "compact" | "expanded";
  /** A collapse was scheduled after pointer exit (550 ms intent window). */
  collapsePending: boolean;
  /** Capture is active (microphone). */
  capturing: boolean;
  /** Transcript preview while listening. */
  transcript: string;
  /** Safe objective shown during planning/running (redacted by producer). */
  objective: string;
  /** Primary task id, if any. */
  taskId?: string;
  progress?: { completed: number; total: number };
  activityLabel?: string;
  /** Pending approval awaiting the user's decision. */
  approval?: ApprovalRequest;
  /** Result visibility phase for the complete state. */
  resultPhase?: "visible" | "quiet";
  resultText?: string;
  failureReason?: string;
  /** Queue length (tasks behind the primary). */
  queueLength: number;
  /** True when the user explicitly opened text entry (focus borrowed). */
  textEntryActive: boolean;
}

export interface MachineSnapshot {
  state: IslandState;
  context: MachineContext;
}

/** Side effects the shell/UI layer must perform after a transition. */
export type MachineEffect =
  | { type: "expand" }
  | { type: "collapse" }
  | { type: "scheduleCollapse"; ms: number }
  | { type: "startCapture" }
  | { type: "stopCapture" }
  | { type: "submitTask"; objective: string; origin: "voice" | "text" }
  | { type: "focusInput" }
  | { type: "returnFocus" }
  | { type: "announce"; text: string; assertive: boolean }
  | { type: "notify"; level: "failure" | "approval" | "completion" }
  | { type: "scheduleTimer"; kind: "result" | "quiet"; ms: number }
  | { type: "clearTimers" }
  | { type: "cancelTask"; taskId?: string }
  | { type: "retryTask"; taskId?: string };

export type IslandMachineEvent =
  | { type: "hoverStart" }
  | { type: "hoverEnd" }
  | { type: "collapseTimerFired" }
  | { type: "pushToTalkStart" }
  | { type: "pushToTalkEnd"; hadAudio: boolean }
  | { type: "transcriptDelta"; text: string }
  | { type: "transcriptReady"; objective: string }
  | { type: "textEntryOpen" }
  | { type: "taskSubmitted"; objective: string; taskId: string; sensitive?: boolean }
  | { type: "workflowPlanned"; taskId: string; stepCount: number }
  | { type: "progress"; taskId: string; completed: number; total: number; activityLabel?: string }
  | { type: "approvalRequested"; approval: ApprovalRequest }
  | { type: "approvalDecided"; approvalId: string; accepted: boolean }
  | { type: "taskCompleting"; taskId: string }
  | { type: "taskComplete"; taskId: string; resultText: string }
  | { type: "taskFailed"; taskId: string; reason: string }
  | { type: "taskCancelled"; taskId: string }
  | { type: "dismissed" }
  | { type: "resultTimerFired" }
  | { type: "quietTimerFired" }
  | { type: "escapePressed" }
  | { type: "retryRequested" }
  | { type: "stopClicked" }
  | { type: "queueChanged"; length: number };

/** Initial machine context. */
export function initialContext(): MachineContext {
  return {
    pointerInside: false,
    presentation: "compact",
    collapsePending: false,
    capturing: false,
    transcript: "",
    objective: "",
    queueLength: 0,
    textEntryActive: false,
  };
}

const EXPANDED_STATES: ReadonlySet<IslandState> = new Set([
  "hovered",
  "planning",
  "awaitingApproval",
]);

/**
 * Which presentation a state wants. Running/complete keep their window mode
 * from context (hover overrides to expanded; fresh results start expanded).
 */
function presentationFor(state: IslandState, ctx: MachineContext): "compact" | "expanded" {
  if (EXPANDED_STATES.has(state)) return "expanded";
  // Never collapse while a consent card is pending — the user must see it.
  if (ctx.approval !== undefined) return "expanded";
  // Fresh results stay expanded for the visible window; dismissed results
  // and quiet dots go back to compact. Failures and cancellations stay
  // expanded until the user dismisses them.
  if (state === "complete" && ctx.resultPhase === "visible") return "expanded";
  if (state === "failed" || state === "cancelled") return "expanded";
  if (ctx.pointerInside) return "expanded";
  if (ctx.textEntryActive) return "expanded";
  return "compact";
}

function announce(text: string, assertive = false): MachineEffect {
  return { type: "announce", text, assertive };
}

/**
 * Machine transition result: the next snapshot plus side effects the
 * shell/UI layer must perform. Pure: same input → same output.
 */
export interface MachineResult extends MachineSnapshot {
  effects: MachineEffect[];
}

/**
 * Pure reducer. Never mutates the input context; returns a new one plus the
 * effects to interpret. Unknown events in a given state are ignored
 * (idempotent no-op) — the UI can race and the machine stays consistent.
 */
export function reduce(prev: MachineSnapshot, event: IslandMachineEvent): MachineResult {
  const ctx: MachineContext = { ...prev.context };
  const state = prev.state;
  const effects: MachineEffect[] = [];
  let next = state;

  const setPresentation = () => {
    const p = presentationFor(next, ctx);
    if (p !== ctx.presentation) {
      ctx.presentation = p;
      effects.push(p === "expanded" ? { type: "expand" } : { type: "collapse" });
    }
  };

  switch (event.type) {
    /* ---------------- pointer / presentation ---------------- */
    case "hoverStart": {
      ctx.pointerInside = true;
      ctx.collapsePending = false;
      next = state === "dormant" ? "hovered" : state;
      setPresentation();
      break;
    }
    case "hoverEnd": {
      ctx.pointerInside = false;
      if (state === "hovered") {
        // Collapse 550 ms after pointer exit (hover-intent window).
        ctx.collapsePending = true;
        effects.push({ type: "scheduleCollapse", ms: 550 });
      } else {
        setPresentation();
      }
      break;
    }
    case "collapseTimerFired": {
      if (ctx.collapsePending && !ctx.pointerInside) {
        ctx.collapsePending = false;
        next = "dormant";
        if (ctx.presentation !== "compact") {
          ctx.presentation = "compact";
          effects.push({ type: "collapse" });
        }
      }
      break;
    }

    /* ---------------- voice ---------------- */
    case "pushToTalkStart": {
      if (state === "dormant" || state === "hovered") {
        next = "listening";
        ctx.capturing = true;
        ctx.transcript = "";
        effects.push({ type: "startCapture" });
        ctx.presentation = "compact";
        effects.push({ type: "collapse" });
        effects.push(announce("Listening", true));
      }
      break;
    }
    case "transcriptDelta": {
      if (state === "listening") ctx.transcript = event.text;
      break;
    }
    case "pushToTalkEnd": {
      if (state === "listening") {
        ctx.capturing = false;
        effects.push({ type: "stopCapture" });
        next = event.hadAudio || ctx.transcript.length > 0 ? "transcribing" : "dormant";
        if (next === "transcribing") {
          effects.push(announce("Turning that into a task", true));
        }
        setPresentation();
      }
      break;
    }
    case "stopClicked": {
      if (state === "listening") {
        ctx.capturing = false;
        effects.push({ type: "stopCapture" });
        next = ctx.transcript.length > 0 ? "transcribing" : "dormant";
        setPresentation();
      } else if (state === "planning" || state === "running") {
        effects.push({ type: "cancelTask", taskId: ctx.taskId });
        // Stay in state until taskCancelled ack arrives.
      }
      break;
    }
    case "transcriptReady": {
      if (state === "transcribing") {
        ctx.objective = event.objective;
        next = "planning";
        ctx.presentation = "expanded";
        effects.push({ type: "submitTask", objective: event.objective, origin: "voice" });
        effects.push({ type: "expand" });
        effects.push(announce("Planning", true));
      }
      break;
    }

    /* ---------------- text entry ---------------- */
    case "textEntryOpen": {
      ctx.textEntryActive = true;
      setPresentation();
      effects.push({ type: "focusInput" });
      break;
    }
    case "taskSubmitted": {
      // A new task can start while an old result is still on screen; a task
      // submitted moments ago (pending id) rebinds to the daemon's real id.
      const canStart =
        state === "hovered" ||
        state === "dormant" ||
        state === "complete" ||
        state === "failed" ||
        state === "cancelled" ||
        (state === "planning" && ctx.taskId !== undefined && ctx.taskId !== event.taskId);
      if (canStart) {
        ctx.objective = event.objective;
        ctx.taskId = event.taskId;
        ctx.textEntryActive = false;
        ctx.resultPhase = undefined;
        ctx.resultText = undefined;
        ctx.failureReason = undefined;
        next = "planning";
        ctx.presentation = "expanded";
        effects.push({ type: "clearTimers" });
        effects.push({ type: "expand" });
        effects.push(announce("Planning", true));
      }
      break;
    }

    /* ---------------- task lifecycle ---------------- */
    case "workflowPlanned": {
      if (state === "planning" && event.taskId === ctx.taskId) {
        next = "running";
        ctx.progress = { completed: 0, total: event.stepCount };
        effects.push(announce("Running", true));
      }
      break;
    }
    case "progress": {
      if ((state === "running" || state === "planning") && event.taskId === ctx.taskId) {
        next = "running";
        ctx.progress = { completed: event.completed, total: event.total };
        if (event.activityLabel) ctx.activityLabel = event.activityLabel;
      }
      break;
    }
    case "approvalRequested": {
      if (state === "running" || state === "planning") {
        ctx.approval = event.approval;
        ctx.taskId = event.approval.taskId;
        next = "awaitingApproval";
        ctx.presentation = "expanded";
        effects.push({ type: "expand" });
        effects.push({ type: "notify", level: "approval" });
        effects.push(announce(`Approval needed: ${event.approval.summary}`, true));
      }
      break;
    }
    case "approvalDecided": {
      if (state === "awaitingApproval" && ctx.approval?.id === event.approvalId) {
        ctx.approval = undefined;
        if (event.accepted) {
          next = "running";
        } else {
          next = "cancelled";
          effects.push({ type: "clearTimers" });
          effects.push({ type: "notify", level: "failure" });
          effects.push(announce("Cancelled", true));
        }
        setPresentation();
      }
      break;
    }
    case "taskCompleting": {
      if (event.taskId === ctx.taskId && state === "running") {
        next = "completing";
        effects.push(announce("Completing", true));
      }
      break;
    }
    case "taskComplete": {
      if (event.taskId === ctx.taskId) {
        next = "complete";
        ctx.resultPhase = "visible";
        ctx.resultText = event.resultText;
        ctx.approval = undefined;
        ctx.presentation = "expanded";
        effects.push({ type: "expand" });
        effects.push({ type: "scheduleTimer", kind: "result", ms: 12_000 });
        effects.push(announce(`Complete. ${event.resultText}`, false));
      }
      break;
    }
    case "taskFailed": {
      if (event.taskId === ctx.taskId || state === "planning" || state === "running") {
        next = "failed";
        ctx.failureReason = event.reason;
        ctx.taskId = ctx.taskId ?? event.taskId;
        ctx.presentation = "expanded";
        effects.push({ type: "expand" });
        effects.push({ type: "notify", level: "failure" });
        effects.push(announce(`Failed. ${event.reason}`, true));
      }
      break;
    }
    case "taskCancelled": {
      if (event.taskId === ctx.taskId) {
        next = "cancelled";
        ctx.approval = undefined;
        ctx.presentation = "expanded";
        effects.push({ type: "clearTimers" });
        effects.push(announce("Cancelled", true));
      }
      break;
    }
    case "retryRequested": {
      if (state === "failed") {
        ctx.failureReason = undefined;
        next = "planning";
        ctx.presentation = "expanded";
        effects.push({ type: "retryTask", taskId: ctx.taskId });
        effects.push(announce("Planning", true));
      }
      break;
    }

    /* ---------------- quiet exits ---------------- */
    case "resultTimerFired": {
      if (state === "complete" && ctx.resultPhase === "visible") {
        ctx.resultPhase = "quiet";
        effects.push({ type: "scheduleTimer", kind: "quiet", ms: 45_000 });
        // The quiet dot is a compact state: recompute the presentation so
        // the window collapses back to the pill (taskComplete pinned it
        // expanded; without this the island never returns to compact).
        setPresentation();
      }
      break;
    }
    case "quietTimerFired": {
      if (state === "complete" && ctx.resultPhase === "quiet") {
        next = "dormant";
        ctx.resultPhase = undefined;
        ctx.resultText = undefined;
        ctx.taskId = undefined;
        ctx.objective = "";
        ctx.progress = undefined;
        ctx.activityLabel = undefined;
        setPresentation();
      }
      break;
    }
    case "dismissed": {
      if (state === "complete" || state === "failed" || state === "cancelled") {
        next = "dormant";
        ctx.resultPhase = undefined;
        ctx.resultText = undefined;
        ctx.failureReason = undefined;
        ctx.taskId = undefined;
        ctx.objective = "";
        ctx.progress = undefined;
        ctx.activityLabel = undefined;
        effects.push({ type: "clearTimers" });
        setPresentation();
      }
      break;
    }

    /* ---------------- focus / escape ---------------- */
    case "escapePressed": {
      // Escape dismisses hover intent and text-entry focus as well.
      ctx.pointerInside = false;
      ctx.collapsePending = false;
      if (ctx.textEntryActive) {
        ctx.textEntryActive = false;
        effects.push({ type: "returnFocus" });
      }
      if (state === "listening") {
        ctx.capturing = false;
        effects.push({ type: "stopCapture" });
      }
      if (state !== "dormant" && state !== "awaitingApproval") {
        // Approval stays visible: silently losing a consent card is unsafe.
        next = "dormant";
        if (state === "listening" || state === "hovered") {
          ctx.presentation = "compact";
          effects.push({ type: "collapse" });
        } else {
          setPresentation();
        }
      }
      break;
    }
    case "queueChanged": {
      ctx.queueLength = event.length;
      break;
    }
  }

  // Consolidate presentation after all branches (idempotent).
  if (next !== state) {
    const p = presentationFor(next, ctx);
    if (p !== ctx.presentation) {
      ctx.presentation = p;
      effects.push(p === "expanded" ? { type: "expand" } : { type: "collapse" });
    }
  }

  return { state: next, context: ctx, effects };
}

/** Create the initial snapshot. */
export function initialSnapshot(): MachineSnapshot {
  return { state: "dormant", context: initialContext() };
}
