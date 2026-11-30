/**
 * Task engine — creates tasks, plans via the provider gateway, validates +
 * policy-checks the graph, executes it through the core scheduler, and
 * streams typed events to the shell.
 *
 * One task runs at a time (the primary); others queue. Approvals pause the
 * scheduler; every decision is audited and persisted.
 */
import {
  newId,
  type AgentTask,
  type ApprovalRequest,
  type AuditEvent,
  type AuditEventKind,
  type IslandEvent,
  type PermissionGrant,
  type ResultCard,
  type ToolManifest,
  type WorkflowGraph,
  AppSettings,
  hashPayload,
  redactAndClamp,
} from "@agent-island/contracts";
import { WorkflowScheduler, type SchedulerEventHandlers, validateWorkflow } from "@agent-island/core";
import type { Store } from "./store.js";
import type { ProviderAdapter } from "@agent-island/contracts";
import { toolRegistry } from "./tools/index.js";

export interface EngineEvents {
  /** Compact island event. */
  island(event: IslandEvent): void;
  /** Full task snapshot (expanded island + history). */
  task(task: AgentTask): void;
  /** Approval card. */
  approval(approval: ApprovalRequest): void;
  /** Approval settled (accepted or rejected). */
  approvalSettled(approvalId: string, accepted: boolean): void;
  /** Final result card. */
  result(card: ResultCard): void;
  /** Toast notification request (level: failure | approval | completion). */
  toast(level: "failure" | "approval" | "completion", title: string, body: string): void;
  /** Structured, redacted log line. */
  log(level: "debug" | "info" | "warn" | "error", message: string): void;
}

interface RunHandle {
  taskId: string;
  scheduler: WorkflowScheduler;
  objective: string;
  sensitive: boolean;
  safeTitle: string;
  createdAt: string;
  updatedAt: string;
  graph: WorkflowGraph | null;
  resolveApproval?: (choice: "allowOnce" | "alwaysAllowCapability" | "reject") => void;
}

export class TaskEngine {
  private readonly runs = new Map<string, RunHandle>();
  private readonly order: string[] = [];
  private primaryTaskId: string | null = null;
  private stopped = false;
  readonly tools: Map<string, ToolManifest>;

  constructor(
    private readonly store: Store,
    private readonly gateway: () => ProviderAdapter,
    private readonly events: EngineEvents,
    private readonly settings: () => AppSettings,
    private readonly devMode: boolean,
    dataDir: string,
  ) {
    this.tools = toolRegistry(dataDir);
  }

  /* ---------------- audit + persistence helpers ---------------- */

  private audit(kind: AuditEventKind, summary: string, extra?: Partial<AuditEvent>): void {
    const event: AuditEvent = {
      id: newId("audit"),
      ts: new Date().toISOString(),
      kind,
      summary: redactAndClamp(summary),
      ...extra,
    };
    this.store.appendAudit(event);
  }

  private emitIsland(taskId: string, state: IslandEvent["state"], message: string, privacy: IslandEvent["privacy"] = "normal", progress?: { completed: number; total: number }): void {
    this.events.island({
      taskId,
      state,
      message: redactAndClamp(message, 140),
      privacy,
      ...(progress ? { progress } : {}),
    });
  }

  private snapshotTask(run: RunHandle, state: AgentTask["state"], extra?: Partial<AgentTask>): AgentTask {
    const nodeRuns = (run.scheduler?.nodeRuns ?? []).map((r) => {
      const node = run.graph?.nodes.find((n) => n.id === r.nodeId);
      return {
        nodeId: r.nodeId,
        state: r.state,
        title: node?.title ?? r.nodeId,
        resultLabel: r.resultLabel,
      };
    });
    const toolNodes = nodeRuns.filter((n) => run.graph?.nodes.find((g) => g.id === n.nodeId)?.kind === "tool");
    const succeeded = toolNodes.filter((n) => n.state === "succeeded").length;
    const task: AgentTask = {
      id: run.taskId,
      objective: run.sensitive ? run.safeTitle : run.objective,
      state,
      safeTitle: run.safeTitle,
      sensitive: run.sensitive,
      createdAt: run.createdAt,
      updatedAt: new Date().toISOString(),
      providerId: this.gateway().id,
      nodeRuns,
      progress: toolNodes.length > 0 ? { completed: succeeded, total: toolNodes.length } : undefined,
      ...extra,
    };
    this.store.upsertTask(task, run.graph ? JSON.stringify(run.graph) : undefined);
    this.events.task(task);
    return task;
  }

