import { z } from "zod";

/**
 * Declarative workflow graphs.
 *
 * Models never produce executable host code. They produce a graph of
 * manifest-declared tool nodes plus internal reduce steps; the local engine
 * validates and schedules them.
 */
export const WorkflowNodeKind = z.enum(["tool", "reduce"]);
export type WorkflowNodeKind = z.infer<typeof WorkflowNodeKind>;

export const WorkflowNode = z.object({
  id: z.string().min(1),
  kind: WorkflowNodeKind,
  /** Required for kind="tool"; must exist in the tool registry. */
  toolId: z.string().optional(),
  /** Safe, human-readable step title. Redacted on compact island. */
  title: z.string().min(1).max(120),
  /** For kind="reduce": which reduce strategy to run locally. */
  reduceStrategy: z.enum(["summarize", "compare", "draft"]).optional(),
  /** Node argument; for tools validated against the tool inputSchema. */
  input: z.unknown().optional(),
  /** Node ids that must complete before this one starts. */
  dependsOn: z.array(z.string()).default([]),
});
export type WorkflowNode = z.infer<typeof WorkflowNode>;

export const WorkflowGraph = z.object({
  /** Arbitrary but stable provider-assigned plan id (audit trail). */
  planId: z.string(),
  nodes: z.array(WorkflowNode).min(1).max(32),
});
export type WorkflowGraph = z.infer<typeof WorkflowGraph>;

/** Scheduler-visible node state. */
export const NodeState = z.enum([
  "pending",
  "ready",
  "awaitingApproval",
  "running",
  "succeeded",
  "failed",
  "skipped",
  "cancelled",
]);
export type NodeState = z.infer<typeof NodeState>;

export const NodeRunState = z.object({
  nodeId: z.string(),
  state: NodeState,
  attempts: z.number().int().min(0).default(0),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  /** Short safe result label for the timeline (never raw payloads). */
  resultLabel: z.string().optional(),
  errorSummary: z.string().optional(),
  approvalId: z.string().optional(),
});
export type NodeRunState = z.infer<typeof NodeRunState>;

/** Validation failure with a machine-readable code (tested + audited). */
export const ValidationIssue = z.object({
  code: z.enum([
    "unknownTool",
    "invalidInput",
    "unknownDependency",
    "duplicateNode",
    "cycle",
    "emptyGraph",
    "missingToolId",
    "invalidReduce",
    "nodeLimit",
  ]),
  nodeId: z.string().optional(),
  message: z.string(),
});
export type ValidationIssue = z.infer<typeof ValidationIssue>;

export const ValidationResult = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), issues: z.array(ValidationIssue).min(1) }),
]);
export type ValidationResult = z.infer<typeof ValidationResult>;

/* ------------------------------------------------------------------ *
 * Policy decisions
 * ------------------------------------------------------------------ */

export const PolicyDecision = z.enum(["allow", "requireApproval", "deny"]);
export type PolicyDecision = PolicyDecisionValue;
export type PolicyDecisionValue = "allow" | "requireApproval" | "deny";

export const PolicyDecisionRecord = z.object({
  nodeId: z.string(),
  toolId: z.string(),
  decision: PolicyDecision,
  /** Machine-readable reason, audited and shown in history details. */
  reason: z.string(),
  /** Grants the policy engine matched for this node (when allowed). */
  matchedGrantIds: z.array(z.string()).default([]),
});
export type PolicyDecisionRecord = z.infer<typeof PolicyDecisionRecord>;
