/**
 * End-to-end daemon integration test: spawn the real compiled daemon
 * (dist/main.js), speak the versioned JSON-lines protocol over stdio, run a
 * complete mock task, verify every frame kind, then shut down cleanly.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const daemonEntry = join(dirname(fileURLToPath(import.meta.url)), "../dist/main.js");
const dataDir = mkdtempSync(join(tmpdir(), "agent-island-e2e-"));

interface Frame {
  v: number;
  kind: string;
  msgId: string;
  payload: Record<string, unknown>;
}

let child: ChildProcess;
const frames: Frame[] = [];
let nextId = 0;

function send(kind: string, payload: Record<string, unknown>): void {
  const frame = JSON.stringify({ v: 1, kind, msgId: `test-${nextId++}`, payload });
  child.stdin!.write(`${frame}\n`);
}

function untilFrames(pred: (f: Frame) => boolean, timeoutMs = 12_000): Promise<Frame> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      const found = frames.find(pred);
      if (found) return resolve(found);
      if (Date.now() - start > timeoutMs) return reject(new Error(`frame not seen: frames=${frames.map((f) => f.kind).join(",")}`));
      setTimeout(tick, 30);
    };
    tick();
  });
}

beforeAll(() => {
  mkdirSync(join(dataDir, "dev-files"), { recursive: true });
  writeFileSync(join(dataDir, "dev-files", "alpha.md"), "# Alpha\n");
  writeFileSync(join(dataDir, "dev-files", "beta.md"), "# Beta\n");

  child = spawn(process.execPath, [daemonEntry], {
    env: { ...process.env, AGENT_ISLAND_DATA_DIR: dataDir },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdout!.setEncoding("utf8");
  let buffer = "";
  child.stdout!.on("data", (chunk: string) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      const parsed = JSON.parse(line) as Frame;
      frames.push(parsed);
    }
  });
  child.stderr!.setEncoding("utf8");
  child.stderr!.on("data", (d: string) => process.stderr.write(`[daemon-err] ${d}`));

  send("hello", {
    shellVersion: "test-runner",
    platform: "linux",
    protocol: 1,
    dataDir,
    devMode: true,
  });
});

afterAll(() => {
  child.stdin?.end();
  child.kill("SIGKILL");
  rmSync(dataDir, { recursive: true, force: true });
});

describe("daemon end-to-end (spawned process, stdio protocol)", () => {
  it("handshakes and reports ready with the database path", async () => {
    const ready = await untilFrames((f) => f.kind === "ready");
    expect(ready.payload.protocol).toBe(1);
    expect(String(ready.payload.dbPath)).toContain(dataDir);
  }, 15_000);

  it("runs a full read-only task: planning → running → complete with a result card", async () => {
    send("task.create", { objective: "research my project files and summarize", origin: "text", sensitive: false });
    await untilFrames((f) => f.kind === "event.island" && (f.payload as { state: string }).state === "planning");
    await untilFrames((f) => f.kind === "event.island" && (f.payload as { state: string }).state === "running");
    await untilFrames((f) => f.kind === "result.card");
    const complete = await untilFrames((f) => f.kind === "task.updated" && (f.payload as { state: string }).state === "complete");
    const task = complete.payload as { nodeRuns: Array<{ state: string }>; progress: { completed: number; total: number } };
    expect(task.nodeRuns.length).toBeGreaterThan(0);
    expect(task.progress.completed).toBe(task.progress.total);
  }, 15_000);

  it("gates write tools behind an approval card and honors allowOnce", async () => {
    send("task.create", { objective: "draft a note about the quarterly plan", origin: "text", sensitive: false });
    const approval = await untilFrames((f) => f.kind === "approval.requested");
    const spec = approval.payload as { toolId: string; capability: string; target: string; dataInvolved: string; consequence: string; id: string };
    expect(spec.toolId).toBe("notes.draft");
    expect(spec.capability).toBe("write");
    // The card states what/where/data — the consent contract.
    expect(spec.target.length).toBeGreaterThan(0);
    expect(spec.dataInvolved.length).toBeGreaterThan(0);
    expect(spec.consequence.length).toBeGreaterThan(0);

    // Task is frozen at awaitingApproval.
    await untilFrames((f) => f.kind === "task.updated" && (f.payload as { state: string }).state === "awaitingApproval");

    send("approval.decide", { approvalId: spec.id, choice: "allowOnce" });
    await untilFrames((f) => f.kind === "approval.settled" && (f.payload as { accepted: boolean }).accepted);
    await untilFrames((f) => f.kind === "task.updated" && (f.payload as { state: string }).state === "complete");
    // The draft file exists on disk in the drafts folder.
    const drafts = readdirSync(join(dataDir, "drafts"));
    expect(drafts.length).toBeGreaterThan(0);
  }, 20_000);

  it("serves history and diagnostics", async () => {
    send("history.list", { limit: 20 });
    const history = await untilFrames((f) => f.kind === "history.result");
    const payload = history.payload as { tasks: Array<{ state: string }> };
    expect(payload.tasks.length).toBeGreaterThanOrEqual(2);
    expect(payload.tasks.some((t) => t.state === "complete")).toBe(true);

    send("diag.snapshot", {});
    const diag = await untilFrames((f) => f.kind === "diag.report");
    const report = diag.payload as { dbPath: string; dbSizeBytes: number; toolCount: number; activeTasks: number };
    expect(report.dbPath).toContain(dataDir);
    expect(report.toolCount).toBe(4);
    expect(report.activeTasks).toBe(0);
  }, 15_000);

  it("persists across a simulated restart (SQLite survives clean shutdown)", async () => {
    send("shutdown", {});
    await new Promise<void>((resolve) => {
      child.on("exit", () => resolve());
    });
    // The database file exists; a clean shutdown checkpoints (and removes)
    // the WAL sidecar — that is expected SQLite behavior, not data loss.
    expect(existsSync(join(dataDir, "agent-island.db"))).toBe(true);

    // Restart and read history back.
    child = spawn(process.execPath, [daemonEntry], {
      env: { ...process.env, AGENT_ISLAND_DATA_DIR: dataDir },
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stdout!.setEncoding("utf8");
    let buffer = "";
    child.stdout!.on("data", (chunk: string) => {
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) frames.push(JSON.parse(line) as Frame);
      }
    });
    child.stderr!.setEncoding("utf8");
    child.stderr!.on("data", (d: string) => process.stderr.write(`[daemon-err2] ${d}`));
    send("hello", { shellVersion: "test-runner", platform: "linux", protocol: 1, dataDir, devMode: true });
    await untilFrames((f) => f.kind === "ready");
    send("history.list", { limit: 20 });
    const history = await untilFrames((f) => f.kind === "history.result" && f.msgId !== frames.find((x) => x.kind === "history.result")?.msgId);
    const payload = history.payload as { tasks: Array<{ state: string }> };
    expect(payload.tasks.length).toBeGreaterThanOrEqual(2);
  }, 20_000);
});
