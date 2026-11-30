/**
 * Sample safe tools (spec §5). Every tool is manifest-declared, typed with
 * Zod at both boundaries, size-limited, redacted, and audited:
 *
 *  - files.list   read        granted-folder listing (depth 1, capped)
 *  - research.mock read        mocked web research (deterministic, offline)
 *  - notes.draft  write       writes a draft note into the dev data folder
 *                             (approval-gated: capability "write")
 *  - demo.send    send        V1 SIMULATED send: records the message locally,
 *                             no email integration ships in V1
 */
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { manifestInfo, type ToolManifest, type ToolContext } from "@agent-island/contracts";
import { redactSecrets } from "@agent-island/contracts";

/* ------------------------------------------------------------------ *
 * files.list — read a granted folder
 * ------------------------------------------------------------------ */

export const FilesListInput = z.object({ maxEntries: z.number().int().min(1).max(200).default(50) });
export const FilesListOutput = z.object({ label: z.string(), entries: z.array(z.object({ name: z.string(), size: z.number() })).max(200) });

export type FilesListResult = z.infer<typeof FilesListOutput>;

export const filesListTool: ToolManifest<z.infer<typeof FilesListInput>, FilesListResult> = {
  info: manifestInfo({
    id: "files.list",
    title: "List files in a granted folder",
    description: "Reads up to `maxEntries` file names and sizes from the folder you granted. Read-only and idempotent.",
    inputSchema: { type: "object", properties: { maxEntries: { type: "number" } }, required: ["maxEntries"] },
    outputSchema: { type: "object" },
    capability: "read",
    privacyClass: "private",
    executionMode: "direct",
    concurrency: "parallelRead",
    idempotency: "idempotent",
    timeoutMs: 4_000,
    retryPolicy: { maxAttempts: 2, backoffMs: 200, retryOn: [] },
    requiredGrants: ["folder:*"],
    programmaticEligible: true,
  }),
  inputSchema: FilesListInput,
  outputSchema: FilesListOutput,
  async execute(ctx: ToolContext, input): Promise<FilesListResult> {
    const folderGrant = ctx.grants.find((g) => g.kind === "folderRead");
    if (!folderGrant) {
      ctx.audit.emit("grants.missed", "No granted folder found");
      return { label: "no granted folder", entries: [] };
    }
    const dir = folderGrant.subject;
    if (ctx.signal.aborted) throw new Error("cancelled");
    const dirents = await fs.readdir(dir, { withFileTypes: true });
    const files = dirents.filter((d) => d.isFile()).slice(0, input.maxEntries);
    const entries: Array<{ name: string; size: number }> = [];
    for (const f of files) {
      try {
        if (ctx.signal.aborted) break;
        const stat = await fs.stat(join(dir, f.name));
        entries.push({ name: redactSecrets(f.name), size: stat.size });
      } catch {
        entries.push({ name: redactSecrets(f.name), size: 0 });
      }
    }
    ctx.audit.emit("files.read", `Listed ${entries.length} files from the granted folder`, { folder: dir, count: entries.length });
    return {
      label: `${entries.length} files`,
      entries,
    };
  },
};

/* ------------------------------------------------------------------ *
 * research.mock — deterministic mocked web research
 * ------------------------------------------------------------------ */

export const ResearchInput = z.object({ query: z.string().min(1).max(300) });
export const ResearchOutput = z.object({
  label: z.string(),
  findings: z.array(z.object({ title: z.string(), source: z.string(), text: z.string().max(600) })).max(5),
});

export const researchMockTool: ToolManifest<z.infer<typeof ResearchInput>, z.infer<typeof ResearchOutput>> = {
  info: manifestInfo({
    id: "research.mock",
    title: "Research (mocked)",
    description: "Deterministic offline stand-in for web research. No network access; returns canned findings for development.",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    outputSchema: { type: "object" },
    capability: "read",
    privacyClass: "public",
    executionMode: "direct",
    concurrency: "parallelRead",
    idempotency: "idempotent",
    timeoutMs: 2_000,
    retryPolicy: { maxAttempts: 1, backoffMs: 0, retryOn: [] },
    requiredGrants: [],
    programmaticEligible: true,
  }),
  inputSchema: ResearchInput,
  outputSchema: ResearchOutput,
  async execute(ctx: ToolContext, input) {
    // Co-operative cancellation; deterministic output for the same query.
    if (ctx.signal.aborted) throw new Error("cancelled");
    await new Promise((r) => setTimeout(r, 60));
    ctx.audit.emit("research.mock", `Mock-researched "${redactSecrets(input.query).slice(0, 60)}"`);
    return {
      label: "3 sources reviewed",
      findings: [
        {
          title: "Primary note on the topic",
          source: "local://mock/research-1",
          text: `Deterministic finding #1 related to "${input.query.slice(0, 60)}".`,
        },
        {
          title: "Secondary context",
          source: "local://mock/research-2",
          text: "Deterministic finding #2: background context for the objective.",
        },
        {
          title: "Related detail",
          source: "local://mock/research-3",
          text: "Deterministic finding #3: a small supporting detail.",
        },
      ],
    };
  },
};

