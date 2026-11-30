/**
 * Deterministic in-page daemon simulation (dev + tests only).
 *
 * It replays the same event flow the real daemon emits (island events, task
 * snapshots, approval card, result card) so every island state is reachable
 * in a plain browser without the daemon, a key, or Windows.
 */
import type {
  AgentTask,
  ApprovalRequest,
  IslandEvent,
  ResultCard,
  TaskQueueItem,
} from "@agent-island/contracts";
import type { IslandTransport, ShellEvent, UiCommand } from "./transport.js";

export interface MockScenario {
  /** Whether the run pauses for an approval card at step 2. */
  approval: "none" | "send" | "uiAutomation";
  /** Step index (1-based) at which the task fails. 0 = never fail. */
  failAtStep: number;
  /** Step count. */
  steps: number;
}

export const defaultScenario: MockScenario = {
  approval: "none",
  failAtStep: 0,
  steps: 5,
};

interface RunState {
  taskId: string;
  objective: string;
  step: number;
  timer: ReturnType<typeof setTimeout> | null;
  approval: ApprovalRequest | null;
  cancelled: boolean;
  paused: boolean;
}

export class MockTransport implements IslandTransport {
  readonly mode = "mock" as const;
  private handlers = new Set<(e: ShellEvent) => void>();
  private scenario: MockScenario = { ...defaultScenario };
  private run: RunState | null = null;
  private queueItems: TaskQueueItem[] = [];

  constructor(scenario?: Partial<MockScenario>) {
    if (scenario) this.scenario = { ...this.scenario, ...scenario };
  }

  setScenario(s: Partial<MockScenario>): void {
    this.scenario = { ...this.scenario, ...s };
  }

