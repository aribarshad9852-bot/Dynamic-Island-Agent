import { z } from "zod";

/**
 * Island states — exactly the states from the product spec, Section 4.
 * `hovered` is presentation-level (managed by the UI machine) while the rest
 * mirror task lifecycle.
 */
export const IslandState = z.enum([
  "dormant",
  "hovered",
  "listening",
  "transcribing",
  "planning",
  "running",
  "awaitingApproval",
  "completing",
  "complete",
  "failed",
  "cancelled",
]);
export type IslandState = z.infer<typeof IslandState>;

/**
 * The glanceable island event. This is the *only* thing the compact island
 * renders: one sentence, a state, optional progress. `privacy: "redacted"`
 * tells the UI to keep the message generic (no file names, email subjects…).
 */
export const IslandEvent = z.object({
  taskId: z.string().optional(),
  state: IslandState,
  message: z.string().max(140),
  privacy: z.enum(["redacted", "normal"]),
  progress: z
    .object({ completed: z.number().int().min(0), total: z.number().int().min(0) })
    .optional(),
});
export type IslandEvent = z.infer<typeof IslandEvent>;

/**
 * Full task snapshot sent to the expanded island / history window. `objective`
 * is the user's own words — the daemon marks tasks sensitive so the compact
 * island never displays them, and UI surfaces gate on `privacy`.
 */
export const AgentTask = z.object({
  id: z.string(),
  objective: z.string().max(500),
  state: z.enum([
    "queued",
    "planning",
    "awaitingApproval",
    "running",
    "paused",
    "completing",
    "complete",
    "failed",
    "cancelled",
  ]),
  /** Safe one-line description for glanceable UI; provider-generated. */
  safeTitle: z.string().max(120),
  /** True when objective/content must not appear on the compact island. */
  sensitive: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  providerId: z.string().optional(),
  progress: z.object({ completed: z.number().int(), total: z.number().int() }).optional(),
  activityLabel: z.string().optional(),
  nodeRuns: z
    .array(
      z.object({
        nodeId: z.string(),
        state: z.enum([
          "pending",
          "ready",
          "awaitingApproval",
          "running",
          "succeeded",
          "failed",
          "skipped",
          "cancelled",
        ]),
        title: z.string(),
        resultLabel: z.string().optional(),
      }),
    )
    .default([]),
  failureReason: z.string().optional(),
});
export type AgentTask = z.infer<typeof AgentTask>;

/** Queue summary for the actions rail. */
export const TaskQueueItem = z.object({
  taskId: z.string(),
  safeTitle: z.string(),
  state: AgentTask.shape.state,
  isPrimary: z.boolean(),
});
export type TaskQueueItem = z.infer<typeof TaskQueueItem>;

/** Result card shown on completion / in history. */
export const ResultCard = z.object({
  taskId: z.string(),
  title: z.string(),
  text: z.string(),
  outputs: z
    .array(
      z.object({
        id: z.string(),
        kind: z.enum(["summary", "note", "fileList", "research", "draft", "error"]),
        text: z.string(),
        location: z.string().optional(),
      }),
    )
    .default([]),
  privacy: z.enum(["redacted", "normal"]),
  createdAt: z.string(),
});
export type ResultCard = z.infer<typeof ResultCard>;
