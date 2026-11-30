/**
 * Workflow scheduler — executes a validated, policy-checked DAG of tool
 * nodes with parallel independent reads, approval gates, timeouts, retries,
 * cancellation propagation, pause/resume, and structured audit output.
 *
 * Guarantees:
 *  - A node never starts before its dependencies succeed.
 *  - `parallelRead` nodes in the same wave run concurrently; exclusive and
 *    scopedWrite nodes serialize.
 *  - High-risk capabilities cannot bypass approval: the policy decision is
 *    re-checked immediately before execution (TOCTOU-safe), and `uiAutomation`
 *    always needs a fresh approval.
 *  - Cancellation is cooperative (AbortSignal) and audited.
 *  - Every tool result passes the tool's output schema before it is used.
 */
import {
  type AuditEventKind,
  type NodeRunState,
  type PolicyDecisionRecord,
  type ToolContext,
  type ToolManifest,
  type WorkflowGraph,
} from "@agent-island/contracts";
import { hashPayload, redactAndClamp, redactObject } from "@agent-island/contracts";
import { computeRecoveryPlan } from "./validate.js";
import { decideNode, evaluateGraph, grantFromApproval } from "./policy.js";

export class ToolNodeError extends Error {
  constructor(
    message: string,
    readonly code: "timeout" | "cancelled" | "denied" | "invalidOutput" | "toolError" | "approvalRejected",
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "ToolNodeError";
  }
}

export interface SchedulerEventHandlers {
  audit(kind: AuditEventKind, summary: string, detail?: Record<string, unknown>, hashes?: { input?: unknown; output?: unknown }): void;
  /** Compact island progress: completed tool nodes / total tool nodes. */
  progress(completed: number, total: number, activityLabel?: string): void;
  /** Emit an approval card and resolve with the user's choice. */
  requestApproval(approval: {
    taskId: string;
    nodeId: string;
    toolId: string;
    toolTitle: string;
    capability: ToolManifest["info"]["capability"];
    summary: string;
    target: string;
    dataInvolved: string;
    consequence: string;
  }): Promise<"allowOnce" | "alwaysAllowCapability" | "reject">;
  /** Persist an always-allow grant created from an approval decision. */
  grantCreated(grant: ReturnType<typeof grantFromApproval>): void;
}

export interface SchedulerOptions {
  graph: WorkflowGraph;
  taskId: string;
  manifests: ReadonlyMap<string, ToolManifest>;
  grants: readonly import("@agent-island/contracts").PermissionGrant[];
  reducers: ReadonlyMap<string, (inputs: unknown[], ctx: { taskId: string }) => { label: string; text: string }>;
  devMode: boolean;
  handlers: SchedulerEventHandlers;
  clock?: () => number;
  delay?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export type SchedulerStatus = "succeeded" | "failed" | "cancelled";

export interface SchedulerResult {
  status: SchedulerStatus;
  nodeRuns: NodeRunState[];
  /** Final reduced output (from the terminal reduce node), when present. */
  output?: { label: string; text: string };
  failureReason?: string;
}

const DEFAULT_DELAY = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new ToolNodeError("aborted during backoff", "cancelled", false));
      },
      { once: true },
    );
  });

export class WorkflowScheduler {
  private readonly graph: WorkflowGraph;
  private readonly taskId: string;
  private readonly manifests: ReadonlyMap<string, ToolManifest>;
  private readonly reducers: NonNullable<SchedulerOptions["reducers"]>;
  private readonly devMode: boolean;
  private readonly handlers: SchedulerEventHandlers;
  private readonly clock: () => number;
  private readonly delay: (ms: number, signal?: AbortSignal) => Promise<void>;

  private readonly runs = new Map<string, NodeRunState>();
  private readonly results = new Map<string, unknown>();
  private readonly decisions = new Map<string, PolicyDecisionRecord>();
  private readonly abort = new AbortController();
  private paused = false;
  private cancelled = false;
  private resumeWaiters: Array<() => void> = [];

  constructor(private readonly options: SchedulerOptions) {
    this.graph = options.graph;
    this.taskId = options.taskId;
    this.manifests = options.manifests;
    this.reducers = options.reducers;
    this.devMode = options.devMode;
    this.handlers = options.handlers;
    this.clock = options.clock ?? (() => Date.now());
    this.delay = options.delay ?? DEFAULT_DELAY;
    for (const node of this.graph.nodes) {
      this.runs.set(node.id, { nodeId: node.id, state: "pending", attempts: 0 });
    }
  }

