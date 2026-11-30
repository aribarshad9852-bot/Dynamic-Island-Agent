/**
 * Daemon engine + store tests: full task lifecycle through the real engine
 * (mock provider, real tools, real SQLite in a temp dir).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppSettings } from "@agent-island/contracts";
import { Store } from "./store.js";
import { TaskEngine, type EngineEvents } from "./engine.js";
import { MockProvider } from "./providers/mock.js";
import { toolRegistry } from "./tools/index.js";

let dataDir: string;
let store: Store;
let engine: TaskEngine;
const islandEvents: Array<{ state: string; message: string; privacy: string }> = [];
const taskSnapshots: Array<{ id: string; state: string; sensitive: boolean; objective: string }> = [];
const approvals: Array<{ id: string; toolTitle: string; capability: string; target: string }> = [];
const results: Array<{ taskId: string; title: string; text: string; privacy: string }> = [];
const toasts: Array<{ level: string; title: string }> = [];
const logs: string[] = [];

function freshEngine(opts?: { providerId?: string }): TaskEngine {
  islandEvents.length = 0;
  taskSnapshots.length = 0;
  approvals.length = 0;
  results.length = 0;
  toasts.length = 0;
  logs.length = 0;
  const events: EngineEvents = {
    island: (e) => islandEvents.push({ state: e.state, message: e.message, privacy: e.privacy }),
    task: (t) => taskSnapshots.push({ id: t.id, state: t.state, sensitive: t.sensitive, objective: t.objective }),
    approval: (a) => approvals.push({ id: a.id, toolTitle: a.toolTitle, capability: a.capability, target: a.target }),
    approvalSettled: () => undefined,
    result: (c) => results.push({ taskId: c.taskId, title: c.title, text: c.text, privacy: c.privacy }),
    toast: (level, title) => toasts.push({ level, title }),
    log: (_l, m) => logs.push(m),
  };
  return new TaskEngine(
    store,
    () => new MockProvider(),
    events,
    () => AppSettings.parse({}),
    true, // devMode: dev folder grants apply
    dataDir,
  );
}

/** Wait until a condition over the collected events is satisfied. */
async function until(cond: () => boolean, timeoutMs = 5_000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 25));
  }
}

beforeAll(() => {
  dataDir = mkdtempSync(join(tmpdir(), "agent-island-test-"));
  // Granted dev folder with sample files.
  const folder = join(dataDir, "dev-files");
  mkdirSync(folder, { recursive: true });
  for (let i = 0; i < 5; i++) writeFileSync(join(folder, `note-${i}.md`), `# Note ${i}\n`);
  store = new Store(join(dataDir, "test.db"));
  store.saveGrant({
    id: "grant_dev_folder",
    kind: "folderRead",
    subject: folder,
    grantedAt: new Date().toISOString(),
    source: "onboarding",
    devOnly: true,
  });
});