  /* ---------------- task lifecycle ---------------- */

  async createTask(objective: string, origin: string, sensitive: boolean): Promise<string> {
    const taskId = newId("task");
    this.audit("task.created", `Task created from ${origin}: ${redactAndClamp(objective, 100)}`, { taskId });
    const run: RunHandle = {
      taskId,
      scheduler: null as unknown as WorkflowScheduler,
      objective,
      sensitive,
      safeTitle: objective.length > 0 ? objective.split("\n")[0]!.slice(0, 80) : "Task",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      graph: null,
    };
    run.safeTitle = run.sensitive ? "Private task" : run.safeTitle;
    this.runs.set(taskId, run);
    this.order.push(taskId);
    this.store.upsertTask(
      {
        id: taskId,
        objective: sensitive ? run.safeTitle : objective,
        state: "queued",
        safeTitle: run.safeTitle,
        sensitive,
        createdAt: run.createdAt,
        updatedAt: run.updatedAt,
        providerId: this.gateway().id,
        nodeRuns: [],
      },
      undefined,
    );

    if (this.primaryTaskId === null) {
      this.primaryTaskId = taskId;
      void this.startRun(run);
    } else {
      // Queued: glanceable queue count only.
      this.emitIsland(taskId, "planning", "Queued behind the current task");
    }
    return taskId;
  }

