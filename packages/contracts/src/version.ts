/**
 * Protocol and contract versioning.
 *
 * The daemon ↔ shell ↔ UI JSON-lines protocol is versioned. The shell and
 * daemon perform a `hello` handshake on startup and refuse to talk if the
 * major version differs (see `PROTOCOL_VERSION` and `isCompatibleProtocol`).
 */
export const PROTOCOL_VERSION = 1;

/** Returns true when two protocol majors are wire-compatible. */
export function isCompatibleProtocol(majorA: number, majorB: number): boolean {
  return Math.trunc(majorA) === Math.trunc(majorB);
}

/**
 * Identifier helpers. IDs are plain strings on the wire (Rust/serde friendly)
 * but branded in TypeScript so callers cannot mix a task id with a node id.
 */
declare const brand: unique symbol;
export type Brand<T, B extends string> = T & { readonly [brand]: B };

export type TaskId = Brand<string, "TaskId">;
export type NodeId = Brand<string, "NodeId">;
export type ApprovalId = Brand<string, "ApprovalId">;
export type AuditId = Brand<string, "AuditId">;
export type GrantId = Brand<string, "GrantId">;

export const asTaskId = (s: string) => s as TaskId;
export const asNodeId = (s: string) => s as NodeId;
export const asApprovalId = (s: string) => s as ApprovalId;
export const asGrantId = (s: string) => s as GrantId;

/** Monotonic-ish id generator: time-ordered, url-safe, dependency-free. */
export function newId(prefix: string): string {
  const t = Date.now().toString(36);
  const r = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${t}${r}`;
}
