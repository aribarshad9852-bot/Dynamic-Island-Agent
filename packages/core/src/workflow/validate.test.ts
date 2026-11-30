import { describe, expect, it } from "vitest";
import { computeRecoveryPlan, validateWorkflow, type GraphLike } from "./validate.js";
import { manifestInfo } from "@agent-island/contracts";

function registryEntry(id: string, opts: { required?: string[]; capability?: "read"; idempotent?: boolean } = {}) {
  return manifestInfo({
    id,
    title: id,
    description: `test tool ${id}`,
    inputSchema: { type: "object", required: opts.required ?? [] },
    outputSchema: { type: "object" },
    capability: opts.capability ?? "read",
    privacyClass: "public",
    executionMode: "direct",
    concurrency: "parallelRead",
    idempotency: opts.idempotent === false ? "nonIdempotent" : "idempotent",
    timeoutMs: 1000,
    retryPolicy: { maxAttempts: 1, backoffMs: 0, retryOn: [] },
    requiredGrants: [],
  });
}

function registry(...ids: string[]) {
  return new Map(ids.map((id) => [id, registryEntry(id)]));
}

describe("workflow validation", () => {
  it("accepts a valid linear graph", () => {
    const graph: GraphLike = {
      planId: "p1",
      nodes: [
        { id: "a", kind: "tool", toolId: "t.read", title: "Read", input: {} },
        { id: "b", kind: "tool", toolId: "t.read", title: "Read more", input: {}, dependsOn: ["a"] },
        { id: "c", kind: "reduce", title: "Summarize", reduceStrategy: "summarize", dependsOn: ["a", "b"] },
      ],
    };
    expect(validateWorkflow(graph, registry("t.read"))).toEqual({ ok: true });
  });

  it("rejects an empty graph", () => {
    const r = validateWorkflow({ planId: "p", nodes: [] }, registry());
    expect(r.ok).toBe(false);
  });

  it("rejects unregistered tools", () => {
    const graph: GraphLike = {
      planId: "p",
      nodes: [{ id: "a", kind: "tool", toolId: "nope", title: "x", input: {} }],
    };
    const r = validateWorkflow(graph, registry("t.read"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues[0]?.code).toBe("unknownTool");
  });

  it("rejects tool nodes without toolId", () => {
    const graph: GraphLike = { planId: "p", nodes: [{ id: "a", kind: "tool", title: "x" }] };
    const r = validateWorkflow(graph, registry());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === "missingToolId")).toBe(true);
  });

  it("rejects missing required input", () => {
    const reg = new Map([["t.read", registryEntry("t.read", { required: ["path"] })]]);
    const graph: GraphLike = {
      planId: "p",
      nodes: [{ id: "a", kind: "tool", toolId: "t.read", title: "x" }],
    };
    const r = validateWorkflow(graph, reg);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues[0]?.code).toBe("invalidInput");
  });

  it("rejects duplicate node ids and unknown dependencies", () => {
    const graph: GraphLike = {
      planId: "p",
      nodes: [
        { id: "a", kind: "tool", toolId: "t.read", title: "x", input: {} },
        { id: "a", kind: "tool", toolId: "t.read", title: "y", input: {}, dependsOn: ["ghost"] },
      ],
    };
    const r = validateWorkflow(graph, registry("t.read"));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues.some((i) => i.code === "duplicateNode")).toBe(true);
      expect(r.issues.some((i) => i.code === "unknownDependency")).toBe(true);
    }
  });

  it("detects dependency cycles", () => {
    const graph: GraphLike = {
      planId: "p",
      nodes: [
        { id: "a", kind: "tool", toolId: "t.read", title: "x", input: {}, dependsOn: ["c"] },
        { id: "b", kind: "tool", toolId: "t.read", title: "x", input: {}, dependsOn: ["a"] },
        { id: "c", kind: "tool", toolId: "t.read", title: "x", input: {}, dependsOn: ["b"] },
      ],
    };
    const r = validateWorkflow(graph, registry("t.read"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === "cycle")).toBe(true);
  });

  it("rejects reduce nodes without a strategy and oversized graphs", () => {
    const noStrategy: GraphLike = {
      planId: "p",
      nodes: [{ id: "r", kind: "reduce", title: "s" }],
    };
    expect(validateWorkflow(noStrategy, registry()).ok).toBe(false);

    const many = Array.from({ length: 33 }, (_, i) => ({
      id: `n${i}`,
      kind: "tool" as const,
      toolId: "t.read",
      title: "x",
      input: {},
    }));
    const r = validateWorkflow({ planId: "p", nodes: many }, registry("t.read"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.code === "nodeLimit")).toBe(true);
  });
});

describe("crash recovery plan", () => {
  it("resumes only idempotent read nodes; cancels everything else", () => {
    const registry = new Map<string, ReturnType<typeof manifestInfo>>([
      ["read.safe", registryEntry("read.safe")],
      ["write.bad", registryEntry("write.bad", { idempotent: false })],
    ]);
    // registryEntry defaults capability read; craft a write-capable entry:
    const writeManifest = manifestInfo({
      id: "write.bad",
      title: "write.bad",
      description: "w",
      inputSchema: { type: "object" },
      outputSchema: { type: "object" },
      capability: "write",
      privacyClass: "private",
      executionMode: "direct",
      concurrency: "scopedWrite",
      idempotency: "nonIdempotent",
      timeoutMs: 1000,
      retryPolicy: { maxAttempts: 1, backoffMs: 0, retryOn: [] },
      requiredGrants: [],
    });
    registry.set("write.bad", writeManifest);

    const plan = computeRecoveryPlan(
      [
        { id: "n1", toolId: "read.safe" },
        { id: "n2", toolId: "write.bad" },
        { id: "n3" },
      ],
      [
        { nodeId: "n1", state: "running" },
        { nodeId: "n2", state: "running" },
        { nodeId: "n3", state: "succeeded" },
      ],
      registry,
    );
    expect(plan.get("n1")).toBe("resume");
    expect(plan.get("n2")).toBe("cancel");
    expect(plan.get("n3")).toBe("resume");
  });
});
