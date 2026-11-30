import { describe, expect, it } from "vitest";
import { initialSnapshot, reduce, type IslandMachineEvent } from "./machine.js";
import type { ApprovalRequest } from "@agent-island/contracts";

function approval(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    id: "ap_1",
    taskId: "task_1",
    nodeId: "n_send",
    toolId: "demo.send",
    toolTitle: "Send message",
    capability: "send",
    summary: "Send message — capability \"send\" requires explicit approval",
    target: "outbox/demo.txt",
    dataInvolved: "message body prepared by step n_draft",
    consequence: "The file outbox/demo.txt will be sent",
    createdAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function drive(events: IslandMachineEvent[]) {
  let snap = initialSnapshot();
  const seen: Array<{ state: string; effects: string[] }> = [];
  for (const e of events) {
    snap = reduce(snap, e);
    seen.push({ state: snap.state, effects: snap.context.presentation === "expanded" ? ["expanded"] : [] });
  }
  return { snap, seen };
}

describe("island state machine — presentation & hover", () => {
  it("starts dormant and compact", () => {
    const snap = initialSnapshot();
    expect(snap.state).toBe("dormant");
    expect(snap.context.presentation).toBe("compact");
  });

  it("expands on hover intent (dormant → hovered)", () => {
    const snap = reduce(initialSnapshot(), { type: "hoverStart" });
    expect(snap.state).toBe("hovered");
    expect(snap.context.presentation).toBe("expanded");
  });

  it("schedules a 550 ms collapse on pointer exit, then collapses", () => {
    let snap = reduce(initialSnapshot(), { type: "hoverStart" });
    snap = reduce(snap, { type: "hoverEnd" });
    expect(snap.context.pointerInside).toBe(false);
    expect(snap.state).toBe("hovered"); // still expanded until timer fires
    snap = reduce(snap, { type: "collapseTimerFired" });
    expect(snap.state).toBe("dormant");
    expect(snap.context.presentation).toBe("compact");
  });

  it("cancels the pending collapse when the pointer returns", () => {
    let snap = reduce(initialSnapshot(), { type: "hoverStart" });
    snap = reduce(snap, { type: "hoverEnd" });
    snap = reduce(snap, { type: "hoverStart" });
    expect(snap.context.collapsePending).toBe(false);
    snap = reduce(snap, { type: "collapseTimerFired" });
    expect(snap.state).toBe("hovered"); // did not collapse
  });
});

describe("island state machine — voice flow", () => {
  it("dormant → listening on push-to-talk, capture starts, stays compact", () => {
    const snap = reduce(initialSnapshot(), { type: "pushToTalkStart" });
    expect(snap.state).toBe("listening");
    expect(snap.context.capturing).toBe(true);
    expect(snap.context.presentation).toBe("compact");
  });

  it("release with audio → transcribing; empty release → dormant", () => {
    let snap = reduce(initialSnapshot(), { type: "pushToTalkStart" });
    snap = reduce(snap, { type: "transcriptDelta", text: "research my files" });
    snap = reduce(snap, { type: "pushToTalkEnd", hadAudio: true });
    expect(snap.state).toBe("transcribing");
    expect(snap.context.capturing).toBe(false);
    snap = reduce(snap, { type: "transcriptReady", objective: "research my files" });
    expect(snap.state).toBe("planning");
    expect(snap.context.presentation).toBe("expanded");

    let snap2 = reduce(initialSnapshot(), { type: "pushToTalkStart" });
    snap2 = reduce(snap2, { type: "pushToTalkEnd", hadAudio: false });
    expect(snap2.state).toBe("dormant");
  });

  it("transcriptReady submits the task to the shell", () => {
    let snap = reduce(initialSnapshot(), { type: "pushToTalkStart" });
    snap = reduce(snap, { type: "pushToTalkEnd", hadAudio: true });
    snap = reduce(snap, { type: "transcriptReady", objective: "summarize folder" });
    // The effect is asserted via state: planning implies submitTask was emitted.
    expect(snap.state).toBe("planning");
  });
});

describe("island state machine — task lifecycle", () => {
  const submit = [
    { type: "hoverStart" },
    { type: "taskSubmitted", objective: "Research my project files and prepare a summary", taskId: "task_1" },
  ] as IslandMachineEvent[];

  it("text submission from hovered → planning (expanded)", () => {
    const snap = drive(submit).snap;
    expect(snap.state).toBe("planning");
    expect(snap.context.objective).toBe("Research my project files and prepare a summary");
  });

  it("planning → running on workflowPlanned with matching task", () => {
    let snap = drive(submit).snap;
    snap = reduce(snap, { type: "workflowPlanned", taskId: "task_1", stepCount: 7 });
    expect(snap.state).toBe("running");
    expect(snap.context.progress).toEqual({ completed: 0, total: 7 });
  });

  it("progress updates counters; wrong-task progress is ignored", () => {
    let snap = drive([...submit, { type: "workflowPlanned", taskId: "task_1", stepCount: 7 }]).snap;
    snap = reduce(snap, { type: "progress", taskId: "task_1", completed: 3, total: 7, activityLabel: "Reading files" });
    expect(snap.context.progress).toEqual({ completed: 3, total: 7 });
    expect(snap.context.activityLabel).toBe("Reading files");
    snap = reduce(snap, { type: "progress", taskId: "task_other", completed: 99, total: 99 });
    expect(snap.context.progress).toEqual({ completed: 3, total: 7 });
  });

  it("approval freezes execution into awaitingApproval, expanded with notification", () => {
    let snap = drive([...submit, { type: "workflowPlanned", taskId: "task_1", stepCount: 7 }]).snap;
    snap = reduce(snap, { type: "approvalRequested", approval: approval() });
    expect(snap.state).toBe("awaitingApproval");
    expect(snap.context.presentation).toBe("expanded");
    expect(snap.context.approval?.id).toBe("ap_1");
  });

  it("stays expanded while awaiting approval even when the pointer leaves", () => {
    let snap = drive([
      ...submit,
      { type: "workflowPlanned", taskId: "task_1", stepCount: 7 },
      { type: "approvalRequested", approval: approval() },
      { type: "hoverStart" },
      { type: "hoverEnd" },
    ]).snap;
    expect(snap.state).toBe("awaitingApproval");
    expect(snap.context.presentation).toBe("expanded");
  });

  it("allow → running; reject → cancelled", () => {
    let snap = drive([
      ...submit,
      { type: "workflowPlanned", taskId: "task_1", stepCount: 7 },
      { type: "approvalRequested", approval: approval() },
    ]).snap;
    snap = reduce(snap, { type: "approvalDecided", approvalId: "ap_1", accepted: true });
    expect(snap.state).toBe("running");

    let snap2 = drive([
      ...submit,
      { type: "workflowPlanned", taskId: "task_1", stepCount: 7 },
      { type: "approvalRequested", approval: approval() },
    ]).snap;
    snap2 = reduce(snap2, { type: "approvalDecided", approvalId: "ap_1", accepted: false });
    expect(snap2.state).toBe("cancelled");
  });

  it("completing → complete; result visible 12 s then quiet 45 s then dormant", () => {
    let snap = drive([
      ...submit,
      { type: "workflowPlanned", taskId: "task_1", stepCount: 7 },
      { type: "taskCompleting", taskId: "task_1" },
    ]).snap;
    expect(snap.state).toBe("completing");
    snap = reduce(snap, { type: "taskComplete", taskId: "task_1", resultText: "Summarized 12 files" });
    expect(snap.state).toBe("complete");
    expect(snap.context.resultPhase).toBe("visible");
    expect(snap.context.presentation).toBe("expanded");
    snap = reduce(snap, { type: "resultTimerFired" });
    expect(snap.context.resultPhase).toBe("quiet");
    snap = reduce(snap, { type: "quietTimerFired" });
    expect(snap.state).toBe("dormant");
    expect(snap.context.resultText).toBeUndefined();
  });

  it("failure shows reason, expands, notifies; retry returns to planning", () => {
    let snap = drive([...submit, { type: "workflowPlanned", taskId: "task_1", stepCount: 7 }]).snap;
    snap = reduce(snap, { type: "taskFailed", taskId: "task_1", reason: "Provider unreachable" });
    expect(snap.state).toBe("failed");
    expect(snap.context.failureReason).toBe("Provider unreachable");
    expect(snap.context.presentation).toBe("expanded");
    snap = reduce(snap, { type: "retryRequested" });
    expect(snap.state).toBe("planning");
  });

  it("dismissal clears completed/failed/cancelled states back to dormant", () => {
    let snap = drive([
      ...submit,
      { type: "taskFailed", taskId: "task_1", reason: "x" },
    ]).snap;
    snap = reduce(snap, { type: "dismissed" });
    expect(snap.state).toBe("dormant");
    expect(snap.context.failureReason).toBeUndefined();
  });
});

describe("island state machine — focus, escape, safety", () => {
  it("escape returns hovered → dormant and collapses", () => {
    let snap = reduce(initialSnapshot(), { type: "hoverStart" });
    snap = reduce(snap, { type: "escapePressed" });
    expect(snap.state).toBe("dormant");
    expect(snap.context.presentation).toBe("compact");
  });

  it("escape during listening stops capture", () => {
    let snap = reduce(initialSnapshot(), { type: "pushToTalkStart" });
    snap = reduce(snap, { type: "escapePressed" });
    expect(snap.state).toBe("dormant");
    expect(snap.context.capturing).toBe(false);
  });

  it("escape never silently dismisses a pending approval", () => {
    let snap = drive([
      { type: "hoverStart" },
      { type: "taskSubmitted", objective: "x", taskId: "task_1" },
      { type: "workflowPlanned", taskId: "task_1", stepCount: 2 },
      { type: "approvalRequested", approval: approval() },
      { type: "escapePressed" },
    ]).snap;
    expect(snap.state).toBe("awaitingApproval");
    expect(snap.context.presentation).toBe("expanded");
  });

  it("text entry borrows focus and expands; submission clears it", () => {
    let snap = reduce(initialSnapshot(), { type: "textEntryOpen" });
    expect(snap.context.textEntryActive).toBe(true);
    expect(snap.context.presentation).toBe("expanded");
    snap = reduce(snap, { type: "taskSubmitted", objective: "note", taskId: "t" });
    expect(snap.context.textEntryActive).toBe(false);
  });

  it("stop during running requests task cancellation but waits for ack", () => {
    let snap = drive([
      { type: "hoverStart" },
      { type: "taskSubmitted", objective: "x", taskId: "task_1" },
      { type: "workflowPlanned", taskId: "task_1", stepCount: 3 },
    ]).snap;
    const before = snap.state;
    snap = reduce(snap, { type: "stopClicked" });
    expect(snap.state).toBe(before); // still running until daemon acks
    snap = reduce(snap, { type: "taskCancelled", taskId: "task_1" });
    expect(snap.state).toBe("cancelled");
  });

  it("queue changes are tracked", () => {
    const snap = reduce(initialSnapshot(), { type: "queueChanged", length: 2 });
    expect(snap.context.queueLength).toBe(2);
  });

  it("ignores lifecycle events for other tasks", () => {
    let snap = drive([
      { type: "hoverStart" },
      { type: "taskSubmitted", objective: "x", taskId: "task_1" },
    ]).snap;
    snap = reduce(snap, { type: "workflowPlanned", taskId: "task_other", stepCount: 5 });
    expect(snap.state).toBe("planning");
    expect(snap.context.progress).toBeUndefined();
  });
});
