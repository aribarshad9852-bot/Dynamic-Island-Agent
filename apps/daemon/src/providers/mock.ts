/**
 * Mock provider — deterministic local development (spec §5).
 *
 * Produces declarative workflow graphs from keyword heuristics: no network,
 * no key, fully reproducible. Live providers implement the same interface
 * (see gateway.ts); the engine never cares which one is active.
 */
import { z } from "zod";
import type {
  AgentRequest,
  ProviderAdapter,
  ProviderCapabilities,
  ProviderEvent,
  ProviderValidation,
  WorkflowGraph,
} from "@agent-island/contracts";

export const mockCapabilities: ProviderCapabilities = {
  id: "mock",
  displayName: "Local mock (deterministic)",
  plansWorkflows: true,
  programmaticToolCalling: false,
  streamingSummary: false,
  byokSupported: false,
};

/** Deterministic plan selection. */
export function planFor(objective: string, tools: Array<{ id: string }>): WorkflowGraph {
  const text = objective.toLowerCase();
  const has = (id: string) => tools.some((t) => t.id === id);
  const nodes: WorkflowGraph["nodes"] = [];

  if (/\b(send|email|message|reply)\b/.test(text) && has("demo.send")) {
    // High-risk demo: draft then send (approval-gated by policy).
    nodes.push(
      { id: "draft", kind: "tool", toolId: "notes.draft", title: "Draft the message", input: { topic: objective }, dependsOn: [] },
      { id: "send", kind: "tool", toolId: "demo.send", title: "Send the message", input: { subject: "Agent Island draft" }, dependsOn: ["draft"] },
      { id: "reduce", kind: "reduce", title: "Summarize outcome", reduceStrategy: "summarize", dependsOn: ["send"] },
    );
  } else if (/\b(files?|folders?|documents?|scan|disk)\b/.test(text) && has("files.list")) {
    // File research: parallel reads only — no approval needed.
    nodes.push(
      { id: "scan", kind: "tool", toolId: "files.list", title: "Scan granted folder", input: { maxEntries: 50 }, dependsOn: [] },
      { id: "research", kind: "tool", toolId: "research.mock", title: "Research the topic", input: { query: objective }, dependsOn: [] },
      { id: "reduce", kind: "reduce", title: "Summarize findings", reduceStrategy: "summarize", dependsOn: ["scan", "research"] },
    );
  } else if (/\b(draft|note|write|record)\b/.test(text) && has("notes.draft")) {
    // Draft flow: a write step — approval-gated by policy (by design).
    nodes.push(
      { id: "research", kind: "tool", toolId: "research.mock", title: "Research the topic", input: { query: objective }, dependsOn: [] },
      { id: "note", kind: "tool", toolId: "notes.draft", title: "Draft a note", input: { topic: objective }, dependsOn: ["research"] },
      { id: "reduce", kind: "reduce", title: "Summarize findings", reduceStrategy: "summarize", dependsOn: ["note"] },
    );
  } else {
    // Default: read-only research.
    if (has("research.mock")) {
      nodes.push({ id: "research", kind: "tool", toolId: "research.mock", title: "Research the topic", input: { query: objective }, dependsOn: [] });
    }
    if (nodes.length > 0) {
      nodes.push({ id: "reduce", kind: "reduce", title: "Summarize findings", reduceStrategy: "summarize", dependsOn: nodes.map((n) => n.id) });
    } else {
      nodes.push({ id: "reduce", kind: "reduce", title: "Summarize the request", reduceStrategy: "summarize", dependsOn: [] });
    }
  }
  return { planId: `mock_${Date.now().toString(36)}`, nodes };
}

export class MockProvider implements ProviderAdapter {
  readonly id = "mock" as const;
  readonly capabilities: ProviderCapabilities = mockCapabilities;

  async validateConfiguration(): Promise<ProviderValidation> {
    return { ok: true, message: "mock provider needs no configuration", checkedAt: new Date().toISOString() };
  }

  async *createWorkflow(request: AgentRequest): AsyncIterable<ProviderEvent> {
    yield { kind: "status", message: "Planning your task locally" };
    // Deterministic: same objective → same graph.
    const toolIds = (request.context.tools as Array<{ id?: string }>).map((t) => ({ id: String(t?.id ?? "") }));
    const graph = planFor(request.objective, toolIds);
    yield {
      kind: "plan",
      graph,
      safeTitle: safeTitleFor(request.objective),
    };
    yield { kind: "usage", outputTokens: 0, inputTokens: 0 };
  }

  async summarize(input: {
    objective: string;
    results: Array<{ nodeId: string; title: string; label: string }>;
  }): Promise<{ safeTitle: string; message: string; privacy: "redacted" | "normal" }> {
    const parts = input.results.map((r) => r.label).filter(Boolean);
    const message =
      parts.length > 0
        ? `${input.results.length} steps completed — ${parts.slice(-1)[0]}`
        : "Task finished";
    return { safeTitle: safeTitleFor(input.objective), message, privacy: "normal" };
  }
}

/** One glanceable, safe title (never sensitive content). */
export function safeTitleFor(objective: string): string {
  const clean = objective.replace(/\s+/g, " ").trim();
  if (clean.length === 0) return "Task";
  const short = clean.length > 60 ? `${clean.slice(0, 57)}…` : clean;
  // Titles stay generic; objectives with personal content stay private
  // through the task's `sensitive` flag instead of the title itself.
  return short.charAt(0).toUpperCase() + short.slice(1);
}