  private async startRun(run: RunHandle): Promise<void> {
    if (this.stopped) return;
    const provider = this.gateway();
    try {
      this.snapshotTask(run, "planning", { activityLabel: "Planning your task" });
      this.emitIsland(run.taskId, "planning", "Planning");

      const request = {
        taskId: run.taskId,
        objective: run.sensitive && !this.settings().privacy.sendObjectiveToProvider
          ? run.safeTitle
          : run.objective,
        context: {
          grantedFolders: this.store.listGrants().filter((g) => g.kind === "folderRead" && (!g.devOnly || this.devMode)).map((g) => g.subject),
          tools: [...this.tools.values()].map((t) => t.info),
          locale: "en-US",
        },
      };

      let graph: WorkflowGraph | null = null;
      for await (const ev of provider.createWorkflow(request)) {
        if (ev.kind === "status") {
          this.snapshotTask(run, "planning", { activityLabel: ev.message });
          this.emitIsland(run.taskId, "planning", ev.message);
        } else if (ev.kind === "plan") {
          graph = ev.graph;
          // Sensitive tasks keep the private title; provider titles must
          // never leak objective content for them.
          if (!run.sensitive) run.safeTitle = ev.safeTitle;
        } else if (ev.kind === "error") {
          throw new Error(`${ev.code}: ${ev.message}`);
        }
      }
      if (!graph) throw new Error("provider returned no workflow plan");

      // Validate against the registry BEFORE any policy/execution.
      const registryInfo = new Map([...this.tools.entries()].map(([id, t]) => [id, t.info]));
      const validation = validateWorkflow(
        { planId: graph.planId, nodes: graph.nodes },
        registryInfo,
      );
      if (!validation.ok) {
        this.audit("workflow.rejected", `Workflow rejected: ${validation.issues.map((i) => i.code).join(", ")}`, { taskId: run.taskId });
        this.snapshotTask(run, "failed", { failureReason: "The plan was invalid and was not executed" });
        this.emitIsland(run.taskId, "failed", "The plan was invalid");
        this.toastFailure("Task failed", "The agent produced an invalid plan; nothing was executed.");
        this.finishRun(run.taskId);
        return;
      }
      run.graph = graph;
      this.audit("workflow.validated", `Workflow accepted (${graph.nodes.length} nodes)`, { taskId: run.taskId });

      // Deep-validate every tool input against its Zod schema.
      for (const node of graph.nodes) {
        if (node.kind !== "tool") continue;
        const manifest = this.tools.get(node.toolId!);
        if (!manifest) throw new Error(`unregistered tool ${node.toolId}`);
        manifest.inputSchema.parse(node.input ?? {});
      }

      const scheduler = new WorkflowScheduler({
        graph,
        taskId: run.taskId,
        manifests: this.tools,
        grants: this.currentGrants(),
        reducers: this.reducers(),
        devMode: this.devMode,
        handlers: this.handlersFor(run),
      });
      run.scheduler = scheduler;
      this.snapshotTask(run, "running");
      this.emitIsland(run.taskId, "running", "Running", "normal", {
        completed: 0,
        total: graph.nodes.filter((n) => n.kind === "tool").length,
      });

      const result = await scheduler.run();
      if (result.status === "succeeded") {
        this.snapshotTask(run, "completing", { activityLabel: "Preparing result" });
        this.emitIsland(run.taskId, "completing", "Preparing result");
        const summary = await provider.summarize({
          objective: run.objective,
          results: scheduler.nodeRuns
            .filter((r) => r.state === "succeeded")
            .map((r) => ({ nodeId: r.nodeId, title: r.resultLabel ?? r.nodeId, label: r.resultLabel ?? "" })),
        });
        const text = result.output?.text ?? summary.message;
        const card: ResultCard = {
          taskId: run.taskId,
          title: run.sensitive ? "Private task complete" : (result.output?.label ?? summary.safeTitle),
          text: redactAndClamp(text, 2000),
          outputs: [
            {
              id: newId("out"),
              kind: "summary",
              text: redactAndClamp(text, 2000),
            },
          ],
          privacy: run.sensitive ? "redacted" : "normal",
          createdAt: new Date().toISOString(),
        };
        this.store.saveResult(card);
        this.events.result(card);
        this.snapshotTask(run, "complete");
        this.emitIsland(run.taskId, "complete", run.sensitive ? "Done" : summary.message, run.sensitive ? "redacted" : "normal");
      } else if (result.status === "cancelled") {
        this.snapshotTask(run, "cancelled", { failureReason: result.failureReason });
        this.emitIsland(run.taskId, "cancelled", "Cancelled");
      } else {
        const reason = result.failureReason ?? "task failed";
        this.snapshotTask(run, "failed", { failureReason: reason });
        this.emitIsland(run.taskId, "failed", reason);
        this.toastFailure("Task failed", redactAndClamp(reason, 200));
      }
    } catch (err) {
      const reason = redactAndClamp((err as Error).message ?? "task failed", 200);
      this.audit("provider.error", `Provider/engine error: ${reason}`, { taskId: run.taskId });
      this.snapshotTask(run, "failed", { failureReason: reason });
      this.emitIsland(run.taskId, "failed", reason);
      this.toastFailure("Task failed", reason);
    } finally {
      this.finishRun(run.taskId);
    }
  }

  private finishRun(taskId: string): void {
    this.runs.delete(taskId);
    const idx = this.order.indexOf(taskId);
    if (idx >= 0) this.order.splice(idx, 1);
    if (this.primaryTaskId === taskId) {
      this.primaryTaskId = this.order[0] ?? null;
      const next = this.primaryTaskId ? this.runs.get(this.primaryTaskId) : null;
      if (next) void this.startRun(next);
    }
  }

  private toastFailure(title: string, body: string): void {
    if (this.settings().notifications.onFailure) {
      this.events.toast("failure", title, body);
    }
  }

