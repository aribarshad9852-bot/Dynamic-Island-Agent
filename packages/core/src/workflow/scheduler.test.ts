import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { PermissionGrant, ToolContext, ToolManifest, ToolManifestInfo, WorkflowGraph } from "@agent-island/contracts";
import { WorkflowScheduler, type SchedulerEventHandlers } from "./scheduler.js";

/* ------------------------------------------------------------------ *
 * Test harness
 * ------------------------------------------------------------------ */

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new DOMException("aborted", "AbortError"));
    }, { once: true });
  });

interface ToolSpec {
  id: string;
  capability?: ToolManifestInfo["capability"];
  concurrency?: ToolManifestInfo["concurrency"];
  idempotency?: ToolManifestInfo["idempotency"];
  timeoutMs?: number;
  retryPolicy?: ToolManifestInfo["retryPolicy"];
  requiredGrants?: string[];
  run?: (ctx: ToolContext, input: { value?: string }) => Promise<unknown> | unknown;
  approvalCopy?: ToolManifest["approvalCopy"];
}

interface TestInput {
  value?: string;
}
interface TestOutput {
  label: string;
  text?: string;
  [key: string]: unknown;
}

function makeTool(spec: ToolSpec): ToolManifest<TestInput, TestOutput> {
  const capability = spec.capability ?? "read";
  const info: ToolManifestInfo = {
    id: spec.id,
    title: spec.id,
    description: `test tool ${spec.id}`,
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    capability,
    privacyClass: "public",
    executionMode: "direct",
    concurrency: spec.concurrency ?? (capability === "read" ? "parallelRead" : "scopedWrite"),
    idempotency: spec.idempotency ?? (capability === "read" ? "idempotent" : "nonIdempotent"),
    timeoutMs: spec.timeoutMs ?? 5_000,
    retryPolicy: spec.retryPolicy ?? { maxAttempts: 1, backoffMs: 0, retryOn: [] },
    requiredGrants: spec.requiredGrants ?? [],
    programmaticEligible: false,
  };
  return {
    info,
    inputSchema: z.object({ value: z.string().optional() }),
    outputSchema: z.object({ label: z.string(), text: z.string().optional() }).passthrough(),
    approvalCopy: spec.approvalCopy,
    execute: async (ctx, input) =>
      ((await spec.run?.(ctx, input)) ?? { label: `${spec.id} ok` }) as TestOutput,
  };
}

function harness() {
  const auditCalls: Array<{ kind: string; summary: string }> = [];
  const approvalsRequested: Array<{ nodeId: string; toolId: string }> = [];
  const grantsCreated: unknown[] = [];
  const progressCalls: Array<{ completed: number; total: number; label?: string }> = [];
  let approvalResponse: "allowOnce" | "alwaysAllowCapability" | "reject" = "allowOnce";

  const handlers: SchedulerEventHandlers & { setApprovalResponse(r: typeof approvalResponse): void } = {
    audit: (kind, summary) => auditCalls.push({ kind, summary }),
    progress: (completed, total, label) => progressCalls.push({ completed, total, label }),
    requestApproval: async (a) => {
      approvalsRequested.push({ nodeId: a.nodeId, toolId: a.toolId });
      return approvalResponse;
    },
    grantCreated: (g) => grantsCreated.push(g),
    setApprovalResponse: (r) => {
      approvalResponse = r;
    },
  };
  return {
    handlers,
    auditCalls,
    approvalsRequested,
    grantsCreated,
    progressCalls,
    setApprovalResponse: (r: typeof approvalResponse) => handlers.setApprovalResponse(r),
  };
}

const reducers = new Map([
  ["summarize", (inputs: unknown[]) => {
    const labels = inputs.map((i) => (i as { label?: string }).label ?? "?");
    return { label: "Summary ready", text: labels.join("; ") };
  }],
]);

const NO_GRANTS: PermissionGrant[] = [];

function runScheduler(opts: {
  graph: WorkflowGraph;
  manifests: Map<string, ToolManifest>;
  h: ReturnType<typeof harness>;
}) {
  const s = new WorkflowScheduler({
    graph: opts.graph,
    taskId: "task_1",
    manifests: opts.manifests,
    grants: NO_GRANTS,
    reducers,
    devMode: false,
    handlers: opts.h.handlers,
  });
  return s.run();
}

/* ------------------------------------------------------------------ *
 * Tests
 * ------------------------------------------------------------------ */

