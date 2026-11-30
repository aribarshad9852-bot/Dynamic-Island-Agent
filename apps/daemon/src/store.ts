/**
 * SQLite persistence (WAL mode) for tasks, node runs, approvals, audit
 * events, grants, and settings. Uses node:sqlite (built into Node 22.5+,
 * no native compilation). Everything is local; nothing leaves the machine.
 */
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  AgentTask,
  ApprovalRequest,
  AuditEvent,
  NodeRunState,
  PermissionGrant,
} from "@agent-island/contracts";
import { AppSettings } from "@agent-island/contracts";

export interface StoredTask extends AgentTask {
  planJson?: string;
}

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 2000;

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  objective TEXT NOT NULL,
  safe_title TEXT NOT NULL,
  sensitive INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL,
  provider_id TEXT,
  progress_completed INTEGER,
  progress_total INTEGER,
  activity_label TEXT,
  failure_reason TEXT,
  plan_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS node_runs (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  state TEXT NOT NULL,
  title TEXT NOT NULL,
  result_label TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  started_at TEXT,
  finished_at TEXT,
  PRIMARY KEY (task_id, node_id)
);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  tool_id TEXT NOT NULL,
  tool_title TEXT NOT NULL,
  capability TEXT NOT NULL,
  summary TEXT NOT NULL,
  target TEXT NOT NULL,
  data_involved TEXT NOT NULL,
  consequence TEXT NOT NULL,
  decision_choice TEXT,
  decision_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  kind TEXT NOT NULL,
  task_id TEXT,
  node_id TEXT,
  summary TEXT NOT NULL,
  detail_json TEXT,
  input_hash TEXT,
  output_hash TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_task ON audit(task_id, ts);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit(ts);