  /* ---------------- scheduler event handlers ---------------- */

  private handlersFor(run: RunHandle): SchedulerEventHandlers {
    const engine = this;
    return {
      audit(kind, summary, detail, hashes) {
        engine.audit(kind, summary, {
          taskId: run.taskId,
          ...(detail ? { detail } : {}),
          ...(hashes?.input !== undefined ? { inputHash: hashPayload(hashes.input) } : {}),
          ...(hashes?.output !== undefined ? { outputHash: hashPayload(hashes.output) } : {}),
        });
        engine.events.log("info", summary);
      },
      progress(completed, total, label) {
        engine.snapshotTask(run, "running", { activityLabel: label ?? undefined });
        engine.emitIsland(run.taskId, "running", label ? `${label} (${completed}/${total})` : `Working ${completed}/${total}`, "normal", { completed, total });
      },
      requestApproval(spec) {
        const approval: ApprovalRequest = {
          id: newId("ap"),
          taskId: run.taskId,
          nodeId: spec.nodeId,
          toolId: spec.toolId,
          toolTitle: spec.toolTitle,
          capability: spec.capability,
          summary: spec.summary,
          target: spec.target,
          dataInvolved: spec.dataInvolved,
          consequence: spec.consequence,
          createdAt: new Date().toISOString(),
        };
        engine.store.saveApproval(approval);
        engine.snapshotTask(run, "awaitingApproval", { activityLabel: "Waiting for your approval" });
        engine.events.approval(approval);
        engine.emitIsland(run.taskId, "awaitingApproval", "Approval needed");
        if (engine.settings().notifications.onApprovalNeeded) {
          engine.events.toast("approval", "Approval needed", spec.summary);
        }
        return new Promise((resolve) => {
          run.resolveApproval = resolve;
        });
      },
      grantCreated(grant) {
        engine.store.saveGrant(grant);
        engine.audit("grant.created", `Capability grant saved for ${grant.subject}`);
      },
    };
  }