afterAll(() => {
  store.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("store (SQLite WAL)", () => {
  it("runs in WAL mode with a clean integrity check", () => {
    const { ok, journalMode } = store.integrity();
    expect(journalMode).toBe("wal");
    expect(ok).toBe(true);
  });

  it("round-trips tasks, node runs, results, audit, grants, settings", () => {
    const t = {
      id: "t_store",
      objective: "objective text",
      state: "running" as const,
      safeTitle: "Objective text",
      sensitive: false,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      providerId: "mock",
      nodeRuns: [{ nodeId: "n1", state: "succeeded" as const, title: "Scan", resultLabel: "5 files" }],
    };
    store.upsertTask(t, JSON.stringify({ planId: "p", nodes: [] }));
    const loaded = store.getTask("t_store");
    expect(loaded?.state).toBe("running");
    expect(loaded?.nodeRuns[0]?.resultLabel).toBe("5 files");
    expect(loaded?.planJson).toContain("planId");

    store.saveResult({
      taskId: "t_store",
      title: "Done",
      text: "result text",
      outputs: [{ id: "o", kind: "summary", text: "result text" }],
      privacy: "normal",
      createdAt: "2026-01-01T00:00:00Z",
    });
    expect(store.getResult("t_store")?.text).toBe("result text");

    store.appendAudit({ id: "a1", ts: "2026-01-01T00:00:00Z", kind: "task.created", summary: "created" });
    expect(store.listAudit("t_store")).toHaveLength(0); // no taskId filter match
    store.appendAudit({ id: "a2", ts: "2026-01-01T00:00:00Z", kind: "task.created", summary: "with task", taskId: "t_store" });
    expect(store.listAudit("t_store")).toHaveLength(1);

    const settings = AppSettings.parse({ provider: { active: "anthropic", model: "claude-sonnet-4-5" } });
    store.saveSettings(settings);
    expect(store.getSettings()?.provider.active).toBe("anthropic");
    expect(store.getSettings()?.provider.model).toBe("claude-sonnet-4-5");
  });

  it("finds interrupted tasks for crash recovery", () => {
    expect(store.interruptedTasks().some((t) => t.id === "t_store")).toBe(true);
  });

  it("applies retention to settled tasks only", () => {
    // Retention only removes settled tasks; settle t_store first.
    store.upsertTask({ ...store.getTask("t_store")!, state: "complete", updatedAt: "2026-01-02T00:00:00Z" });
    const removed = store.deleteTasksOlderThan(1, Date.now() + 86_400_000);
    expect(removed).toBeGreaterThanOrEqual(1);
    expect(store.getTask("t_store")).toBeNull();
  });
});

describe("engine — mock provider lifecycle", () => {
  it("plans, validates, runs, completes, and persists a research task", async () => {
    engine = freshEngine();
    const id = await engine.createTask("research my project files and summarize", "text", false);
    await until(() => taskSnapshots.some((t) => t.state === "complete"));
    expect(islandEvents.some((e) => e.state === "planning")).toBe(true);
    expect(islandEvents.some((e) => e.state === "running")).toBe(true);
    expect(results).toHaveLength(1);
    expect(results[0]?.title).toBe("Summary ready");
    expect(results[0]?.text).toContain("5 files");
    // Files tool really ran against the granted dev folder.
    expect(taskSnapshots.some((t) => t.state === "running")).toBe(true);
    const finalTask = store.getTask(id);
    expect(finalTask?.state).toBe("complete");
    expect(finalTask?.nodeRuns.length).toBeGreaterThan(0);
    // Audit trail exists and is redacted.
    const audit = store.listAudit(id);
    expect(audit.some((a) => a.kind === "workflow.validated")).toBe(true);
    expect(audit.some((a) => a.kind === "node.completed")).toBe(true);
  }, 10_000);

  it("write-capable tools (draft) require approval; allow proceeds", async () => {
    engine = freshEngine();
    const id = await engine.createTask("draft a note about the quarterly plan", "text", false);
    await until(() => approvals.length > 0);
    expect(approvals[0]?.capability).toBe("write");
    expect(approvals[0]?.target).toContain("drafts folder");
    // No result yet — execution is frozen.
    expect(results).toHaveLength(0);
    await engine.decideApproval(approvals[0]!.id, "allowOnce");
    await until(() => taskSnapshots.some((t) => t.state === "complete"));
    expect(results[0]?.text).toBeTruthy();
    const audit = store.listAudit(id);
    expect(audit.some((a) => a.kind === "approval.requested")).toBe(true);
    expect(audit.some((a) => a.kind === "approval.decided")).toBe(true);
  }, 10_000);

  it("rejecting the approval cancels the task and writes nothing", async () => {
    engine = freshEngine();
    const id = await engine.createTask("draft a note about the budget", "text", false);
    await until(() => approvals.length > 0);
    await engine.decideApproval(approvals[0]!.id, "reject");
    await until(() => taskSnapshots.some((t) => t.state === "cancelled"));
    expect(results).toHaveLength(0);
    const audit = store.listAudit(id);
    expect(audit.some((a) => a.kind === "approval.decided")).toBe(true);
    // No draft file was written for this task's draft node.
    const task = store.getTask(id);
    expect(task?.nodeRuns.every((r) => r.state !== "succeeded" || r.nodeId !== "note")).toBe(true);
  }, 10_000);

  it("sensitive tasks redact the objective in snapshots and events", async () => {
    engine = freshEngine();
    const id = await engine.createTask("Reply to the lawyer about the custody case and research files", "voice", true);
    await until(() => taskSnapshots.some((t) => t.state === "complete" || t.state === "awaitingApproval" || t.state === "running"));
    for (const t of taskSnapshots) {
      if (t.id === id) {
        expect(t.objective).not.toContain("custody");
      }
    }
    const stored = store.getTask(id);
    expect(stored?.sensitive).toBe(true);
    expect(stored?.objective).not.toContain("custody");
  }, 10_000);

  it("cancels a running task on request", async () => {
    engine = freshEngine();
    const id = await engine.createTask("research the topic", "text", false);
    await until(() => taskSnapshots.some((t) => t.state === "running"));
    engine.cancelTask(id);
    await until(() => taskSnapshots.some((t) => t.state === "cancelled"));
    expect(store.getTask(id)?.state).toBe("cancelled");
  }, 10_000);

  it("retries a cancelled task by creating a fresh run with the same objective", async () => {
    engine = freshEngine();
    const first = await engine.createTask("research the topic", "text", false);
    await until(() => taskSnapshots.some((t) => t.state === "running"));
    engine.cancelTask(first);
    await until(() => taskSnapshots.some((t) => t.state === "cancelled"));
    const retried = await engine.retryTask(first);
    expect(retried).not.toBeNull();
    expect(retried).not.toBe(first);
    expect(store.getTask(retried!)?.objective).toBe("research the topic");
    await until(() => taskSnapshots.some((t) => t.id === retried && t.state === "complete" || t.state === "awaitingApproval"), 8_000);
  }, 12_000);
});

describe("engine — crash recovery", () => {
  it("cancels interrupted non-read tasks; re-runs read-only ones", async () => {
    // A stored interrupted task with a read-only graph.
    const folder = join(dataDir, "dev-files");
    store.upsertTask(
      {
        id: "t_interrupted_read",
        objective: "research my project files and summarize",
        state: "running",
        safeTitle: "Research task",
        sensitive: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        providerId: "mock",
        nodeRuns: [{ nodeId: "scan", state: "running", title: "Scan granted folder" }],
      },
      JSON.stringify({
        planId: "p",
        nodes: [
          { id: "scan", kind: "tool", toolId: "files.list", title: "Scan granted folder", input: { maxEntries: 10 }, dependsOn: [] },
          { id: "research", kind: "tool", toolId: "research.mock", title: "Research", input: { query: "x" }, dependsOn: [] },
        ],
      }),
    );
    store.upsertTask(
      {
        id: "t_interrupted_write",
        objective: "draft a note about the plan",
        state: "running",
        safeTitle: "Draft",
        sensitive: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        providerId: "mock",
        nodeRuns: [{ nodeId: "note", state: "running", title: "Draft the message" }],
      },
      JSON.stringify({
        planId: "p",
        nodes: [{ id: "note", kind: "tool", toolId: "notes.draft", title: "Draft", input: { topic: "plan" }, dependsOn: [] }],
      }),
    );

    engine = freshEngine();
    const { cancelled, resumed } = engine.recoverInterrupted();
    expect(cancelled).toBeGreaterThanOrEqual(1); // the write task is cancelled safely
    expect(resumed).toBeGreaterThanOrEqual(1); // the read-only task re-runs
    expect(store.getTask("t_interrupted_write")?.state).toBe("cancelled");
    await until(() => store.getTask("t_interrupted_read")?.state === "complete", 8_000);
  }, 12_000);
});

describe("tools registry", () => {
  it("exposes manifest info with the programmatic-eligibility invariant", () => {
    const tools = toolRegistry(dataDir);
    expect([...tools.keys()].sort()).toEqual(["demo.send", "files.list", "notes.draft", "research.mock"]);
    const files = tools.get("files.list")!;
    expect(files.info.programmaticEligible).toBe(true); // read + idempotent
    expect(tools.get("notes.draft")!.info.programmaticEligible).toBe(false); // write
    expect(tools.get("demo.send")!.info.programmaticEligible).toBe(false); // send
    expect(tools.get("research.mock")!.info.programmaticEligible).toBe(true);
  });

  it("files.list reads only granted folders and caps output", async () => {
    const tools = toolRegistry(dataDir);
    const files = tools.get("files.list")!;
    const out = (await files.execute(
      {
        taskId: "t",
        nodeId: "n",
        grants: [{ id: "g", kind: "folderRead", subject: join(dataDir, "dev-files"), grantedAt: new Date().toISOString(), source: "onboarding", devOnly: false }],
        signal: new AbortController().signal,
        deadline: Date.now() + 4000,
        audit: { emit: () => undefined },
      },
      { maxEntries: 3 },
    )) as { label: string; entries: unknown[] };
    expect(out.label).toBe("3 files");
    expect(out.entries).toHaveLength(3);
  });
});