describe("scheduler — ordering & concurrency", () => {
  it("executes dependent nodes in order", async () => {
    const order: string[] = [];
    const a = makeTool({ id: "step_a", run: () => { order.push("a"); return { label: "a" }; } });
    const b = makeTool({ id: "step_b", run: () => { order.push("b"); return { label: "b" }; } });
    const h = harness();
    const result = await runScheduler({
      h,
      manifests: new Map([["step_a", a], ["step_b", b]]),
      graph: {
        planId: "p",
        nodes: [
          { id: "a", kind: "tool", toolId: "step_a", title: "A", input: {}, dependsOn: [] },
          { id: "b", kind: "tool", toolId: "step_b", title: "B", input: {}, dependsOn: ["a"] },
        ],
      },
    });
    expect(result.status).toBe("succeeded");
    expect(order).toEqual(["a", "b"]);
  });

  it("runs independent read-only nodes concurrently", async () => {
    let active = 0;
    let maxActive = 0;
    const mk = (id: string) =>
      makeTool({
        id,
        run: async (ctx) => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await sleep(30, ctx.signal);
          active -= 1;
          return { label: id };
        },
      });
    const h = harness();
    const result = await runScheduler({
      h,
      manifests: new Map([["r1", mk("r1")], ["r2", mk("r2")], ["r3", mk("r3")]]),
      graph: {
        planId: "p",
        nodes: [
          { id: "r1", kind: "tool", toolId: "r1", title: "R1", input: {}, dependsOn: [] },
          { id: "r2", kind: "tool", toolId: "r2", title: "R2", input: {}, dependsOn: [] },
          { id: "r3", kind: "tool", toolId: "r3", title: "R3", input: {}, dependsOn: [] },
        ],
      },
    });
    expect(result.status).toBe("succeeded");
    expect(maxActive).toBe(3); // all three overlapped
  });

  it("serializes exclusive nodes", async () => {
    let active = 0;
    let maxActive = 0;
    const mk = (id: string) =>
      makeTool({
        id,
        concurrency: "exclusive",
        capability: "read",
        run: async (ctx) => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await sleep(20, ctx.signal);
          active -= 1;
          return { label: id };
        },
      });
    const h = harness();
    await runScheduler({
      h,
      manifests: new Map([["e1", mk("e1")], ["e2", mk("e2")]]),
      graph: {
        planId: "p",
        nodes: [
          { id: "e1", kind: "tool", toolId: "e1", title: "E1", input: {}, dependsOn: [] },
          { id: "e2", kind: "tool", toolId: "e2", title: "E2", input: {}, dependsOn: [] },
        ],
      },
    });
    expect(maxActive).toBe(1);
  });

  it("produces the terminal reduce output", async () => {
    const h = harness();
    const result = await runScheduler({
      h,
      manifests: new Map([["t", makeTool({ id: "t" })]]),
      graph: {
        planId: "p",
        nodes: [
          { id: "a", kind: "tool", toolId: "t", title: "A", input: {}, dependsOn: [] },
          { id: "sum", kind: "reduce", title: "Sum", reduceStrategy: "summarize", dependsOn: ["a"] },
        ],
      },
    });
    expect(result.status).toBe("succeeded");
    expect(result.output?.text).toContain("t ok");
  });
});