CREATE TABLE IF NOT EXISTS grants (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  subject TEXT NOT NULL,
  scope TEXT,
  granted_at TEXT NOT NULL,
  source TEXT NOT NULL,
  dev_only INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS results (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  text TEXT NOT NULL,
  outputs_json TEXT NOT NULL,
  privacy TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks_v1_marker (dummy INTEGER);
`;

export class Store {
  readonly db: DatabaseSync;
  private dbPath: string;

  constructor(dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.dbPath = dbPath;
    this.db = new DatabaseSync(dbPath);
    this.db.exec(SCHEMA);
  }

  get path(): string {
    return this.dbPath;
  }

  /** Integrity + WAL verification used by diagnostics. */
  integrity(): { ok: boolean; journalMode: string } {
    const jm = this.db.prepare("PRAGMA journal_mode").get() as { journal_mode?: string } | undefined;
    const ic = this.db.prepare("PRAGMA integrity_check(1)").get() as { integrity_check?: string } | undefined;
    return {
      ok: ic?.integrity_check === "ok",
      journalMode: jm?.journal_mode ?? "?",
    };
  }

  /* ---------------- tasks ---------------- */

  upsertTask(task: AgentTask, planJson?: string): void {
    this.db
      .prepare(
        `INSERT INTO tasks (id, objective, safe_title, sensitive, state, provider_id,
            progress_completed, progress_total, activity_label, failure_reason, plan_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
            objective = excluded.objective,
            safe_title = excluded.safe_title,
            sensitive = excluded.sensitive,
            state = excluded.state,
            provider_id = excluded.provider_id,
            progress_completed = excluded.progress_completed,
            progress_total = excluded.progress_total,
            activity_label = excluded.activity_label,
            failure_reason = excluded.failure_reason,
            plan_json = COALESCE(excluded.plan_json, tasks.plan_json),
            updated_at = excluded.updated_at`,
      )
      .run(
        task.id,
        task.objective,
        task.safeTitle,
        task.sensitive ? 1 : 0,
        task.state,
        task.providerId ?? null,
        task.progress?.completed ?? null,
        task.progress?.total ?? null,
        task.activityLabel ?? null,
        task.failureReason ?? null,
        planJson ?? null,
        task.createdAt,
        task.updatedAt,
      );
    for (const run of task.nodeRuns) {
      this.upsertNodeRun(task.id, run);
    }
  }

  upsertNodeRun(taskId: string, run: Partial<NodeRunState> & { nodeId: string; state: NodeRunState["state"]; title?: string }): void {
    this.db
      .prepare(
        `INSERT INTO node_runs (task_id, node_id, state, title, result_label, attempts, started_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(task_id, node_id) DO UPDATE SET
            state = excluded.state,
            result_label = excluded.result_label,
            attempts = excluded.attempts,
            started_at = excluded.started_at,
            finished_at = excluded.finished_at`,
      )
      .run(taskId, run.nodeId, run.state, run.title ?? run.nodeId, run.resultLabel ?? null, run.attempts ?? 0, run.startedAt ?? null, run.finishedAt ?? null);
  }

  getTask(taskId: string): StoredTask | null {
    const row = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const nodeRuns = (
      this.db.prepare("SELECT * FROM node_runs WHERE task_id = ? ORDER BY rowid").all(taskId) as Array<Record<string, unknown>>
    ).map((r) => ({
      nodeId: String(r.node_id),
      state: String(r.state) as AgentTask["nodeRuns"][number]["state"],
      title: String(r.title),
      resultLabel: r.result_label ? String(r.result_label) : undefined,
      attempts: Number(r.attempts ?? 0),
      startedAt: r.started_at ? String(r.started_at) : undefined,
      finishedAt: r.finished_at ? String(r.finished_at) : undefined,
    }));
    return {
      id: String(row.id),
      objective: String(row.objective),
      safeTitle: String(row.safe_title),
      sensitive: Boolean(row.sensitive),
      state: String(row.state) as AgentTask["state"],
      providerId: row.provider_id ? String(row.provider_id) : undefined,
      progress:
        row.progress_total != null
          ? { completed: Number(row.progress_completed ?? 0), total: Number(row.progress_total) }
          : undefined,
      activityLabel: row.activity_label ? String(row.activity_label) : undefined,
      failureReason: row.failure_reason ? String(row.failure_reason) : undefined,
      planJson: row.plan_json ? String(row.plan_json) : undefined,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      nodeRuns: nodeRuns.map((n) => ({
        nodeId: n.nodeId,
        state: n.state,
        title: n.title,
        resultLabel: n.resultLabel,
      })),
    };
  }

  listTasks(limit = 50): StoredTask[] {
    const rows = this.db
      .prepare("SELECT id FROM tasks ORDER BY created_at DESC LIMIT ?")
      .all(limit) as Array<{ id: string }>;
    return rows.map((r) => this.getTask(r.id)!).filter(Boolean);
  }

  /** Tasks that were mid-flight at shutdown (resumable/cancellable). */
  interruptedTasks(): StoredTask[] {
    const rows = this.db
      .prepare(
        `SELECT id FROM tasks WHERE state IN ('queued','planning','awaitingApproval','running','paused','completing')`,
      )
      .all() as Array<{ id: string }>;
    return rows.map((r) => this.getTask(r.id)!).filter(Boolean);
  }

  deleteTasksOlderThan(days: number, now = Date.now()): number {
    if (days <= 0) return 0;
    const cutoff = new Date(now - days * 86_400_000).toISOString();
    const info = this.db
      .prepare("DELETE FROM tasks WHERE created_at < ? AND state IN ('complete','failed','cancelled')")
      .run(cutoff);
    this.db.prepare("DELETE FROM audit WHERE ts < ?").run(cutoff);
    return Number(info.changes);
  }

  /* ---------------- results ---------------- */

  saveResult(card: { taskId: string; title: string; text: string; outputs: unknown[]; privacy: string; createdAt: string }): void {
    this.db
      .prepare(
        `INSERT INTO results (task_id, title, text, outputs_json, privacy, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(task_id) DO UPDATE SET title = excluded.title, text = excluded.text,
           outputs_json = excluded.outputs_json, privacy = excluded.privacy, created_at = excluded.created_at`,
      )
      .run(card.taskId, card.title, card.text, JSON.stringify(card.outputs), card.privacy, card.createdAt);
  }

  getResult(taskId: string): { taskId: string; title: string; text: string; outputs: unknown[]; privacy: string; createdAt: string } | null {
    const row = this.db.prepare("SELECT * FROM results WHERE task_id = ?").get(taskId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      taskId: String(row.task_id),
      title: String(row.title),
      text: String(row.text),
      outputs: JSON.parse(String(row.outputs_json ?? "[]")) as unknown[],
      privacy: String(row.privacy),
      createdAt: String(row.created_at),
    };
  }

  listResults(limit = 50): Array<{ taskId: string; title: string; text: string; outputs: unknown[]; privacy: string; createdAt: string }> {
    const rows = this.db.prepare("SELECT task_id FROM results ORDER BY created_at DESC LIMIT ?").all(limit) as Array<{ task_id: string }>;
    return rows.map((r) => this.getResult(r.task_id)!).filter(Boolean);
  }

  /* ---------------- approvals ---------------- */

  saveApproval(approval: ApprovalRequest): void {
    this.db
      .prepare(
        `INSERT INTO approvals (id, task_id, node_id, tool_id, tool_title, capability, summary, target,
            data_involved, consequence, decision_choice, decision_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET decision_choice = excluded.decision_choice, decision_at = excluded.decision_at`,
      )
      .run(
        approval.id,
        approval.taskId,
        approval.nodeId,
        approval.toolId,
        approval.toolTitle,
        approval.capability,
        approval.summary,
        approval.target,
        approval.dataInvolved,
        approval.consequence,
        approval.decision?.choice ?? null,
        approval.decision?.decidedAt ?? null,
        approval.createdAt,
      );
  }

  /* ---------------- audit ---------------- */

  appendAudit(event: AuditEvent): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO audit (id, ts, kind, task_id, node_id, summary, detail_json, input_hash, output_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.id,
        event.ts,
        event.kind,
        event.taskId ?? null,
        event.nodeId ?? null,
        event.summary,
        event.detail ? JSON.stringify(event.detail) : null,
        event.inputHash ?? null,
        event.outputHash ?? null,
      );
  }

  listAudit(taskId: string, limit = 200): AuditEvent[] {
    const rows = this.db
      .prepare("SELECT * FROM audit WHERE task_id = ? ORDER BY ts LIMIT ?")
      .all(taskId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      ts: String(r.ts),
      kind: String(r.kind) as AuditEvent["kind"],
      taskId: r.task_id ? String(r.task_id) : undefined,
      nodeId: r.node_id ? String(r.node_id) : undefined,
      summary: String(r.summary),
      detail: r.detail_json ? (JSON.parse(String(r.detail_json)) as Record<string, unknown>) : undefined,
      inputHash: r.input_hash ? String(r.input_hash) : undefined,
      outputHash: r.output_hash ? String(r.output_hash) : undefined,
    }));
  }

  /* ---------------- grants ---------------- */

  saveGrant(grant: PermissionGrant): void {
    this.db
      .prepare(
        `INSERT INTO grants (id, kind, subject, scope, granted_at, source, dev_only)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET scope = excluded.scope, granted_at = excluded.granted_at, source = excluded.source`,
      )
      .run(grant.id, grant.kind, grant.subject, grant.scope ?? null, grant.grantedAt, grant.source, grant.devOnly ? 1 : 0);
  }

  deleteGrant(grantId: string): boolean {
    return Number(this.db.prepare("DELETE FROM grants WHERE id = ?").run(grantId).changes) > 0;
  }

  listGrants(): PermissionGrant[] {
    const rows = this.db.prepare("SELECT * FROM grants ORDER BY granted_at").all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      kind: String(r.kind) as PermissionGrant["kind"],
      subject: String(r.subject),
      scope: r.scope ? String(r.scope) : undefined,
      grantedAt: String(r.granted_at),
      source: String(r.source) as PermissionGrant["source"],
      devOnly: Boolean(r.dev_only),
    }));
  }

  /* ---------------- settings ---------------- */

  getSettings(): AppSettings | null {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'settings'").get() as { value?: string } | undefined;
    if (!row?.value) return null;
    try {
      return AppSettings.parse(JSON.parse(row.value));
    } catch {
      return null;
    }
  }

  saveSettings(settings: AppSettings): void {
    this.db
      .prepare("INSERT INTO meta (key, value) VALUES ('settings', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify(settings));
  }

  /** Close cleanly (checkpoint WAL) — used on shutdown and in tests. */
  close(): void {
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch {
      // best-effort
    }
    this.db.close();
  }
}

/** Default database location: $AGENT_ISLAND_DATA_DIR/agent-island.db. */
export function defaultDbPath(dataDir: string): string {
  return join(dataDir, "agent-island.db");
}
