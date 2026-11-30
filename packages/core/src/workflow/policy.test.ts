import { describe, expect, it } from "vitest";
import { decideNode, evaluateGraph, grantFromApproval } from "./policy.js";
import { manifestInfo, type PermissionGrant, type ToolManifestInfo } from "@agent-island/contracts";

function manifest(id: string, capability: ToolManifestInfo["capability"], extra: Partial<ToolManifestInfo> = {}): ToolManifestInfo {
  return manifestInfo({
    id,
    title: id,
    description: `tool ${id}`,
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    capability,
    privacyClass: "public",
    executionMode: "direct",
    concurrency: capability === "read" ? "parallelRead" : "scopedWrite",
    idempotency: capability === "read" ? "idempotent" : "nonIdempotent",
    timeoutMs: 1000,
    retryPolicy: { maxAttempts: 1, backoffMs: 0, retryOn: [] },
    requiredGrants: [],
    ...extra,
  });
}

const folderGrant = (subject: string, devOnly = false): PermissionGrant => ({
  id: `grant_${subject}`,
  kind: "folderRead",
  subject,
  grantedAt: "2026-01-01T00:00:00Z",
  source: "onboarding",
  devOnly,
});

describe("policy engine — capability rules", () => {
  it("allows read-only tools within granted scope", () => {
    const m = manifest("files.list", "read", { requiredGrants: ["folder:/home/user/projects"] });
    const d = decideNode({
      node: { id: "n1", toolId: "files.list" },
      manifest: m,
      grants: [folderGrant("/home/user/projects")],
      devMode: false,
    });
    expect(d.decision).toBe("allow");
  });

  it("requires approval when a read goes outside granted folders", () => {
    const m = manifest("files.list", "read", { requiredGrants: ["folder:/home/user/secret"] });
    const d = decideNode({
      node: { id: "n1", toolId: "files.list" },
      manifest: m,
      grants: [folderGrant("/home/user/projects")],
      devMode: false,
    });
    expect(d.decision).toBe("requireApproval");
    expect(d.reason).toContain("outside granted scope");
  });

  it("a parent folder grant covers nested paths", () => {
    const m = manifest("files.list", "read", { requiredGrants: ["folder:/home/user/projects"] });
    const d = decideNode({
      node: { id: "n1", toolId: "files.list" },
      manifest: m,
      grants: [folderGrant("/home/user")],
      devMode: false,
    });
    expect(d.decision).toBe("allow");
  });

  it("denies reads backed only by dev grants when devMode is off", () => {
    const m = manifest("files.list", "read", { requiredGrants: ["folder:/tmp/dev"] });
    const d = decideNode({
      node: { id: "n1", toolId: "files.list" },
      manifest: m,
      grants: [folderGrant("/tmp/dev", true)],
      devMode: false,
    });
    expect(d.decision).toBe("deny");
    // …but allowed in dev mode.
    const d2 = decideNode(
      { node: { id: "n1", toolId: "files.list" }, manifest: m, grants: [folderGrant("/tmp/dev", true)], devMode: true },
    );
    expect(d2.decision).toBe("allow");
  });

  it("drafts stay local and are allowed", () => {
    const d = decideNode({
      node: { id: "n1", toolId: "notes.draft" },
      manifest: manifest("notes.draft", "draft"),
      grants: [],
      devMode: false,
    });
    expect(d.decision).toBe("allow");
  });

  it.each(["write", "send", "destructive"] as const)(
    "%s requires approval by default",
    (cap) => {
      const d = decideNode({
        node: { id: "n1", toolId: "demo.send" },
        manifest: manifest("demo.send", cap),
        grants: [],
        devMode: false,
      });
      expect(d.decision).toBe("requireApproval");
    },
  );

  it("an always-allow capability grant lets write/send/destructive proceed", () => {
    const d = decideNode(
      {
        node: { id: "n1", toolId: "demo.send" },
        manifest: manifest("demo.send", "send"),
        grants: [],
        devMode: false,
      },
      { alwaysAllowCapabilities: new Set(["send"]) },
    );
    expect(d.decision).toBe("allow");
    expect(d.reason).toContain("pre-approved");
  });

  it("uiAutomation always needs fresh per-task approval, even with always-allow", () => {
    const d = decideNode(
      {
        node: { id: "n1", toolId: "ui.click" },
        manifest: manifest("ui.click", "uiAutomation"),
        grants: [],
        devMode: false,
      },
      { alwaysAllowCapabilities: new Set(["uiAutomation"]) },
    );
    expect(d.decision).toBe("requireApproval");
    expect(d.reason).toContain("fresh per-task approval");
  });
});

describe("policy engine — graph evaluation", () => {
  it("denies nodes referencing unregistered tools", () => {
    const reg = new Map([["t.read", manifest("t.read", "read")]]);
    const decisions = evaluateGraph(
      { nodes: [{ id: "a", toolId: "t.read", kind: "tool" }, { id: "b", toolId: "ghost", kind: "tool" }] },
      reg,
      [],
      { devMode: false },
    );
    expect(decisions).toHaveLength(2);
    expect(decisions[0]?.decision).toBe("allow");
    expect(decisions[1]?.decision).toBe("deny");
  });
});

describe("approval → always-allow grant", () => {
  it("creates a capability grant with audit-friendly fields", () => {
    const g = grantFromApproval({ toolId: "demo.send", capability: "send", now: "2026-01-01T00:00:00Z" });
    expect(g.kind).toBe("toolCapability");
    expect(g.subject).toBe("demo.send");
    expect(g.scope).toBe("send");
    expect(g.source).toBe("approval:always");
    expect(g.devOnly).toBe(false);
  });
});
