import { z } from "zod";
import { PROTOCOL_VERSION } from "./version.js";
import { AuditEvent, PermissionGrant, ApprovalRequest } from "./domain.js";
import { AgentTask, IslandEvent, ResultCard } from "./events.js";
import { ToolManifestInfo } from "./tool.js";
import { ProviderId } from "./provider.js";

/**
 * Versioned JSON-lines protocol between the Tauri shell (Rust broker) and the
 * Node agent daemon, and between the shell and the island UI.
 *
 * Every frame: { v, kind, msgId, inReplyTo?, payload } — validated at both
 * ends with the schemas in this module. Unknown kinds are ignored by design
 * (forward compatibility within the same major version).
 */
export const Envelope = z.object({
  v: z.number().int(),
  kind: z.string(),
  msgId: z.string(),
  inReplyTo: z.string().optional(),
  payload: z.unknown(),
});
export type Envelope = z.infer<typeof Envelope>;

export function makeEnvelope(kind: string, msgId: string, payload: unknown, inReplyTo?: string): Envelope {
  return { v: PROTOCOL_VERSION, kind, msgId, inReplyTo, payload };
}

/* ------------------------------------------------------------------ *
 * Settings & preferences (persisted by the daemon in SQLite)
 * ------------------------------------------------------------------ */

export const AppSettings = z.object({
  provider: z.object({
    active: ProviderId.default("mock"),
    /** Base URL override for openai-compatible providers. */
    baseUrl: z.string().optional(),
    /** Model id hint, provider-specific (e.g. "claude-sonnet-4-5"). */
    model: z.string().optional(),
    /** Opt-in Claude programmatic tool calling (Code Mode). Default off. */
    claudeCodeMode: z.boolean().default(false),
  }).prefault({}),
  appearance: z.object({
    reduceMotion: z.enum(["system", "on", "off"]).default("system"),
    position: z.enum(["topCenter"]).default("topCenter"),
    compactRedaction: z.boolean().default(true),
  }).prefault({}),
  voice: z.object({
    pushToTalkHotkey: z.string().default("Ctrl+Shift+Space"),
    enabled: z.boolean().default(true),
  }).prefault({}),
  notifications: z.object({
    onFailure: z.boolean().default(true),
    onApprovalNeeded: z.boolean().default(true),
    onImportantCompletion: z.boolean().default(false),
  }).prefault({}),
  privacy: z.object({
    /** Retention window for audit/task history in days. 0 = keep forever. */
    historyRetentionDays: z.number().int().min(0).max(365).default(30),
    /** Never send objective text to provider planning prompts. */
    sendObjectiveToProvider: z.boolean().default(true),
  }).prefault({}),
});
export type AppSettings = z.infer<typeof AppSettings>;

/* ------------------------------------------------------------------ *
 * Shell → Daemon
 * ------------------------------------------------------------------ */

export const ShellToDaemon = {
  hello: z.object({
    shellVersion: z.string(),
    platform: z.string(),
    protocol: z.number().int(),
    /** Directory the daemon should use for its SQLite database. */
    dataDir: z.string(),
    devMode: z.boolean().default(false),
  }),
  "task.create": z.object({
    objective: z.string().min(1).max(2000),
    /** Origin for audit + hotkey/click routing. */
    origin: z.enum(["voice", "text", "hotkey", "gallery", "tray"]),
    /** Sensitive tasks are redacted on the compact island. */
    sensitive: z.boolean().default(false),
  }),
  "task.cancel": z.object({ taskId: z.string() }),
  "task.pause": z.object({ taskId: z.string() }),
  "task.resume": z.object({ taskId: z.string() }),
  "task.retry": z.object({ taskId: z.string() }),
  "approval.decide": z.object({
    approvalId: z.string(),
    choice: z.enum(["allowOnce", "alwaysAllowCapability", "reject"]),
  }),
  "settings.get": z.object({}),
  "settings.update": z.object({ patch: z.unknown() }), // deep partial, validated daemon-side
  "grants.list": z.object({}),
  "grants.grant": PermissionGrant.omit({ id: true, grantedAt: true }),
  "grants.revoke": z.object({ grantId: z.string() }),
  "history.list": z.object({ limit: z.number().int().min(1).max(200).default(50) }),
  "history.get": z.object({ taskId: z.string() }),
  "history.clear": z.object({ olderThanDays: z.number().int().min(0) }),
  "diag.snapshot": z.object({}),
  /**
   * Credential resolution: the daemon never sees stored keys at rest; it asks
   * the shell (which owns Windows Credential Manager) per call. Responses
   * arrive as `secret.value` and are never logged.
   */
  "secret.resolve": z.object({
    service: z.string().default("agent-island"),
    account: z.string(), // e.g. provider id
  }),
  /** Shell → daemon reply for `secret.resolve` (account echoed for correlation). */
  "secret.value": z.object({ account: z.string(), found: z.boolean(), secret: z.string().optional() }),
  "secret.set": z.object({
    service: z.string().default("agent-island"),
    account: z.string(),
    secret: z.string().min(1),
  }),
  "secret.delete": z.object({ service: z.string().default("agent-island"), account: z.string() }),
  shutdown: z.object({}),
} as const;

