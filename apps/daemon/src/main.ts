/**
 * Agent Island daemon entry point.
 *
 * Runs as a child process of the Tauri shell, speaking the versioned
 * JSON-lines protocol over stdio (see packages/contracts/src/ipc.ts).
 * Owns: SQLite (WAL) persistence, the task engine, the provider gateway,
 * grants, settings, and audit history. Never touches the OS keychain —
 * credential resolution round-trips through the shell.
 */
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  AppSettings,
  PermissionGrant,
  redactAndClamp,
  type AgentTask,
  type ResultCard,
} from "@agent-island/contracts";
import { PROTOCOL_VERSION } from "@agent-island/contracts";
import { TaskEngine, type EngineEvents } from "./engine.js";
import { ProtocolWriter, createReader, type ParsedFrame } from "./protocol.js";
import { Store, defaultDbPath } from "./store.js";
import { buildGateway, type SecretResolver } from "./providers/gateway.js";

const DAEMON_VERSION = "0.1.0";

/* ------------------------------------------------------------------ *
 * State
 * ------------------------------------------------------------------ */

let store: Store;
let engine: TaskEngine;
let settings: AppSettings = AppSettings.parse({});
let devMode = false;
let startedAt = Date.now();
let lastError: string | null = null;
let stopping = false;

const pendingSecrets = new Map<string, (secret: string | null) => void>();
const secretWaiters = new Map<string, number>(); // account → request time

let out: ProtocolWriter;

/* ------------------------------------------------------------------ *
 * Secret resolution (round-trip through the shell's keychain)
 * ------------------------------------------------------------------ */

const resolveSecret: SecretResolver = (account: string): Promise<string | null> =>
  new Promise((resolve) => {
    // Already-known keys resolve immediately for a short window; each call
    // re-asks the shell so keys are never cached longer than a task.
    if (secretWaiters.has(account)) {
      resolve(null);
      return;
    }
    const key = `secret-${account}`;
    pendingSecrets.set(key, (secret) => resolve(secret ?? null));
    secretWaiters.set(account, Date.now());
    out.send("secret.resolve", { service: "agent-island", account });
    // Fail safe after 5s: no key rather than a hung workflow.
    setTimeout(() => {
      if (pendingSecrets.has(key)) {
        pendingSecrets.delete(key);
        secretWaiters.delete(account);
        resolve(null);
      }
    }, 5_000);
  });

/* ------------------------------------------------------------------ *
 * Engine events → shell frames
 * ------------------------------------------------------------------ */

const engineEvents: EngineEvents = {
  island: (event) => out.send("event.island", event),
  task: (task) => out.send("task.updated", task),
  approval: (approval) => out.send("approval.requested", approval),
  approvalSettled: (approvalId, accepted) => out.send("approval.settled", { approvalId, accepted }),
  result: (card) => out.send("result.card", card),
  toast: (level, title, body) => out.send("toast", { level, title, body }),
  log: (level, message) => out.send("log", { level, target: "engine", message: redactAndClamp(message, 500) }),
};

/* ------------------------------------------------------------------ *
 * Settings + grants
 * ------------------------------------------------------------------ */

function loadSettings(): AppSettings {
  const stored = store.getSettings();
  settings = stored ?? AppSettings.parse({});
  return settings;
}

function persistSettings(next: AppSettings): void {
  settings = next;
  store.saveSettings(next);
  out.send("settings.snapshot", next);
}

function devFolderGrant(dataDir: string): PermissionGrant {
  // Development grant: the daemon's own data folder only, clearly flagged.
  const folder = join(dataDir, "dev-files");
  mkdirSync(folder, { recursive: true });
  return {
    id: "grant_dev_folder",
    kind: "folderRead",
    subject: folder,
    grantedAt: new Date().toISOString(),
    source: "onboarding",
    devOnly: true,
  };
}

/* ------------------------------------------------------------------ *
 * Message handling
 * ------------------------------------------------------------------ */

