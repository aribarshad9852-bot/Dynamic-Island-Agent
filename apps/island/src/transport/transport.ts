/**
 * Typed UI ⇄ shell transport.
 *
 * In the packaged app this rides on Tauri IPC (invoke + events). In browser
 * dev and UI tests it is backed by a deterministic MockTransport so every
 * state is reachable without the daemon or an API key.
 */
import type {
  AgentTask,
  ApprovalRequest,
  AppSettings,
  ApprovalChoice,
  IslandEvent,
  PermissionGrant,
  ResultCard,
  TaskQueueItem,
} from "@agent-island/contracts";

export type UiCommand =
  | { kind: "task.create"; objective: string; origin: "voice" | "text" | "gallery"; sensitive?: boolean }
  | { kind: "task.cancel"; taskId: string }
  | { kind: "task.pause"; taskId: string }
  | { kind: "task.resume"; taskId: string }
  | { kind: "task.retry"; taskId: string }
  | { kind: "approval.decide"; approvalId: string; choice: ApprovalChoice }
  | { kind: "presentation"; mode: "compact" | "expanded" }
  | { kind: "window.hide" }
  | { kind: "settings.ui.open" }
  | { kind: "gallery.ui.open" }
  | { kind: "history.ui.open" }
  | { kind: "settings.get" }
  | { kind: "settings.update"; patch: unknown }
  | { kind: "grants.list" }
  | { kind: "grants.revoke"; grantId: string }
  | { kind: "history.list"; limit: number }
  | { kind: "history.get"; taskId: string }
  | { kind: "history.clear"; olderThanDays: number }
  | { kind: "diag.snapshot" }
  | { kind: "secret.set"; account: string; secret: string }
  | { kind: "secret.delete"; account: string }
  | { kind: "daemon.log.level"; level: "debug" | "info" | "warn" | "error" };

export type ShellEvent =
  | { kind: "island"; event: IslandEvent }
  | { kind: "task"; task: AgentTask }
  | { kind: "approval"; approval: ApprovalRequest }
  | { kind: "result"; card: ResultCard }
  | { kind: "queue"; length: number; items: TaskQueueItem[] }
  | { kind: "ptt"; active: boolean }
  | { kind: "transcript"; text: string }
  | { kind: "settings"; settings: AppSettings }
  | { kind: "grants"; grants: PermissionGrant[] }
  | { kind: "history"; tasks: AgentTask[]; cards: ResultCard[] }
  | { kind: "diag"; report: DiagnosticsReport }
  | { kind: "secret.settled"; ok: boolean; message: string };

export interface DiagnosticsReport {
  daemonVersion: string;
  nodeVersion: string;
  uptimeMs: number;
  dbPath: string;
  dbSizeBytes: number;
  activeTasks: number;
  lastError: string | null;
  toolCount: number;
}

export interface IslandTransport {
  readonly mode: "tauri" | "mock";
  send(cmd: UiCommand): void;
  onEvent(handler: (e: ShellEvent) => void): () => void;
}

/** Create the right transport for the current environment. */
export async function createTransport(): Promise<IslandTransport> {
  if (isTauri()) {
    const { TauriTransport } = await import("./tauriTransport.js");
    return new TauriTransport();
  }
  const { MockTransport } = await import("./mockTransport.js");
  return new MockTransport();
}

/** True when running inside the Tauri WebView (vs a plain browser). */
export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}