export type ShellToDaemonKind = keyof typeof ShellToDaemon;

/* ------------------------------------------------------------------ *
 * Daemon → Shell
 * ------------------------------------------------------------------ */

export const DaemonToShell = {
  ready: z.object({
    daemonVersion: z.string(),
    protocol: z.number().int(),
    dbPath: z.string(),
  }),
  "event.island": IslandEvent,
  "task.updated": AgentTask,
  "approval.requested": ApprovalRequest,
  "approval.settled": z.object({ approvalId: z.string(), accepted: z.boolean() }),
  "result.card": ResultCard,
  "settings.snapshot": AppSettings,
  "grants.snapshot": z.object({ grants: z.array(PermissionGrant) }),
  "history.result": z.object({ tasks: z.array(AgentTask), cards: z.array(ResultCard) }),
  "history.detail": z.object({
    task: AgentTask,
    card: ResultCard.optional(),
    audit: z.array(AuditEvent),
  }),
  "diag.report": z.object({
    daemonVersion: z.string(),
    nodeVersion: z.string(),
    uptimeMs: z.number(),
    dbPath: z.string(),
    dbSizeBytes: z.number(),
    activeTasks: z.number(),
    lastError: z.string().nullable(),
    toolCount: z.number(),
  }),
  "secret.settled": z.object({ ok: z.boolean(), message: z.string() }),
  /** Structured log line (already redacted; the shell writes it to its log). */
  log: z.object({
    level: z.enum(["debug", "info", "warn", "error"]),
    target: z.string(),
    message: z.string(),
    fields: z.record(z.string(), z.unknown()).optional(),
  }),
  error: z.object({ code: z.string(), message: z.string(), inReplyToKind: z.string().optional() }),
} as const;

export type DaemonToShellKind = keyof typeof DaemonToShell;

/* ------------------------------------------------------------------ *
 * Validation helpers
 * ------------------------------------------------------------------ */

const shellSchemas = ShellToDaemon as unknown as Record<string, z.ZodTypeAny>;
const daemonSchemas = DaemonToShell as unknown as Record<string, z.ZodTypeAny>;

export type ParsedMessage<K extends string> = { kind: K; msgId: string; inReplyTo?: string; payload: unknown };

/** Parse + validate an incoming envelope against a message table. */
export function parseMessage(
  raw: unknown,
  table: "shellToDaemon" | "daemonToShell",
): { ok: true; msg: ParsedMessage<string> } | { ok: false; error: string } {
  const env = Envelope.safeParse(raw);
  if (!env.success) return { ok: false, error: `envelope: ${env.error.message}` };
  const schemas = table === "shellToDaemon" ? shellSchemas : daemonSchemas;
  const schema = schemas[env.data.kind];
  if (!schema) {
    // Unknown kind: ignore for forward compatibility, but report to caller.
    return { ok: false, error: `unknown-kind:${env.data.kind}` };
  }
  const parsed = schema.safeParse(env.data.payload);
  if (!parsed.success) return { ok: false, error: `payload(${env.data.kind}): ${parsed.error.message}` };
  return {
    ok: true,
    msg: {
      kind: env.data.kind,
      msgId: env.data.msgId,
      inReplyTo: env.data.inReplyTo,
      payload: parsed.data,
    },
  };
}

export type { ApprovalRequest, IslandEvent, AgentTask };