  /* ---------------- control surface ---------------- */

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
    const waiters = this.resumeWaiters.splice(0);
    for (const w of waiters) w();
  }

  cancel(reason = "cancelled by user"): void {
    this.cancelled = true;
    this.abort.abort(reason);
    this.resume(); // unblock pause waits so they observe cancellation
  }

  /** Pre-computed policy decisions (set by the daemon before run). */
  setPolicyDecisions(decisions: PolicyDecisionRecord[]): void {
    for (const d of decisions) this.decisions.set(d.nodeId, d);
  }

  get nodeRuns(): NodeRunState[] {
    return [...this.runs.values()];
  }

  /** Crash recovery: apply a recovery plan to initial node states. */
  applyRecoveryPlan(registry: ReadonlyMap<string, ToolManifest>): void {
    const plan = computeRecoveryPlan(
      this.graph.nodes.map((n) => ({ id: n.id, toolId: n.toolId })),
      [...this.runs.values()].map((r) => ({ nodeId: r.nodeId, state: r.state })),
      new Map([...registry.entries()].map(([id, m]) => [id, m.info])),
    );
    for (const [nodeId, action] of plan) {
      const run = this.runs.get(nodeId);
      if (!run) continue;
      if (action === "cancel") {
        run.state = "cancelled";
        this.handlers.audit("node.cancelled", `Interrupted node "${nodeId}" will not resume (not idempotent read)`, { nodeId });
      } else if (run.state === "running" || run.state === "ready") {
        run.state = "pending"; // safe read node: re-run
        this.handlers.audit("task.recovered", `Resumable read node "${nodeId}" will re-run after restart`, { nodeId });
      }
    }
  }

  /* ---------------- main loop ---------------- */

  async run(): Promise<SchedulerResult> {
    this.handlers.audit("workflow.validated", "Workflow accepted by policy engine", {
      planId: this.graph.planId,
      nodes: this.graph.nodes.length,
    });

    // Re-evaluate policy with current grants unless pre-set decisions exist.
    const fresh = evaluateGraph(
      { nodes: this.graph.nodes.map((n) => ({ id: n.id, toolId: n.toolId })) },
      new Map([...this.manifests.entries()].map(([id, m]) => [id, m.info])),
      this.options.grants,
      { devMode: this.devMode },
    );
    for (const d of fresh) if (!this.decisions.has(d.nodeId)) this.decisions.set(d.nodeId, d);

    const total = this.graph.nodes.filter((n) => n.kind === "tool").length;
    let completed = 0;

    // Terminal reduce node (no dependents, kind=reduce).
    const dependents = new Map<string, number>();
    for (const node of this.graph.nodes) {
      for (const dep of node.dependsOn ?? []) dependents.set(dep, (dependents.get(dep) ?? 0) + 1);
    }

    try {
      while (true) {
        if (this.cancelled) throw new ToolNodeError("task cancelled", "cancelled", false);

        const ready = this.readyNodes();
        if (ready.length === 0) {
          if (this.allSettled()) break;
          // All remaining nodes are gated on approvals decided earlier as reject
          // → they were marked cancelled/skipped; settle loop guard:
          if (this.blockedByUnsettleable()) break;
          await this.waitForResume(25);
          continue;
        }

        // Freeze scheduling while an approval is pending or paused.
        if (this.paused) {
          await this.waitForResume(40);
          continue;
        }

        const reads = ready.filter((n) => {
          const m = n.toolId ? this.manifests.get(n.toolId) : undefined;
          return n.kind === "reduce" || m?.info.concurrency === "parallelRead";
        });
        const exclusive = ready.filter((n) => !reads.includes(n));

        // Independent read-only steps run concurrently.
        if (reads.length > 1) {
          this.handlers.audit("node.scheduled", `${reads.length} independent read steps scheduled in parallel`, {
            nodes: reads.map((n) => n.id),
          });
        }
        const wave: Array<Promise<void>> = reads.map((n) =>
          this.runNode(n).then((r) => {
            if (r === "succeeded") {
              completed += 1;
              this.handlers.progress(completed, total, this.activityLabel(n));
            }
          }),
        );
        // Exclusive / scopedWrite nodes serialize, after the read wave.
        await Promise.all(wave);
        for (const node of exclusive) {
          await this.runNode(node).then((r) => {
            if (r === "succeeded") {
              completed += 1;
              this.handlers.progress(completed, total, this.activityLabel(node));
            }
          });
        }
      }
    } catch (err) {
      const e = err as ToolNodeError;
      if (e?.code === "cancelled" || e?.code === "approvalRejected" || this.cancelled) {
        this.markAllUnsettled("cancelled");
        const reason =
          e?.code === "approvalRejected"
            ? "Cancelled — a required step was rejected"
            : "Cancelled";
        return this.finish("cancelled", undefined, reason);
      }
      const reason = redactAndClamp(e?.message ?? "workflow failed");
      this.markAllUnsettled("skipped");
      return this.finish("failed", undefined, reason);
    }

    const failed = [...this.runs.values()].some((r) => r.state === "failed");
    const rejected = [...this.runs.values()].some((r) => r.state === "cancelled");
    if (failed || rejected) {
      const failedRun = [...this.runs.values()].find((r) => r.state === "failed");
      const cancelledRun = [...this.runs.values()].find((r) => r.state === "cancelled");
      const reason =
        failedRun?.errorSummary ??
        (rejected ? "a required step was rejected and the task was cancelled" : "workflow did not complete");
      return this.finish(failed ? "failed" : "cancelled", undefined, redactAndClamp(reason));
    }

    // Produce the final output from the terminal reduce node (if any).
    const terminal = this.graph.nodes.find(
      (n) => n.kind === "reduce" && (dependents.get(n.id) ?? 0) === 0,
    );
    let output: { label: string; text: string } | undefined;
    if (terminal) {
      const inputs = (terminal.dependsOn ?? []).map((d) => this.results.get(d)).filter((v) => v !== undefined);
      const reducer = this.reducers.get(terminal.reduceStrategy ?? "summarize");
      if (reducer) {
        output = reducer(inputs, { taskId: this.taskId });
      }
    }
    return this.finish("succeeded", output);
  }

  /* ---------------- node execution ---------------- */

  private async runNode(node: WorkflowGraph["nodes"][number]): Promise<"succeeded" | "settled"> {
    const run = this.runs.get(node.id)!;
    if (run.state !== "pending") return "settled";

    // Cancellation / policy re-check immediately before execution.
    if (this.cancelled) {
      run.state = "cancelled";
      return "settled";
    }
    if (node.kind === "tool") {
      const manifest = node.toolId ? this.manifests.get(node.toolId) : undefined;
      if (!manifest) {
        // Defense in depth: unregistered tools are policy denials.
        this.handlers.audit("node.failed", `Step "${node.id}" denied by policy: unregistered tool`, { nodeId: node.id });
        throw new ToolNodeError(`Policy denied node "${node.id}": unregistered tool`, "denied", false);
      }
      // The fresh evaluation is authoritative: a stored decision may never
      // loosen a requirement (models and stale state cannot bypass approval).
      const fresh = decideNode(
        { node: { id: node.id, toolId: node.toolId }, manifest: manifest.info, grants: this.options.grants, devMode: this.devMode },
      );
      const effective = fresh;

      if (effective.decision === "deny") {
        run.state = "failed";
        run.errorSummary = `policy denied: ${effective.reason}`;
        this.handlers.audit("node.failed", `Step "${node.id}" denied by policy: ${effective.reason}`, { nodeId: node.id });
        throw new ToolNodeError(`Policy denied node "${node.id}": ${effective.reason}`, "denied", false);
      }
      if (effective.decision === "requireApproval") {
        run.state = "awaitingApproval";
        const choice = await this.requestApprovalForNode(node, manifest, effective);
        if (choice === "reject") {
          run.state = "cancelled";
          run.errorSummary = "rejected by user";
          this.handlers.audit("approval.decided", `Step "${node.id}" rejected by user — cancelling task`, { nodeId: node.id });
          throw new ToolNodeError(`Approval rejected for node "${node.id}"`, "approvalRejected", false);
        }
        if (choice === "alwaysAllowCapability") {
          const grant = grantFromApproval({ toolId: manifest.info.id, capability: manifest.info.capability, now: new Date(this.clock()).toISOString() });
          this.handlers.grantCreated(grant);
          this.handlers.audit("grant.created", `Capability "${manifest.info.capability}" for "${manifest.info.id}" pre-approved`, { toolId: manifest.info.id });
        }
        run.state = "pending";
        this.handlers.audit("approval.decided", `Step "${node.id}" approved (${choice})`, { nodeId: node.id });
      }
    }

    // Execute with timeout + retries.
    const toolNode = node;
    const manifest = toolNode.toolId ? this.manifests.get(toolNode.toolId) : undefined;
    const maxAttempts =
      manifest?.info.retryPolicy.maxAttempts ?? 1;
    const backoff = manifest?.info.retryPolicy.backoffMs ?? 0;
    const deadlineMs = manifest?.info.timeoutMs ?? 10_000;

    run.attempts = 0;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (this.cancelled) {
        run.state = "cancelled";
        return "settled";
      }
      run.attempts = attempt;
      run.state = "running";
      run.startedAt = new Date(this.clock()).toISOString();
      this.handlers.audit("node.started", `Step "${node.id}" started${attempt > 1 ? ` (attempt ${attempt})` : ""}`, { nodeId: node.id });

      try {
        let result: unknown;
        if (node.kind === "reduce") {
          const reducer = this.reducers.get(node.reduceStrategy ?? "summarize");
          if (!reducer) throw new ToolNodeError(`no reducer for strategy "${node.reduceStrategy}"`, "toolError", false);
          const inputs = (node.dependsOn ?? []).map((d) => this.results.get(d)).filter((v) => v !== undefined);
          const out = reducer(inputs, { taskId: this.taskId });
          result = out;
          this.results.set(node.id, out);
          run.state = "succeeded";
          run.resultLabel = out.label;
        } else if (manifest) {
          const parsedInput = manifest.inputSchema.parse(toolNode.input ?? {});
          const ctx: ToolContext = {
            taskId: this.taskId,
            nodeId: node.id,
            grants: (this.options.grants as readonly import("@agent-island/contracts").PermissionGrant[]).filter(
              (g) => !g.devOnly || this.devMode,
            ),
            signal: this.abort.signal,
            deadline: this.clock() + deadlineMs,
            audit: { emit: (kind: string, summary: string, detail?: Record<string, unknown>) =>
              this.handlers.audit("tool.result", redactAndClamp(summary), detail ? (redactObject(detail) as Record<string, unknown>) : undefined) },
          };
          const raw = await withTimeout(
            manifest.execute(ctx, parsedInput),
            deadlineMs,
            this.abort.signal,
            `Step "${node.id}" timed out after ${deadlineMs} ms`,
          );
          result = manifest.outputSchema.parse(raw);
          this.results.set(node.id, result);
          run.state = "succeeded";
          run.resultLabel = describeResult(result);
          run.finishedAt = new Date(this.clock()).toISOString();
        }
        this.handlers.audit(
          "node.completed",
          `Step "${node.id}" completed: ${run.resultLabel ?? "ok"}`,
          { nodeId: node.id },
          { input: toolNode.input, output: result },
        );
        return "succeeded";
      } catch (err) {
        const e = err as ToolNodeError & { code?: string };
        if (this.cancelled || e?.code === "cancelled") {
          run.state = "cancelled";
          this.handlers.audit("node.cancelled", `Step "${node.id}" cancelled`, { nodeId: node.id });
          throw new ToolNodeError("task cancelled", "cancelled", false);
        }
        const timeout = e?.code === "timeout";
        const retryable = !(e instanceof ToolNodeError ? !e.retryable : false) && !String(e?.name).includes("Parse");
        if (timeout) this.handlers.audit("node.timeout", `Step "${node.id}" timed out`, { nodeId: node.id });
        if (attempt < maxAttempts && retryable) {
          this.handlers.audit("node.retry", `Step "${node.id}" failed, retrying (${attempt}/${maxAttempts})`, { nodeId: node.id });
          await this.delay(backoff, this.abort.signal).catch(() => undefined);
          continue;
        }
        run.state = "failed";
        run.errorSummary = redactAndClamp(e?.message ?? "unknown error");
        run.finishedAt = new Date(this.clock()).toISOString();
        this.handlers.audit("node.failed", `Step "${node.id}" failed: ${run.errorSummary}`, { nodeId: node.id });
        throw new ToolNodeError(run.errorSummary, timeout ? "timeout" : "toolError", false);
      }
    }
    return "settled"; // unreachable
  }

  private async requestApprovalForNode(
    node: WorkflowGraph["nodes"][number],
    manifest: ToolManifest,
    decision: PolicyDecisionRecord,
  ): Promise<"allowOnce" | "alwaysAllowCapability" | "reject"> {
    const input = (node as { input?: unknown }).input;
    const copy =
      manifest.approvalCopy?.(input) ??
      {
        target: "this machine",
        dataInvolved: "the step's inputs",
        consequence: `the tool "${manifest.info.title}" will run`,
      };
    this.handlers.audit("approval.requested", `Approval requested for "${node.id}" (${manifest.info.capability})`, { nodeId: node.id });
    // Cancellation must also unfreeze an approval: race the decision against
    // the abort signal so cancel() can never deadlock on a pending card.
    const decisionPromise = this.handlers.requestApproval({
      taskId: this.taskId,
      nodeId: node.id,
      toolId: manifest.info.id,
      toolTitle: manifest.info.title,
      capability: manifest.info.capability,
      summary: `${manifest.info.title} — ${decision.reason}`,
      target: copy.target,
      dataInvolved: copy.dataInvolved,
      consequence: copy.consequence,
    });
    return await Promise.race([
      decisionPromise,
      new Promise<never>((_, reject) => {
        this.abort.signal.addEventListener(
          "abort",
          () => reject(new ToolNodeError("cancelled while awaiting approval", "cancelled", false)),
          { once: true },
        );
      }),
    ]);
  }

  /* ---------------- helpers ---------------- */

  private activityLabel(node: WorkflowGraph["nodes"][number]): string | undefined {
    if (node.kind === "reduce") return "Preparing result";
    const m = node.toolId ? this.manifests.get(node.toolId) : undefined;
    return m?.info.title;
  }

  private readyNodes(): WorkflowGraph["nodes"] {
    return this.graph.nodes.filter((node) => {
      const run = this.runs.get(node.id)!;
      if (run.state !== "pending") return false;
      return (node.dependsOn ?? []).every((dep) => {
        const depRun = this.runs.get(dep);
        return depRun && (depRun.state === "succeeded" || depRun.state === "skipped");
      });
    });
  }

  private allSettled(): boolean {
    return [...this.runs.values()].every((r) =>
      ["succeeded", "failed", "skipped", "cancelled"].includes(r.state),
    );
  }

  private blockedByUnsettleable(): boolean {
    // Nodes whose dependencies were cancelled/skipped can never run.
    for (const node of this.graph.nodes) {
      const run = this.runs.get(node.id)!;
      if (run.state !== "pending") continue;
      const blocked = (node.dependsOn ?? []).some((dep) => {
        const depRun = this.runs.get(dep);
        return depRun && (depRun.state === "cancelled" || depRun.state === "failed");
      });
      if (blocked) {
        run.state = "skipped";
        this.handlers.audit("node.cancelled", `Step "${node.id}" skipped: prerequisite did not succeed`, { nodeId: node.id });
      }
    }
    return this.allSettled();
  }

  private markAllUnsettled(state: "cancelled" | "skipped"): void {
    for (const run of this.runs.values()) {
      if (!["succeeded", "failed", "skipped", "cancelled"].includes(run.state)) {
        run.state = state;
      }
    }
  }

  private finish(status: SchedulerStatus, output?: { label: string; text: string }, failureReason?: string): SchedulerResult {
    return { status, nodeRuns: this.nodeRuns, output, failureReason };
  }

  private waitForResume(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const w = setTimeout(resolve, ms);
      this.resumeWaiters.push(() => {
        clearTimeout(w);
        resolve();
      });
    });
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, signal: AbortSignal, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ToolNodeError(message, "timeout", true)), ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ToolNodeError("cancelled", "cancelled", false));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (err) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

/** Compact, safe description of a tool result for timelines. */
function describeResult(result: unknown): string {
  if (result && typeof result === "object" && "label" in (result as Record<string, unknown>)) {
    const label = (result as { label?: unknown }).label;
    if (typeof label === "string") return redactAndClamp(label, 80);
  }
  const json = JSON.stringify(result);
  return redactAndClamp(json.slice(0, 80), 80);
}