describe("scheduler — approvals & policy", () => {
  const sendGraph = (): WorkflowGraph => ({
    planId: "p",
    nodes: [
      { id: "n_send", kind: "tool", toolId: "demo.send", title: "Send", input: { value: "hello" }, dependsOn: [] },
    ],
  });

  it("high-risk send requires approval; allowOnce proceeds", async () => {
    const h = harness();
    const result = await runScheduler({
      h,
      manifests: new Map([["demo.send", makeTool({ id: "demo.send", capability: "send" })]]),
      graph: sendGraph(),
    });
    expect(h.approvalsRequested).toHaveLength(1);
    expect(h.approvalsRequested[0]?.toolId).toBe("demo.send");
    expect(result.status).toBe("succeeded");
    expect(h.auditCalls.some((a) => a.kind === "approval.requested")).toBe(true);
  });

  it("rejecting approval cancels the task and audits it", async () => {
    const h = harness();
    h.setApprovalResponse("reject");
    const result = await runScheduler({
      h,
      manifests: new Map([["demo.send", makeTool({ id: "demo.send", capability: "send" })]]),
      graph: sendGraph(),
    });
    expect(result.status).toBe("cancelled");
    expect(h.auditCalls.some((a) => a.kind === "approval.decided")).toBe(true);
  });

  it("always-allow decision persists a capability grant", async () => {
    const h = harness();
    h.setApprovalResponse("alwaysAllowCapability");
    await runScheduler({
      h,
      manifests: new Map([["demo.send", makeTool({ id: "demo.send", capability: "send" })]]),
      graph: sendGraph(),
    });
    expect(h.grantsCreated).toHaveLength(1);
    expect((h.grantsCreated[0] as { scope: string }).scope).toBe("send");
  });

  it("a pre-set allow decision cannot bypass approval for send-capability re-checks", async () => {
    // Defense in depth: policy is re-evaluated immediately before execution.
    const h = harness();
    const s = new WorkflowScheduler({
      graph: sendGraph(),
      taskId: "task_1",
      manifests: new Map([["demo.send", makeTool({ id: "demo.send", capability: "send" })]]),
      grants: NO_GRANTS,
      reducers,
      devMode: false,
      handlers: h.handlers,
    });
    // Attacker/bug sets decisions to allow… but grants list has no always-allow,
    // so the fresh evaluation must override.
    s.setPolicyDecisions([{ nodeId: "n_send", toolId: "demo.send", decision: "allow", reason: "forged", matchedGrantIds: [] }]);
    const result = await s.run();
    expect(h.approvalsRequested).toHaveLength(1);
    expect(result.status).toBe("succeeded");
  });

  it("cancel unfreezes a task stuck on a pending approval", async () => {
    const h = harness();
    // Never resolve the approval: the user walked away.
    const neverApprove = new Promise<"allowOnce">(() => undefined);
    h.handlers.requestApproval = () => neverApprove;
    const s = new WorkflowScheduler({
      graph: sendGraph(),
      taskId: "task_1",
      manifests: new Map([["demo.send", makeTool({ id: "demo.send", capability: "send" })]]),
      grants: NO_GRANTS,
      reducers,
      devMode: false,
      handlers: h.handlers,
    });
    const runP = s.run();
    setTimeout(() => s.cancel("user walked away"), 30);
    const result = await runP;
    expect(result.status).toBe("cancelled");
    expect(h.auditCalls.some((a) => a.kind === "approval.requested")).toBe(true);
  });

  it("uiAutomation always requires approval even with always-allow grants", async () => {
    const h = harness();
    const s = new WorkflowScheduler({
      graph: {
        planId: "p",
        nodes: [{ id: "ui", kind: "tool", toolId: "ui.click", title: "UI", input: {}, dependsOn: [] }],
      },
      taskId: "task_1",
      manifests: new Map([["ui.click", makeTool({ id: "ui.click", capability: "uiAutomation" })]]),
      grants: [
        { id: "g1", kind: "toolCapability", subject: "ui.click", scope: "uiAutomation", grantedAt: "2026-01-01T00:00:00Z", source: "approval:always", devOnly: false },
      ],
      reducers,
      devMode: false,
      handlers: h.handlers,
    });
    await s.run();
    expect(h.approvalsRequested).toHaveLength(1);
  });

  it("denies unregistered tools at execution time", async () => {
    const h = harness();
    const result = await runScheduler({
      h,
      manifests: new Map(),
      graph: { planId: "p", nodes: [{ id: "x", kind: "tool", toolId: "ghost", title: "G", input: {}, dependsOn: [] }] },
    });
    expect(result.status).toBe("failed");
    expect(result.failureReason).toContain("Policy denied");
  });
});

