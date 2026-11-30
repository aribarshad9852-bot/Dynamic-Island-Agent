import { z } from "zod";

/* ------------------------------------------------------------------ *
 * Capabilities & privacy classes
 * ------------------------------------------------------------------ */

/**
 * What a tool can *do* to the world, in increasing order of risk.
 * The policy engine treats anything above "draft" as approval-gated by default.
 */
export const Capability = z.enum([
  "read",
  "draft",
  "write",
  "send",
  "destructive",
  "uiAutomation",
]);
export type Capability = z.infer<typeof Capability>;

export const CapabilityList = z.array(Capability);

/** How private the data a tool touches is. */
export const PrivacyClass = z.enum(["public", "private", "sensitive"]);
export type PrivacyClass = z.infer<typeof PrivacyClass>;

/** Execution paths a tool may take. */
export const ExecutionMode = z.enum(["direct", "localWorkflow", "claudeProgrammatic"]);
export type ExecutionMode = z.infer<typeof ExecutionMode>;

/** Concurrency class used by the scheduler. */
export const Concurrency = z.enum(["exclusive", "parallelRead", "scopedWrite"]);
export type Concurrency = z.infer<typeof Concurrency>;

/** Whether running the tool twice with the same input is safe. */
export const Idempotency = z.enum(["idempotent", "nonIdempotent"]);
export type Idempotency = z.infer<typeof Idempotency>;

/** Retry policy for a tool invocation. */
export const RetryPolicy = z.object({
  maxAttempts: z.number().int().min(1).max(5).default(2),
  backoffMs: z.number().int().min(0).max(30_000).default(400),
  /** Retry only on these error codes; empty = retry all retryable errors. */
  retryOn: z.array(z.string()).default([]),
});
export type RetryPolicy = z.infer<typeof RetryPolicy>;

/* ------------------------------------------------------------------ *
 * Permission grants
 * ------------------------------------------------------------------ */

/** Kinds of grant the shell/daemon understand. */
export const GrantKind = z.enum([
  "folderRead",
  "toolCapability",
  "networkDomain",
  "microphone",
  "notifications",
]);
export type GrantKind = z.infer<typeof GrantKind>;

export const PermissionGrant = z.object({
  id: z.string(),
  kind: GrantKind,
  /** Subject of the grant: an absolute folder path, a tool id, a domain… */
  subject: z.string(),
  /** Optional narrow scope, e.g. "recursive" or a specific capability name. */
  scope: z.string().optional(),
  grantedAt: z.string(),
  /** Where the grant came from — approvals create `approval:always` grants. */
  source: z.enum(["onboarding", "settings", "approval:always"]),
  /** Development grants are clearly labeled and never shipped enabled. */
  devOnly: z.boolean().default(false),
});
export type PermissionGrant = z.infer<typeof PermissionGrant>;

/* ------------------------------------------------------------------ *
 * Task lifecycle
 * ------------------------------------------------------------------ */

export const TaskState = z.enum([
  "queued",
  "planning",
  "awaitingApproval",
  "running",
  "paused",
  "completing",
  "complete",
  "failed",
  "cancelled",
]);
export type TaskState = z.infer<typeof TaskState>;

/** States that still hold resources or can act — they are resumable/cancellable. */
export const ACTIVE_TASK_STATES: readonly TaskState[] = [
  "queued",
  "planning",
  "awaitingApproval",
  "running",
  "paused",
  "completing",
];

export function isTaskActive(state: TaskState): boolean {
  return ACTIVE_TASK_STATES.includes(state);
}

/** Task output kinds shown in results / history. */
export const TaskOutput = z.object({
  id: z.string(),
  kind: z.enum(["summary", "note", "fileList", "research", "draft", "error"]),
  /** Safe, user-facing text. Redacted by the producer when needed. */
  text: z.string(),
  /** Where this output lives, e.g. a note path — never a secret. */
  location: z.string().optional(),
  createdAt: z.string(),
  privacy: z.enum(["redacted", "normal"]).default("normal"),
});
export type TaskOutput = z.infer<typeof TaskOutput>;

/* ------------------------------------------------------------------ *
 * Approvals
 * ------------------------------------------------------------------ */

export const ApprovalChoice = z.enum(["allowOnce", "alwaysAllowCapability", "reject"]);
export type ApprovalChoice = z.infer<typeof ApprovalChoice>;

/**
 * An approval card must state exactly what will happen, where, and with what
 * data. `summary`, `target` and `dataInvolved` are produced by the tool/policy
 * layer, never by raw model output.
 */
export const ApprovalRequest = z.object({
  id: z.string(),
  taskId: z.string(),
  nodeId: z.string(),
  toolId: z.string(),
  toolTitle: z.string(),
  capability: Capability,
  /** One sentence: exactly what will happen. */
  summary: z.string(),
  /** Where it will happen: path, account, app… */
  target: z.string(),
  /** What data / action is involved, in plain language. */
  dataInvolved: z.string(),
  consequence: z.string(),
  /** Set once decided; kept for audit. */
  decision: z.object({
    choice: ApprovalChoice,
    decidedAt: z.string(),
  }).optional(),
  createdAt: z.string(),
});
export type ApprovalRequest = z.infer<typeof ApprovalRequest>;

/* ------------------------------------------------------------------ *
 * Audit
 * ------------------------------------------------------------------ */

export const AuditEventKind = z.enum([
  "task.created",
  "task.state",
  "workflow.validated",
  "workflow.rejected",
  "node.scheduled",
  "node.started",
  "node.completed",
  "node.failed",
  "node.cancelled",
  "node.timeout",
  "node.retry",
  "approval.requested",
  "approval.decided",
  "grant.created",
  "grant.revoked",
  "tool.result",
  "task.cancelled",
  "task.recovered",
  "provider.error",
  "daemon.lifecycle",
]);
export type AuditEventKind = z.infer<typeof AuditEventKind>;

export const AuditEvent = z.object({
  id: z.string(),
  ts: z.string(),
  kind: AuditEventKind,
  taskId: z.string().optional(),
  nodeId: z.string().optional(),
  /** Plain-language, safe-for-UI summary (already redacted by producer). */
  summary: z.string(),
  /** Optional structured detail; must be redacted and size-limited. */
  detail: z.record(z.string(), z.unknown()).optional(),
  /** sha-256 of redacted input/output payloads, for tamper-evident audit. */
  inputHash: z.string().optional(),
  outputHash: z.string().optional(),
});
export type AuditEvent = z.infer<typeof AuditEvent>;