function onFrame(frame: ParsedFrame): void {
  const p = frame.payload as Record<string, unknown>;
  switch (frame.kind) {
    case "hello": {
      const protocol = Number(p.protocol ?? 0);
      if (Math.trunc(protocol) !== PROTOCOL_VERSION) {
        out.send("error", {
          code: "protocol-mismatch",
          message: `shell protocol v${protocol} != daemon v${PROTOCOL_VERSION}`,
        });
        process.exit(2);
      }
      devMode = Boolean(p.devMode);
      const dataDir = String(p.dataDir ?? process.env.AGENT_ISLAND_DATA_DIR ?? ".");
      store = new Store(defaultDbPath(dataDir));
      loadSettings();

      // Development folder grant (honored only in dev mode by the policy engine).
      const devGrant = devFolderGrant(dataDir);
      if (!store.listGrants().some((g) => g.id === devGrant.id)) {
        store.saveGrant(devGrant);
      }
      // Retention cleanup.
      if (settings.privacy.historyRetentionDays > 0) {
        const removed = store.deleteTasksOlderThan(settings.privacy.historyRetentionDays);
        if (removed > 0) {
          engineEvents.log("info", `Retention: removed ${removed} old task(s)`);
        }
      }

      engine = new TaskEngine(
        store,
        () =>
          buildGateway({
            providerId: settings.provider.active,
            resolveSecret,
            model: settings.provider.model,
            baseUrl: settings.provider.baseUrl,
          }),
        engineEvents,
        () => settings,
        devMode,
        dataDir,
      );
      const recovered = engine.recoverInterrupted();
      if (recovered.cancelled + recovered.resumed > 0) {
        engineEvents.log("info", `Recovery: ${recovered.cancelled} cancelled, ${recovered.resumed} resumed`);
      }
      out.send("ready", {
        daemonVersion: DAEMON_VERSION,
        protocol: PROTOCOL_VERSION,
        dbPath: store.path,
      });
      break;
    }

    case "task.create": {
      const objective = String(p.objective ?? "");
      if (!objective.trim()) {
        out.send("error", { code: "empty-objective", message: "task.create requires an objective" });
        return;
      }
      void engine.createTask(objective, String(p.origin ?? "text"), Boolean(p.sensitive));
      break;
    }

    case "task.cancel": {
      const ok = engine.cancelTask(String(p.taskId));
      if (!ok) out.send("error", { code: "unknown-task", message: "task not found or already settled" });
      break;
    }

    case "task.pause": {
      engine.pauseTask(String(p.taskId));
      break;
    }

    case "task.resume": {
      engine.resumeTask(String(p.taskId));
      break;
    }

    case "task.retry": {
      void engine.retryTask(String(p.taskId));
      break;
    }

    case "tasks.pauseAll": {
      const n = engine.pauseAll();
      engineEvents.log("info", `Paused ${n} task(s) from tray`);
      break;
    }

    case "tasks.resumeAll": {
      const n = engine.resumeAll();
      engineEvents.log("info", `Resumed ${n} task(s) from tray`);
      break;
    }

    case "approval.decide": {
      const choice = String(p.choice) as "allowOnce" | "alwaysAllowCapability" | "reject";
      if (!["allowOnce", "alwaysAllowCapability", "reject"].includes(choice)) {
        out.send("error", { code: "invalid-choice", message: "approval choice must be allowOnce | alwaysAllowCapability | reject" });
        return;
      }
      void engine.decideApproval(String(p.approvalId), choice);
      break;
    }

    case "settings.get": {
      out.send("settings.snapshot", settings);
      break;
    }

    case "settings.update": {
      try {
        // Deep-merge the patch over current settings, then validate strictly.
        const patch = (p.patch ?? {}) as Record<string, unknown>;
        const merged = deepMerge(settings, patch);
        const next = AppSettings.parse(merged);
        persistSettings(next);
        engineEvents.log("info", "Settings updated");
      } catch (err) {
        out.send("error", { code: "invalid-settings", message: redactAndClamp((err as Error).message) });
      }
      break;
    }

    case "grants.list": {
      out.send("grants.snapshot", { grants: store.listGrants() });
      break;
    }

    case "grants.grant": {
      const grant: PermissionGrant = {
        id: `grant_${String(p.subject ?? "manual")}_${String(p.scope ?? "")}`.replace(/\s+/g, "_"),
        kind: (p.kind as PermissionGrant["kind"]) ?? "folderRead",
        subject: String(p.subject ?? ""),
        scope: p.scope ? String(p.scope) : undefined,
        grantedAt: new Date().toISOString(),
        source: "settings",
        devOnly: false,
      };
      if (!grant.subject) {
        out.send("error", { code: "invalid-grant", message: "grant requires a subject" });
        return;
      }
      store.saveGrant(grant);
      out.send("grants.snapshot", { grants: store.listGrants() });
      break;
    }

    case "grants.revoke": {
      store.deleteGrant(String(p.grantId));
      out.send("grants.snapshot", { grants: store.listGrants() });
      break;
    }

    case "history.list": {
      const limit = Number(p.limit ?? 50);
      const tasks = store.listTasks(limit) as AgentTask[];
      const cards = store.listResults(limit);
      out.send("history.result", { tasks, cards: cards as ResultCard[] });
      break;
    }

    case "history.get": {
      const taskId = String(p.taskId);
      const task = store.getTask(taskId);
      const card = store.getResult(taskId);
      const audit = store.listAudit(taskId);
      if (!task) {
        out.send("error", { code: "unknown-task", message: `no task ${taskId}` });
        return;
      }
      out.send("history.detail", { task, ...(card ? { card } : {}), audit });
      break;
    }

    case "history.clear": {
      const removed = store.deleteTasksOlderThan(Number(p.olderThanDays ?? settings.privacy.historyRetentionDays));
      engineEvents.log("info", `History cleared: ${removed} task(s) removed`);
      break;
    }

    case "diag.snapshot": {
      const integrity = store.integrity();
      out.send("diag.report", {
        daemonVersion: DAEMON_VERSION,
        nodeVersion: process.version,
        uptimeMs: Date.now() - startedAt,
        dbPath: store.path,
        dbSizeBytes: statSync(store.path).size,
        activeTasks: engine.activeTasks(),
        lastError,
        toolCount: engine.tools.size,
        // Extra integrity info (honest diagnostics).
        journalMode: integrity.journalMode,
      });
      break;
    }

    case "secret.value": {
      // Response to our secret.resolve; resolve the pending waiter.
      const account = String(p.account ?? "");
      const key = `secret-${account}`;
      const waiter = pendingSecrets.get(key);
      if (waiter) {
        pendingSecrets.delete(key);
        secretWaiters.delete(account);
        waiter(p.found ? String(p.secret) : null);
      }
      break;
    }

    case "shutdown": {
      stopping = true;
      engine?.stop();
      out.send("log", { level: "info", target: "daemon", message: "shutting down" });
      store?.close();
      process.exit(0);
      break;
    }

    default:
      // Unknown kinds within the same major version are ignored.
      break;
  }
}

function deepMerge<T>(base: T, patch: Record<string, unknown>): T {
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === "object" && !Array.isArray(v) && typeof out[k] === "object" && out[k] !== null) {
      out[k] = deepMerge(out[k], v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out as T;
}

/* ------------------------------------------------------------------ *
 * Boot
 * ------------------------------------------------------------------ */

out = new ProtocolWriter((line) => {
  process.stdout.write(`${line}\n`);
});

createReader(process.stdin, onFrame, (message) => {
  lastError = message;
  out.send("log", { level: "warn", target: "protocol", message });
});

process.on("uncaughtException", (err) => {
  lastError = redactAndClamp(err.message, 200);
  out.send("error", { code: "uncaught", message: lastError });
  if (stopping) process.exit(1);
});

process.on("SIGTERM", () => {
  engine?.stop();
  store?.close();
  process.exit(0);
});

// Keep the event loop alive while waiting for frames.
setInterval(() => {
  if (stopping) process.exit(0);
}, 60_000).unref();