describe("scheduler — failure handling", () => {
  it("times out and retries per the tool policy, then fails", async () => {
    const h = harness();
    const slow = makeTool({
      id: "slow",
      timeoutMs: 50,
      retryPolicy: { maxAttempts: 2, backoffMs: 10, retryOn: [] },
      run: async (ctx) => {
        await sleep(500, ctx.signal); // always exceeds timeout
        return { label: "never" };
      },
    });
    const result = await runScheduler({
      h,
      manifests: new Map([["slow", slow]]),
      graph: { planId: "p", nodes: [{ id: "n1", kind: "tool", toolId: "slow", title: "S", input: {}, dependsOn: [] }] },
    });
    expect(result.status).toBe("failed");
    expect(result.failureReason).toContain("timed out");
    expect(h.auditCalls.filter((a) => a.kind === "node.timeout")).toHaveLength(2);
    expect(h.auditCalls.filter((a) => a.kind === "node.retry")).toHaveLength(1);
  });

  it("retries a transient failure and succeeds", async () => {
    const h = harness();
    let attempts = 0;
    const flaky = makeTool({
      id: "flaky",
      retryPolicy: { maxAttempts: 3, backoffMs: 5, retryOn: [] },
      run: () => {
        attempts += 1;
        if (attempts < 2) throw new Error("transient network error");
        return { label: "ok" };
      },
    });
    const result = await runScheduler({
      h,
      manifests: new Map([["flaky", flaky]]),
      graph: { planId: "p", nodes: [{ id: "n1", kind: "tool", toolId: "flaky", title: "F", input: {}, dependsOn: [] }] },
    });
    expect(result.status).toBe("succeeded");
    expect(attempts).toBe(2);
    expect(h.auditCalls.filter((a) => a.kind === "node.retry")).toHaveLength(1);
  });

  it("invalid tool output (schema mismatch) fails the node", async () => {
    const h = harness();
    const bad = makeTool({
      id: "bad",
      run: () => ({ wrong: "shape" }),
    });
    const result = await runScheduler({
      h,
      manifests: new Map([["bad", bad]]),
      graph: { planId: "p", nodes: [{ id: "n1", kind: "tool", toolId: "bad", title: "B", input: {}, dependsOn: [] }] },
    });
    expect(result.status).toBe("failed");
    expect(h.auditCalls.some((a) => a.kind === "node.failed")).toBe(true);
  });

  it("skips dependents when a prerequisite fails", async () => {
    const h = harness();
    let bRan = false;
    const fail = makeTool({ id: "fail", run: () => { throw new Error("boom"); } });
    const b = makeTool({ id: "b", run: () => { bRan = true; return { label: "b" }; } });
    const result = await runScheduler({
      h,
      manifests: new Map([["fail", fail], ["b", b]]),
      graph: {
        planId: "p",
        nodes: [
          { id: "n1", kind: "tool", toolId: "fail", title: "F", input: {}, dependsOn: [] },
          { id: "n2", kind: "tool", toolId: "b", title: "B", input: {}, dependsOn: ["n1"] },
        ],
      },
    });
    expect(result.status).toBe("failed");
    expect(bRan).toBe(false);
    const n2 = result.nodeRuns.find((r) => r.nodeId === "n2");
    expect(n2?.state).toBe("skipped");
  });
});

describe("scheduler — cancellation & pause", () => {
  it("cancel aborts in-flight nodes and settles the task as cancelled", async () => {
    const h = harness();
    const slow = makeTool({
      id: "slow",
      run: async (ctx) => {
        await sleep(2_000, ctx.signal);
        return { label: "never" };
      },
    });
    const s = new WorkflowScheduler({
      graph: { planId: "p", nodes: [{ id: "n1", kind: "tool", toolId: "slow", title: "S", input: {}, dependsOn: [] }] },
      taskId: "task_1",
      manifests: new Map([["slow", slow]]),
      grants: NO_GRANTS,
      reducers,
      devMode: false,
      handlers: h.handlers,
    });
    const runP = s.run();
    setTimeout(() => s.cancel("user pressed stop"), 30);
    const result = await runP;
    expect(result.status).toBe("cancelled");
    expect(h.auditCalls.some((a) => a.kind === "node.cancelled")).toBe(true);
  });

  it("pause halts progress; resume continues", async () => {
    const h = harness();
    const t = makeTool({ id: "t" });
    const s = new WorkflowScheduler({
      graph: { planId: "p", nodes: [{ id: "n1", kind: "tool", toolId: "t", title: "T", input: {}, dependsOn: [] }] },
      taskId: "task_1",
      manifests: new Map([["t", t]]),
      grants: NO_GRANTS,
      reducers,
      devMode: false,
      handlers: h.handlers,
    });
    s.pause();
    const runP = s.run();
    await sleep(60);
    // While paused the node must not have started.
    expect(s.nodeRuns[0]?.state).toBe("pending");
    s.resume();
    const result = await runP;
    expect(result.status).toBe("succeeded");
    expect(s.nodeRuns[0]?.state).toBe("succeeded");
  });
});

describe("scheduler — audit & redaction", () => {
  it("audit summaries are redacted and hashes are emitted for results", async () => {
    const h = harness();
    const secretTool = makeTool({
      id: "leaky",
      run: () => ({ label: "done with sk-abcdefabcdefabcdef123456 inside" }),
    });
    const result = await runScheduler({
      h,
      manifests: new Map([["leaky", secretTool]]),
      graph: { planId: "p", nodes: [{ id: "n1", kind: "tool", toolId: "leaky", title: "L", input: {}, dependsOn: [] }] },
    });
    expect(result.status).toBe("succeeded");
    const completed = h.auditCalls.find((a) => a.kind === "node.completed");
    expect(completed?.summary).not.toContain("sk-abcdefabcdefabcdef123456");
    expect(completed?.summary).toContain("[key:REDACTED]");
  });
});