/* ------------------------------------------------------------------ *
 * notes.draft — write a draft note (approval-gated: capability "write")
 * ------------------------------------------------------------------ */

export const NotesDraftInput = z.object({ topic: z.string().min(1).max(300) });
export const NotesDraftOutput = z.object({ label: z.string(), path: z.string() });

export function makeNotesDraftTool(dataDir: string): ToolManifest<z.infer<typeof NotesDraftInput>, z.infer<typeof NotesDraftOutput>> {
  return {
    info: manifestInfo({
      id: "notes.draft",
      title: "Write a draft note",
      description: "Writes one Markdown draft note into the Agent Island drafts folder on your disk. Requires approval.",
      inputSchema: { type: "object", properties: { topic: { type: "string" } }, required: ["topic"] },
      outputSchema: { type: "object" },
      capability: "write",
      privacyClass: "private",
      executionMode: "direct",
      concurrency: "scopedWrite",
      idempotency: "nonIdempotent",
      timeoutMs: 5_000,
      retryPolicy: { maxAttempts: 1, backoffMs: 0, retryOn: [] },
      requiredGrants: [],
      programmaticEligible: false,
    }),
    inputSchema: NotesDraftInput,
    outputSchema: NotesDraftOutput,
    approvalCopy(input) {
      return {
        target: "your drafts folder (Agent Island app data)",
        dataInvolved: `A new Markdown note about: ${input.topic.slice(0, 80)}`,
        consequence: "A new file will be created on your disk; nothing is sent anywhere",
      };
    },
    async execute(ctx: ToolContext, input) {
      const dir = join(dataDir, "drafts");
      await fs.mkdir(dir, { recursive: true });
      const slug = input.topic.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40) || "note";
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const path = join(dir, `${slug}-${stamp}.md`);
      await fs.writeFile(path, `# Draft\n\nTopic: ${redactSecrets(input.topic)}\n\n_Created by Agent Island._\n`, "utf8");
      ctx.audit.emit("note.written", "Draft note written to the drafts folder", { path });
      return { label: "draft created", path };
    },
  };
}

/* ------------------------------------------------------------------ *
 * demo.send — SIMULATED send (V1: records the message locally)
 * ------------------------------------------------------------------ */

export const DemoSendInput = z.object({ subject: z.string().min(1).max(200), body: z.string().max(2000).optional() });
export const DemoSendOutput = z.object({ label: z.string(), recorded: z.boolean(), path: z.string() });

export function makeDemoSendTool(dataDir: string): ToolManifest<z.infer<typeof DemoSendInput>, z.infer<typeof DemoSendOutput>> {
  return {
    info: manifestInfo({
      id: "demo.send",
      title: "Send message (simulated)",
      description:
        "Records the prepared message as a .eml draft in your drafts folder. V1 has no live email integration — this demo exists to exercise the approval path honestly.",
      inputSchema: { type: "object", properties: { subject: { type: "string" } }, required: ["subject"] },
      outputSchema: { type: "object" },
      capability: "send",
      privacyClass: "sensitive",
      executionMode: "direct",
      concurrency: "exclusive",
      idempotency: "nonIdempotent",
      timeoutMs: 5_000,
      retryPolicy: { maxAttempts: 1, backoffMs: 0, retryOn: [] },
      requiredGrants: [],
      programmaticEligible: false,
    }),
    inputSchema: DemoSendInput,
    outputSchema: DemoSendOutput,
    approvalCopy(input) {
      return {
        target: "drafts folder (no live email account is connected in V1)",
        dataInvolved: `Message subject: ${input.subject.slice(0, 80)}`,
        consequence: "A .eml file will be recorded locally as a draft — nothing leaves this machine",
      };
    },
    async execute(ctx: ToolContext, input) {
      const dir = join(dataDir, "drafts");
      await fs.mkdir(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const path = join(dir, `outbox-${stamp}.eml`);
      await fs.writeFile(
        path,
        `Subject: ${redactSecrets(input.subject)}\nDate: ${new Date().toISOString()}\n\n${redactSecrets(input.body ?? "(no body)")}\n`,
        "utf8",
      );
      ctx.audit.emit("send.simulated", "Message recorded locally (simulated send)", { path });
      return { label: "recorded (simulated send)", recorded: true, path };
    },
  };
}

/** All tools wired to a data directory. */
export function toolRegistry(dataDir: string): Map<string, ToolManifest> {
  const tools: ToolManifest[] = [
    filesListTool,
    researchMockTool,
    makeNotesDraftTool(dataDir),
    makeDemoSendTool(dataDir),
  ];
  return new Map(tools.map((t) => [t.info.id, t]));
}