  onEvent(handler: (e: ShellEvent) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  private emit(e: ShellEvent): void {
    for (const h of [...this.handlers]) h(e);
  }

  private island(event: IslandEvent): void {
    this.emit({ kind: "island", event });
  }

  private task(state: AgentTask["state"], extra?: Partial<AgentTask>): void {
    const r = this.run;
    if (!r) return;
    this.emit({
      kind: "task",
      task: {
        id: r.taskId,
        objective: r.objective,
        state,
        safeTitle: "Research task",
        sensitive: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        providerId: "mock",
        nodeRuns: [],
        ...extra,
      },
    });
  }

  send(cmd: UiCommand): void {
    switch (cmd.kind) {
      case "task.create":
        this.startRun(cmd.objective);
        break;
      case "task.cancel": {
        const r = this.run;
        if (r) {
          r.cancelled = true;
          if (r.timer) clearTimeout(r.timer);
          this.island({ taskId: r.taskId, state: "running", message: "Cancelling", privacy: "normal" });
          this.task("running", { activityLabel: "Cancelling" });
          setTimeout(() => {
            this.island({ taskId: r.taskId, state: "cancelled", message: "Cancelled", privacy: "normal" });
            this.task("cancelled");
            this.run = null;
          }, 200);
        }
        break;
      }
      case "task.pause": {
        const r = this.run;
        if (r) {
          r.paused = true;
          this.island({ taskId: r.taskId, state: "running", message: "Paused", privacy: "normal" });
          this.task("paused");
        }
        break;
      }
      case "task.resume": {
        const r = this.run;
        if (r) {
          r.paused = false;
          this.tick(r);
        }
        break;
      }
      case "task.retry": {
        // Tests and the gallery drive retries by creating a fresh task.
        break;
      }
      case "approval.decide": {
        const r = this.run;
        if (!r || !r.approval) return;
        const approval = r.approval;
        r.approval = null;
        if (cmd.choice === "reject") {
          r.cancelled = true;
          if (r.timer) clearTimeout(r.timer);
          this.island({ taskId: r.taskId, state: "cancelled", message: "Cancelled", privacy: "normal" });
          this.task("cancelled");
          this.run = null;
        } else {
          this.tick(r);
        }
        void approval;
        break;
      }
      case "settings.get":
        this.emit({
          kind: "settings",
          settings: {
            provider: { active: "mock", claudeCodeMode: false },
            appearance: { reduceMotion: "system", position: "topCenter", compactRedaction: true },
            voice: { pushToTalkHotkey: "Ctrl+Shift+Space", enabled: true },
            notifications: { onFailure: true, onApprovalNeeded: true, onImportantCompletion: false },
            privacy: { historyRetentionDays: 30, sendObjectiveToProvider: true },
          },
        });
        break;
      case "grants.list":
        this.emit({
          kind: "grants",
          grants: [
            {
              id: "grant_dev_folder",
              kind: "folderRead",
              subject: "C:/Users/you/Documents/AgentIslandDev",
              grantedAt: "2026-01-01T00:00:00Z",
              source: "onboarding",
              devOnly: true,
            },
          ],
        });
        break;
      case "history.list":
        this.emit({ kind: "history", tasks: [], cards: [] });
        break;
      case "diag.snapshot":
        this.emit({
          kind: "diag",
          report: {
            daemonVersion: "0.1.0 (mock)",
            nodeVersion: "24.x (mock)",
            uptimeMs: 120_000,
            dbPath: "(mock in-page simulation)",
            dbSizeBytes: 0,
            activeTasks: this.run ? 1 : 0,
            lastError: null,
            toolCount: 3,
          },
        });
        break;
      default:
        break;
    }
  }

  /* ------- scenario drivers used by the gallery and tests ------- */

  simulatePushToTalk(active: boolean): void {
    this.emit({ kind: "ptt", active });
  }

  simulateTranscript(text: string): void {
    this.emit({ kind: "transcript", text });
  }

  simulateQueue(length: number): void {
    this.queueItems = Array.from({ length }, (_, i) => ({
      taskId: `queued_${i + 1}`,
      safeTitle: "Background research",
      state: "queued" as const,
      isPrimary: false,
    }));
    this.emit({ kind: "queue", length, items: this.queueItems });
  }

  private startRun(objective: string): void {
    const taskId = `task_${Date.now().toString(36)}`;
    this.run = {
      taskId,
      objective,
      step: 0,
      timer: null,
      approval: null,
      cancelled: false,
      paused: false,
    };
    this.island({ taskId, state: "planning", message: "Planning", privacy: "normal" });
    this.task("planning", { activityLabel: "Planning your task" });
    setTimeout(() => {
      if (this.run?.taskId !== taskId || this.run.cancelled) return;
      this.island({
        taskId,
        state: "running",
        message: "Running research",
        privacy: "normal",
        progress: { completed: 0, total: this.scenario.steps },
      });
      this.task("running", {
        activityLabel: "Starting research",
        progress: { completed: 0, total: this.scenario.steps },
        nodeRuns: this.nodesForStep(0),
      });
      this.tick(this.run);
    }, 700);
  }

  /**
   * Step timeline mirrors the real daemon's scan → read → summarize flow,
   * so the live browser demo shows the same rich expanded panel as the
   * gallery cards (nodes advance with the run; progress is consistent with
   * the activity label).
   */
  private nodesForStep(step: number): AgentTask["nodeRuns"] {
    type NodeRun = NonNullable<AgentTask["nodeRuns"]>[number];
    const scan: NodeRun = { nodeId: "scan", state: "pending", title: "Scan granted folder" };
    const read: NodeRun = { nodeId: "research", state: "pending", title: "Read and rank notes" };
    const reduce: NodeRun = { nodeId: "reduce", state: "pending", title: "Summarize findings" };
    const nodes = [scan, read, reduce];
    if (step >= 1) {
      scan.state = "succeeded";
      scan.resultLabel = "12 files";
    }
    if (step >= 2) read.state = step >= this.scenario.steps ? "succeeded" : "running";
    if (step === 1) read.state = "running";
    if (step >= this.scenario.steps) {
      read.resultLabel = "3 relevant notes";
      reduce.state = "succeeded";
      reduce.resultLabel = "1 draft note";
    }
    return nodes;
  }

  private tick(r: RunState): void {
    if (r.cancelled || r.paused || r.approval) return;
    r.step += 1;
    const total = this.scenario.steps;

    if (this.scenario.failAtStep > 0 && r.step === this.scenario.failAtStep) {
      this.island({ taskId: r.taskId, state: "running", message: "A step failed", privacy: "normal", progress: { completed: r.step - 1, total } });
      this.task("running", { activityLabel: "Reading files", progress: { completed: r.step - 1, total }, nodeRuns: this.nodesForStep(r.step - 1) });
      setTimeout(() => {
        this.island({ taskId: r.taskId, state: "failed", message: "Provider unreachable", privacy: "normal" });
        this.task("failed", { failureReason: "Provider unreachable (mock scenario)" });
        this.run = null;
      }, 250);
      return;
    }

    if (this.scenario.approval !== "none" && r.step === 2) {
      const approval: ApprovalRequest = {
        id: `ap_${r.taskId}`,
        taskId: r.taskId,
        nodeId: "n_send",
        toolId: "demo.send",
        toolTitle: this.scenario.approval === "send" ? "Send message" : "Drive the browser",
        capability: this.scenario.approval === "send" ? "send" : "uiAutomation",
        summary:
          this.scenario.approval === "send"
            ? "Send the prepared message with your email account"
            : "Use the visible browser to complete a checkout form",
        target: this.scenario.approval === "send" ? "outlook.example.com (work account)" : "Microsoft Edge — example.com checkout",
        dataInvolved: "Message text drafted by the agent; recipient from your objective",
        consequence:
          this.scenario.approval === "send"
            ? "The message will be sent and cannot be unsent"
            : "The agent will move your mouse and type on screen",
        createdAt: new Date().toISOString(),
      };
      r.approval = approval;
      this.emit({ kind: "approval", approval });
      this.island({
        taskId: r.taskId,
        state: "awaitingApproval",
        message: "Approval needed",
        privacy: "normal",
      });
      this.task("awaitingApproval", { activityLabel: "Waiting for your approval", progress: { completed: r.step, total }, nodeRuns: this.nodesForStep(r.step) });
      return;
    }

    if (r.step >= total) {
      this.island({ taskId: r.taskId, state: "completing", message: "Preparing result", privacy: "normal", progress: { completed: total, total } });
      this.task("completing", { activityLabel: "Preparing your result", progress: { completed: total, total }, nodeRuns: this.nodesForStep(total) });
      setTimeout(() => {
        if (this.run?.taskId !== r.taskId) return;
        const resultText = `Found 3 relevant notes and summarized them into one draft. Files scanned: 12.`;
        // Result card first, then the completing→complete snapshots, so the
        // provider's taskComplete picks up the result text. Outputs describe
        // the artifacts only — the summary itself is card.text (no duplicate).
        const card: ResultCard = {
          taskId: r.taskId,
          title: "Research complete",
          text: resultText,
          outputs: [
            { id: "out2", kind: "note", text: "Draft note created", location: "Documents/AgentIslandDev/summary.md" },
          ],
          privacy: "normal",
          createdAt: new Date().toISOString(),
        };
        this.emit({ kind: "result", card });
        this.island({ taskId: r.taskId, state: "complete", message: "Done", privacy: "normal" });
        this.task("complete", { activityLabel: "Done", progress: { completed: total, total }, nodeRuns: this.nodesForStep(total) });
        this.run = null;
      }, 400);
      return;
    }

    this.island({
      taskId: r.taskId,
      state: "running",
      message: `Running research ${r.step}/${total}`,
      privacy: "normal",
      progress: { completed: r.step, total },
    });
    this.task("running", {
      activityLabel: `Reading files ${r.step}/${total}`,
      progress: { completed: r.step, total },
      nodeRuns: this.nodesForStep(r.step),
    });
    r.timer = setTimeout(() => this.tick(r), 650);
  }
}
