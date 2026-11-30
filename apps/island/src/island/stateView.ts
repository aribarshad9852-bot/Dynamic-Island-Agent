/**
 * State → visual presentation mapping: icon, tone, and the single-sentence
 * glanceable copy. Color never communicates alone — every tone is paired
 * with an icon and a text label (spec §2 accessibility rules).
 */
import type { IslandState } from "@agent-island/contracts";
import type { IconName } from "../ui/icons.js";

export interface StateView {
  icon: IconName;
  tone: "idle" | "working" | "listening" | "approval" | "success" | "error";
  /** Default sentence when the daemon has nothing more specific. */
  sentence: string;
  /** Human-readable state name for the glance rail / screen readers. */
  label: string;
}

export const STATE_VIEWS: Record<IslandState, StateView> = {
  dormant: { icon: "ready", tone: "idle", sentence: "Ready", label: "Idle" },
  hovered: { icon: "ready", tone: "idle", sentence: "Ready", label: "Idle" },
  listening: { icon: "mic", tone: "listening", sentence: "Listening", label: "Listening" },
  transcribing: { icon: "working", tone: "working", sentence: "Turning that into a task", label: "Transcribing" },
  planning: { icon: "working", tone: "working", sentence: "Planning", label: "Planning" },
  running: { icon: "working", tone: "working", sentence: "Working", label: "Running" },
  awaitingApproval: { icon: "approval", tone: "approval", sentence: "Needs your approval", label: "Approval needed" },
  completing: { icon: "working", tone: "working", sentence: "Preparing result", label: "Completing" },
  complete: { icon: "success", tone: "success", sentence: "Done", label: "Complete" },
  failed: { icon: "error", tone: "error", sentence: "Something went wrong", label: "Failed" },
  cancelled: { icon: "cancelled", tone: "idle", sentence: "Cancelled", label: "Cancelled" },
};

/** Node-run state → icon for the step timeline. */
export function nodeIcon(state: string): IconName {
  switch (state) {
    case "running":
      return "working";
    case "succeeded":
      return "success";
    case "failed":
      return "error";
    case "cancelled":
    case "skipped":
      return "cancelled";
    case "awaitingApproval":
      return "approval";
    default:
      return "queue";
  }
}

/**
 * The one-line compact sentence. Falls back through: daemon island message →
 * state default → activity label. Sensitive tasks always collapse to the
 * generic sentence (spec §2: never expose sensitive titles on compact).
 */
export function compactSentence(args: {
  state: IslandState;
  islandMessage: string;
  activityLabel?: string;
  progress?: { completed: number; total: number };
  resultText?: string;
  failureReason?: string;
  sensitive: boolean;
  redactCompact: boolean;
}): string {
  const { state } = args;
  if (state === "listening" || state === "transcribing" || state === "awaitingApproval") {
    return STATE_VIEWS[state].sentence;
  }
  if (state === "running") {
    if (args.progress && args.progress.total > 0) {
      const base = args.activityLabel ?? "Working";
      const short = base.length > 26 ? `${base.slice(0, 25)}…` : base;
      return `${short} · ${args.progress.completed}/${args.progress.total}`;
    }
    return args.islandMessage || STATE_VIEWS.running.sentence;
  }
  if (state === "complete") {
    if (args.sensitive && args.redactCompact) return STATE_VIEWS.complete.sentence;
    const text = args.resultText ?? args.islandMessage;
    return text.length > 44 ? `${text.slice(0, 43)}…` : text || STATE_VIEWS.complete.sentence;
  }
  if (state === "failed") {
    const reason = args.failureReason ?? args.islandMessage;
    return reason.length > 40 ? `${reason.slice(0, 39)}…` : reason || STATE_VIEWS.failed.sentence;
  }
  if (state === "cancelled") return STATE_VIEWS.cancelled.sentence;
  return STATE_VIEWS[state].sentence;
}
