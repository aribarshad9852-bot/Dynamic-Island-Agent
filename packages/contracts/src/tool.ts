import { z } from "zod";
import type { Capability, Concurrency, ExecutionMode, Idempotency, PermissionGrant, PrivacyClass, RetryPolicy } from "./domain.js";
import {
  Capability as CapabilitySchema,
  Concurrency as ConcurrencySchema,
  ExecutionMode as ExecutionModeSchema,
  Idempotency as IdempotencySchema,
  PrivacyClass as PrivacyClassSchema,
  RetryPolicy as RetryPolicySchema,
} from "./domain.js";

/**
 * Context handed to a tool at execution time. Tools never receive raw process
 * access; filesystem/network/clipboard access is brokered through capabilities
 * resolved by the daemon from the user's grants.
 */
export interface ToolContext {
  taskId: string;
  nodeId: string;
  /** Grants resolved for this node, narrowed to exactly what the tool needs. */
  grants: PermissionGrant[];
  /** Cancellation signal — cooperative; tools must poll/abort promptly. */
  signal: AbortSignal;
  /** Remaining wall-clock budget for this node. */
  deadline: number;
  /** Correlation id for audit logging. */
  audit: { emit(kind: string, summary: string, detail?: Record<string, unknown>): void };
}

/**
 * Serializable projection of a tool manifest sent over IPC and shown to the
 * model (schemas travel as JSON Schema so any provider can consume them).
 */
export const ToolManifestInfo = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  /** One safe sentence describing what the tool does (shown in UI). */
  description: z.string().min(1),
  inputSchema: z.unknown(), // JSON Schema
  outputSchema: z.unknown(), // JSON Schema
  capability: CapabilitySchema,
  privacyClass: PrivacyClassSchema,
  executionMode: ExecutionModeSchema,
  concurrency: ConcurrencySchema,
  idempotency: IdempotencySchema,
  timeoutMs: z.number().int().min(250).max(120_000),
  retryPolicy: RetryPolicySchema,
  requiredGrants: z.array(z.string()).default([]),
  /**
   * Programmatic-tool-calling eligibility. Only read-only AND idempotent tools
   * may ever be marked eligible; validation enforces this invariant.
   */
  programmaticEligible: z.boolean().default(false),
});
export type ToolManifestInfo = z.infer<typeof ToolManifestInfo>;

/**
 * The full tool contract implemented by first-party tools. `execute` receives
 * already-validated input; it must return typed JSON, redact secrets, and
 * respect `context.signal` and `context.deadline`.
 */
export interface ToolManifest<I = unknown, O = unknown> {
  readonly info: ToolManifestInfo;
  /** Zod schema for inputs (daemon-side validation at every boundary). */
  readonly inputSchema: { parse(raw: unknown): I };
  /** Zod schema for outputs (fail closed if a tool returns junk). */
  readonly outputSchema: { parse(raw: unknown): O };
  /** Optional plain-language description used on approval cards. */
  approvalCopy?(input: I): { target: string; dataInvolved: string; consequence: string };
  execute(context: ToolContext, input: I): Promise<O>;
}

/** Helper: derive the serializable info block from manifest fields. */
export function manifestInfo(
  m: Omit<ToolManifestInfo, "programmaticEligible"> & { programmaticEligible?: boolean },
): ToolManifestInfo {
  const parsed = ToolManifestInfo.parse(m);
  // Invariant: programmatic eligibility requires read-only + idempotent.
  if (parsed.programmaticEligible) {
    const readOnly = parsed.capability === "read";
    const idem = parsed.idempotency === "idempotent";
    if (!readOnly || !idem) {
      throw new Error(
        `Tool "${parsed.id}" cannot be programmaticEligible: requires capability="read" and idempotency="idempotent"`,
      );
    }
  }
  return parsed;
}

export { CapabilitySchema, ConcurrencySchema, ExecutionModeSchema, IdempotencySchema, PrivacyClassSchema, RetryPolicySchema };
export type { Capability, Concurrency, ExecutionMode, Idempotency, PermissionGrant, PrivacyClass, RetryPolicy };
