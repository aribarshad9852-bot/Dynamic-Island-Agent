import { z } from "zod";
import type { WorkflowGraph } from "./workflow.js";

/**
 * Provider adapter contract.
 *
 * The generic local workflow engine is the default for every provider.
 * `createWorkflow` returns a *declarative graph* — never executable code.
 * Claude programmatic tool calling is an opt-in acceleration adapter layered
 * on top (see docs/ARCHITECTURE.md, "Code Mode"), not a separate engine.
 */
export const ProviderId = z.enum(["mock", "anthropic", "openai", "gemini", "openai-compatible"]);
export type ProviderId = z.infer<typeof ProviderId>;

export const ProviderCapabilities = z.object({
  id: ProviderId,
  displayName: z.string(),
  /** Provider can produce the declarative workflow graph itself. */
  plansWorkflows: z.boolean(),
  /** Provider supports the opt-in programmatic tool calling path. */
  programmaticToolCalling: z.boolean(),
  /** Provider supports streaming final summaries. */
  streamingSummary: z.boolean(),
  /** Whether BYOK key entry is supported in V1 settings. */
  byokSupported: z.boolean(),
});
export type ProviderCapabilities = z.infer<typeof ProviderCapabilities>;

export const AgentRequest = z.object({
  taskId: z.string(),
  /** The user's objective, in their own words. */
  objective: z.string().min(1).max(2000),
  /** Redacted context the planner may use (never full task history). */
  context: z
    .object({
      grantedFolders: z.array(z.string()).default([]),
      /** Tool manifests exposed to the planner (id + JSON schemas). */
      tools: z.array(z.unknown()).default([]),
      locale: z.string().default("en-US"),
    })
    .default({ grantedFolders: [], tools: [], locale: "en-US" }),
});
export type AgentRequest = z.infer<typeof AgentRequest>;

/** Events streamed by a provider while planning. */
export type ProviderEvent =
  | { kind: "status"; message: string }
  | { kind: "plan"; graph: WorkflowGraph; safeTitle: string }
  | { kind: "error"; code: string; message: string }
  | { kind: "usage"; inputTokens?: number; outputTokens?: number };

export const ProviderValidation = z.object({
  ok: z.boolean(),
  message: z.string(),
  /** Never contains the key itself. */
  checkedAt: z.string(),
});
export type ProviderValidation = z.infer<typeof ProviderValidation>;

/**
 * The provider adapter interface. Implementations must be deterministic about
 * failure (typed errors), must never log key material, and must validate all
 * provider output with Zod before it enters the engine.
 */
export interface ProviderAdapter {
  readonly id: ProviderId;
  readonly capabilities: ProviderCapabilities;
  validateConfiguration(): Promise<ProviderValidation>;
  createWorkflow(request: AgentRequest): AsyncIterable<ProviderEvent>;
  /**
   * Reduce typed tool results into a compact, safe summary for the island.
   * Default implementations live in the daemon's provider gateway.
   */
  summarize(input: {
    objective: string;
    results: Array<{ nodeId: string; title: string; label: string }>;
  }): Promise<{ safeTitle: string; message: string; privacy: "redacted" | "normal" }>;
}
