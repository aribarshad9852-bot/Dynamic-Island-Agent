/**
 * Island UI tests — every state renders through the real provider, machine,
 * and components with an injected transport, in happy-dom.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AgentTask, ApprovalRequest, ResultCard, TaskQueueItem } from "@agent-island/contracts";
import { IslandProvider } from "../src/state/IslandProvider.js";
import { Island } from "../src/island/Island.js";
import { applyMotionMode, systemReducedMotion } from "../src/motion/motion.js";
import { MockTransport } from "../src/transport/mockTransport.js";
import type { IslandTransport, ShellEvent, UiCommand } from "../src/transport/transport.js";

afterEach(() => {
  cleanup();
  applyMotionMode(false);
});

/** Transport that replays canned events on attach (like the gallery stages). */
class ScriptedTransport implements IslandTransport {
  readonly mode = "mock" as const;
  public sent: UiCommand[] = [];
  constructor(private events: ShellEvent[]) {}
  onEvent(handler: (e: ShellEvent) => void): () => void {
    for (const e of this.events) handler(e);
    return () => undefined;
  }
  send(cmd: UiCommand): void {
    this.sent.push(cmd);
  }
}

function renderIsland(transport: IslandTransport): HTMLElement {
  const { container } = render(
    <IslandProvider transport={transport}>
      <Island />
    </IslandProvider>,
  );
  return container;
}

const islandEl = (): HTMLElement => document.querySelector(".island") as HTMLElement;

/** Simulate pointer entering/leaving the island (mouseover/out + containment). */
function pointerInside(): void {
  islandEl().dispatchEvent(
    new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }),
  );
}
function pointerOutside(): void {
  islandEl().dispatchEvent(
    new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }),
  );
}

function taskEvent(state: AgentTask["state"], extra: Partial<AgentTask> = {}): ShellEvent {
  return {
    kind: "task",
    task: {
      id: "t1",
      objective: "Research my project files and prepare a summary",
      state,
      safeTitle: "Research task",
      sensitive: false,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      providerId: "mock",
      nodeRuns: [
        { nodeId: "n1", state: "succeeded", title: "Scan granted folder", resultLabel: "12 files" },
        { nodeId: "n2", state: "running", title: "Read note: project-brief.md" },
      ],
      ...extra,
    },
  };
}

/** A task that has reached `running` (planning snapshot first). */
const runningFlow = (extra: Partial<AgentTask> = {}): ShellEvent[] => [
  taskEvent("planning"),
  taskEvent("running", {
    progress: { completed: 1, total: 4 },
    activityLabel: "Reading files",
    ...extra,
  }),
];

function approvalEvent(): ShellEvent {
  const approval: ApprovalRequest = {
    id: "ap1",
    taskId: "t1",
    nodeId: "n_send",
    toolId: "demo.send",
    toolTitle: "Send message",
    capability: "send",
    summary: "Send the drafted weekly update by email",
    target: "outlook.office.com — work account",
    dataInvolved: "Draft note; recipient: team alias",
    consequence: "The email will be sent and cannot be unsent",
    createdAt: "2026-01-01T00:00:00Z",
  };
  return { kind: "approval", approval };
}

describe("island — window structure and a11y", () => {
  it("renders a labeled region and a polite live status by default", () => {
    renderIsland(new ScriptedTransport([]));
    expect(screen.getByRole("region", { name: "Agent Island" })).toBeTruthy();
    expect(document.querySelector('[aria-live="polite"]')).toBeTruthy();
  });

  it("starts compact with the idle sentence", () => {
    renderIsland(new ScriptedTransport([]));
    expect(islandEl().dataset.presentation).toBe("compact");
    expect(screen.getByText("Ready")).toBeTruthy();
  });
});