  /** Local reduce strategies for the graph's reduce nodes. */
  private reducers(): Map<string, (inputs: unknown[], ctx: { taskId: string }) => { label: string; text: string }> {
    const summarize = (inputs: unknown[]): { label: string; text: string } => {
      const labels = inputs
        .map((i) => (i as { label?: string }).label)
        .filter((l): l is string => typeof l === "string" && l.length > 0);
      const research = inputs.find((i) => Array.isArray((i as { findings?: unknown }).findings)) as
        | { findings?: Array<{ title?: string; text?: string }> }
        | undefined;
      const findingsText = research?.findings?.map((f) => `${f.title}: ${f.text}`).join("\n") ?? "";
      const text = [
        labels.length > 0 ? `Steps completed: ${labels.join("; ")}.` : "",
        findingsText ? `Findings:\n${findingsText}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");
      return { label: "Summary ready", text: redactAndClamp(text || "Task finished", 2000) };
    };
    const map = new Map<string, (inputs: unknown[], ctx: { taskId: string }) => { label: string; text: string }>();
    map.set("summarize", summarize);
    map.set("compare", (inputs) => ({ label: "Comparison ready", text: summarize(inputs).text }));
    map.set("draft", (inputs) => ({ label: "Draft ready", text: summarize(inputs).text }));
    return map;
  }

  private currentGrants(): PermissionGrant[] {
    const grants = this.store.listGrants();
    if (this.devMode && !grants.some((g) => g.kind === "folderRead")) {
      return grants; // dev folder grant is created by main.ts at startup
    }
    return grants;
  }

  /* ---------------- control surface ---------------- */

  async decideApproval(approvalId: string, choice: "allowOnce" | "alwaysAllowCapability" | "reject"): Promise<void> {
    const run = [...this.runs.values()].find((r) => r.resolveApproval);
    this.audit("approval.decided", `Approval ${approvalId}: ${choice}`);
    this.events.approvalSettled(approvalId, choice !== "reject");
    run?.resolveApproval?.(choice);
  }

  pauseTask(taskId: string): boolean {
    const run = this.runs.get(taskId);
    if (!run?.scheduler) return false;
    run.scheduler.pause();
    this.snapshotTask(run, "paused");
    this.emitIsland(taskId, "running", "Paused");
    return true;
  }

  resumeTask(taskId: string): boolean {
    const run = this.runs.get(taskId);
    if (!run?.scheduler) return false;
    run.scheduler.resume();
    this.snapshotTask(run, "running");
    return true;
  }

  pauseAll(): number {
    let n = 0;
    for (const run of this.runs.values()) {
      if (run.scheduler && this.pauseTask(run.taskId)) n++;
    }
    return n;
  }

  resumeAll(): number {
    let n = 0;
    for (const run of this.runs.values()) {
      if (run.scheduler && this.resumeTask(run.taskId)) n++;
    }
    return n;
  }

  cancelTask(taskId: string): boolean {
    const run = this.runs.get(taskId);
    if (!run) return false;
    if (run.scheduler) {
      run.scheduler.cancel("user cancelled");
    } else {
      // Not started yet: settle directly.
      this.snapshotTask(run, "cancelled");
      this.emitIsland(taskId, "cancelled", "Cancelled");
      this.finishRun(taskId);
    }
    return true;
  }

  retryTask(taskId: string): Promise<string | null> {
    const stored = this.store.getTask(taskId);
    if (!stored || !["failed", "cancelled"].includes(stored.state)) return Promise.resolve(null);
    return this.createTask(stored.objective, "retry", stored.sensitive);
  }

  queueLength(): number {
    return Math.max(0, this.order.length - 1);
  }

  activeTasks(): number {
    return this.runs.size;
  }

  /** Startup recovery: interrupted tasks are cancelled unless fully resumable
   * (all tool nodes read + idempotent), in which case they re-run. */
  recoverInterrupted(): { cancelled: number; resumed: number } {
    const interrupted = this.store.interruptedTasks();
    let cancelled = 0;
    let resumed = 0;
    for (const t of interrupted) {
      let graph: WorkflowGraph | null = null;
      try {
        graph = t.planJson ? (JSON.parse(t.planJson) as WorkflowGraph) : null;
      } catch {
        graph = null;
      }
      const resumable =
        graph !== null &&
        graph.nodes
          .filter((n) => n.kind === "tool")
          .every((n) => {
            const m = this.tools.get(n.toolId ?? "");
            return m !== undefined && m.info.capability === "read" && m.info.idempotency === "idempotent";
          });
      if (resumable && graph) {
        this.audit("task.recovered", `Re-running interrupted read-only task`, { taskId: t.id });
        const run: RunHandle = {
          taskId: t.id,
          scheduler: null as unknown as WorkflowScheduler,
          objective: t.objective,
          sensitive: t.sensitive,
          safeTitle: t.safeTitle,
          createdAt: t.createdAt,
          updatedAt: new Date().toISOString(),
          graph,
        };
        this.runs.set(t.id, run);
        this.order.push(t.id);
        resumed++;
        if (this.primaryTaskId === null) {
          this.primaryTaskId = t.id;
          void this.startRun(run);
        }
      } else {
        this.audit("task.recovered", `Interrupted task cancelled safely (not resumable)`, { taskId: t.id });
        this.store.upsertTask(
          {
            ...t,
            state: "cancelled",
            updatedAt: new Date().toISOString(),
          },
          t.planJson,
        );
        cancelled++;
      }
    }
    return { cancelled, resumed };
  }

  /** Stop scheduling new work (used on shutdown). */
  stop(): void {
    this.stopped = true;
    for (const run of this.runs.values()) {
      run.scheduler?.cancel("daemon shutdown");
    }
  }
}