describe("island — compact states", () => {
  it("shows progress and the queue count badge while running", () => {
    const items: TaskQueueItem[] = [
      { taskId: "q1", safeTitle: "Background research", state: "queued", isPrimary: false },
      { taskId: "q2", safeTitle: "Weather check", state: "queued", isPrimary: false },
    ];
    renderIsland(
      new ScriptedTransport([
        ...runningFlow(),
        { kind: "queue", length: 2, items },
      ]),
    );
    expect(screen.getByLabelText("2 tasks in queue")).toBeTruthy();
    expect(screen.getByText(/Reading files · 1\/4/)).toBeTruthy();
  });

  it("never shows a sensitive objective in the island", () => {
    renderIsland(
      new ScriptedTransport([
        taskEvent("planning", {
          sensitive: true,
          safeTitle: "Personal matter",
          objective: "Reply to the lawyer about the custody case",
        }),
        taskEvent("complete", { sensitive: true, safeTitle: "Personal matter" }),
      ]),
    );
    expect(islandEl().dataset.state).toBe("complete");
    // The island shows only the safe title; the raw objective never appears.
    expect(screen.getByText("Personal matter")).toBeTruthy();
    expect(screen.queryByText(/custody/i)).toBeNull();
  });
});

describe("island — expanded states", () => {
  it("expands on hover after the intent window and shows text entry", async () => {
    renderIsland(new ScriptedTransport([]));
    pointerInside();
    await waitFor(() => expect(islandEl().dataset.presentation).toBe("expanded"), {
      timeout: 800,
    });
    expect(screen.getByLabelText("Task for your agent")).toBeTruthy();
  });

  it("collapses after pointer exit when nothing is active", async () => {
    renderIsland(new ScriptedTransport([]));
    pointerInside();
    await waitFor(() => expect(islandEl().dataset.presentation).toBe("expanded"), {
      timeout: 800,
    });
    pointerOutside();
    // 100 ms intent + 550 ms collapse window.
    await waitFor(() => expect(islandEl().dataset.presentation).toBe("compact"), {
      timeout: 1500,
    });
  });

  it("renders the objective, progress bar, and step timeline while running", async () => {
    renderIsland(new ScriptedTransport(runningFlow()));
    // Running keeps the compact pill; hover expands to the full panel.
    expect(islandEl().dataset.state).toBe("running");
    expect(islandEl().dataset.presentation).toBe("compact");
    pointerInside();
    await waitFor(() => expect(islandEl().dataset.presentation).toBe("expanded"), {
      timeout: 800,
    });
    expect(screen.getByText("Research my project files and prepare a summary")).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "Task progress" })).toBeTruthy();
    expect(screen.getByText(/Scan granted folder/)).toBeTruthy();
  });

  it("renders the approval card with what, where, and data", () => {
    renderIsland(new ScriptedTransport([...runningFlow(), approvalEvent()]));
    expect(islandEl().dataset.state).toBe("awaitingApproval");
    // The summary appears on the card and in the screen-reader announcement.
    expect(screen.getAllByText(/Send the drafted weekly update by email/).length).toBeGreaterThan(0);
    expect(screen.getByText(/outlook\.office\.com/)).toBeTruthy();
    expect(screen.getByText(/Draft note; recipient: team alias/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Allow once" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Always send messages/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("keeps the approval expanded after pointer exit (no silent collapse)", async () => {
    renderIsland(new ScriptedTransport([...runningFlow(), approvalEvent()]));
    pointerOutside();
    await new Promise((r) => setTimeout(r, 250));
    expect(islandEl().dataset.presentation).toBe("expanded");
    expect(islandEl().dataset.state).toBe("awaitingApproval");
  });

  it("allow-once returns to running and forwards the decision to the shell", async () => {
    const transport = new ScriptedTransport([...runningFlow(), approvalEvent()]);
    renderIsland(transport);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Allow once" }));
    expect(transport.sent.find((c) => c.kind === "approval.decide")).toMatchObject({
      kind: "approval.decide",
      choice: "allowOnce",
    });
    await waitFor(() => expect(islandEl().dataset.state).toBe("running"));
  });

  it("rejecting the approval cancels the task", async () => {
    const transport = new ScriptedTransport([...runningFlow(), approvalEvent()]);
    renderIsland(transport);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(transport.sent.find((c) => c.kind === "approval.decide")).toMatchObject({
      kind: "approval.decide",
      choice: "reject",
    });
    await waitFor(() => expect(islandEl().dataset.state).toBe("cancelled"));
    expect(screen.getByText(/nothing was sent or written/i)).toBeTruthy();
  });

  it("always-allow persists the choice and continues", async () => {
    const transport = new ScriptedTransport([...runningFlow(), approvalEvent()]);
    renderIsland(transport);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /Always send messages/ }));
    expect(transport.sent.find((c) => c.kind === "approval.decide")).toMatchObject({
      choice: "alwaysAllowCapability",
    });
    await waitFor(() => expect(islandEl().dataset.state).toBe("running"));
  });

  it("renders the result card on completion", () => {
    const card: ResultCard = {
      taskId: "t1",
      title: "Research complete",
      text: "Found 12 files and 3 relevant notes.",
      outputs: [{ id: "o1", kind: "note", text: "Draft note created", location: "Documents/AgentIslandDev/summary.md" }],
      privacy: "normal",
      createdAt: "2026-01-01T00:00:00Z",
    };
    renderIsland(
      new ScriptedTransport([taskEvent("planning"), { kind: "result", card }, taskEvent("complete")]),
    );
    expect(islandEl().dataset.state).toBe("complete");
    expect(islandEl().dataset.presentation).toBe("expanded");
    expect(screen.getByText("Research complete")).toBeTruthy();
    // The summary appears in the card text and in the outputs list.
    expect(screen.getAllByText(/Found 12 files and 3 relevant notes/).length).toBeGreaterThan(0);
  });

  it("renders failure with a retry action", () => {
    renderIsland(
      new ScriptedTransport([
        taskEvent("planning"),
        taskEvent("failed", { failureReason: "Provider unreachable" }),
      ]),
    );
    expect(islandEl().dataset.state).toBe("failed");
    expect(islandEl().dataset.presentation).toBe("expanded");
    // The reason appears on the card and in the announcement.
    expect(screen.getAllByText(/Provider unreachable/).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: /Retry/ }).length).toBeGreaterThan(0);
  });

  it("escape collapses the expanded island", async () => {
    renderIsland(new ScriptedTransport(runningFlow()));
    pointerInside();
    await waitFor(() => expect(islandEl().dataset.presentation).toBe("expanded"), {
      timeout: 800,
    });
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await waitFor(() => expect(islandEl().dataset.presentation).toBe("compact"));
  });
});

describe("island — text entry flow (mock transport, browser mode)", () => {
  it("submits a typed objective and runs planning → running → complete", async () => {
    renderIsland(new MockTransport());
    pointerInside();
    await waitFor(() => expect(islandEl().dataset.presentation).toBe("expanded"), {
      timeout: 800,
    });

    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Task for your agent"), "Research my files and summarize{Enter}");

    await waitFor(() => expect(islandEl().dataset.state).toBe("planning"), { timeout: 1500 });
    await waitFor(() => expect(islandEl().dataset.state).toBe("running"), { timeout: 2500 });
    await waitFor(() => expect(islandEl().dataset.state).toBe("complete"), { timeout: 9000 });
    expect(screen.getAllByText(/Found 3 relevant notes/).length).toBeGreaterThan(0);
  }, 15_000);
});

describe("island — reduced motion", () => {
  it("respects the OS preference and applies data-motion=reduced", () => {
    expect(systemReducedMotion()).toBe(false);
    applyMotionMode(true);
    expect(document.documentElement.dataset.motion).toBe("reduced");
    applyMotionMode(false);
    expect(document.documentElement.dataset.motion).toBe("full");
  });
});
