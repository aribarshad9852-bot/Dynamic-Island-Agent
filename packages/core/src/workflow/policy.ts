/**
 * Policy engine — decides whether a validated workflow node may run, needs
 * an approval, or must be denied, *before* execution.
 *
 * Default policy (hard rules, not configurable by models):
 *  - read            → allow when its required grants exist (folder grants…),
 *                      otherwise require approval if the tool declares
 *                      requiredGrants; never deny silently.
 *  - draft           → allow (drafts stay local, nothing leaves the machine).
 *  - write / send / destructive / uiAutomation
 *                    → require approval unless an explicit
 *                      "always allow this capability" grant covers the tool.
 *                      uiAutomation additionally always needs a fresh,
 *                      per-task approval (never "always allow").
 *
 * Model output cannot broaden grants: decisions are computed from the tool
 * manifest + the user's grant list only.
 */
import {
  type Capability,
  type PermissionGrant,
  type PolicyDecision,
  type PolicyDecisionRecord,
  type ToolManifestInfo,
} from "@agent-island/contracts";

export interface PolicyInput {
  node: { id: string; toolId?: string };
  manifest: ToolManifestInfo;
  grants: readonly PermissionGrant[];
  /** Dev-mode test folder grants are honored only in devMode. */
  devMode: boolean;
}

export interface PolicyOptions {
  /** Override for tests / explicit settings. Defaults: all approval-gated. */
  alwaysAllowCapabilities?: ReadonlySet<Capability>;
  /** Reject uiAutomation even when always-allow grants exist. */
  uiAutomationAlwaysFresh?: boolean;
}

function grantCoversFolder(
  grants: readonly PermissionGrant[],
  required: string,
  devMode: boolean,
): boolean {
  return grants.some(
    (g) =>
      g.kind === "folderRead" &&
      // Dev-only grants cover only while development mode is on.
      (!g.devOnly || devMode) &&
      (g.subject === required ||
        // A parent grant covers deeper paths under it.
        required.startsWith(g.subject.endsWith("/") ? g.subject : `${g.subject}/`)),
  );
}

export function decideNode(input: PolicyInput, options: PolicyOptions = {}): PolicyDecisionRecord {
  const { manifest, grants } = input;
  const cap = manifest.capability;

  // Missing required grants: approval, not silent denial, so the user can
  // make an informed choice.
  const missingGrants = manifest.requiredGrants.filter((req) => {
    if (req === "folder:*") {
      // Wildcard: satisfied by any folderRead grant.
      return !grants.some((g) => g.kind === "folderRead" && (!g.devOnly || input.devMode));
    }
    if (req.startsWith("folder:")) {
      return !grantCoversFolder(grants, req.slice("folder:".length), input.devMode);
    }
    // Tool-capability grants are decided below by capability rules.
    return false;
  });

  const devOnlyOnly = grants.every((g) => g.devOnly);
  if (devOnlyOnly && missingGrants.length > 0 && !input.devMode) {
    return {
      nodeId: input.node.id,
      toolId: manifest.id,
      decision: "deny",
      reason: "required grants exist only as development grants and devMode is off",
      matchedGrantIds: [],
    };
  }

  switch (cap) {
    case "read": {
      if (missingGrants.length > 0) {
        return {
          nodeId: input.node.id,
          toolId: manifest.id,
          decision: "requireApproval",
          reason: `read outside granted scope (${missingGrants.join(", ")})`,
          matchedGrantIds: [],
        };
      }
      return {
        nodeId: input.node.id,
        toolId: manifest.id,
        decision: "allow",
        reason: "read-only tool within granted scope",
        matchedGrantIds: grants.filter((g) => !g.devOnly || input.devMode).map((g) => g.id),
      };
    }
    case "draft": {
      return {
        nodeId: input.node.id,
        toolId: manifest.id,
        decision: "allow",
        reason: "draft stays local; nothing is sent or written outside drafts",
        matchedGrantIds: [],
      };
    }
    case "write":
    case "send":
    case "destructive": {
      const always = options.alwaysAllowCapabilities?.has(cap) === true;
      if (always) {
        return {
          nodeId: input.node.id,
          toolId: manifest.id,
          decision: "allow",
          reason: `capability "${cap}" pre-approved by user (always-allow grant)`,
          matchedGrantIds: [],
        };
      }
      return {
        nodeId: input.node.id,
        toolId: manifest.id,
        decision: "requireApproval",
        reason: `capability "${cap}" requires explicit approval`,
        matchedGrantIds: [],
      };
    }
    case "uiAutomation": {
      // Never pre-approved: every UI automation run needs a fresh per-task yes.
      return {
        nodeId: input.node.id,
        toolId: manifest.id,
        decision: "requireApproval",
        reason: "visible UI automation requires fresh per-task approval",
        matchedGrantIds: [],
      };
    }
  }
}

/**
 * Evaluate every node in a validated graph. Returns one record per node.
 * Nodes missing from the registry are `deny` (defense in depth: the
 * scheduler double-checks).
 */
export function evaluateGraph(
  graph: { nodes: Array<{ id: string; toolId?: string; kind?: "tool" | "reduce" }> },
  registry: ReadonlyMap<string, ToolManifestInfo>,
  grants: readonly PermissionGrant[],
  options: PolicyOptions & { devMode: boolean },
): PolicyDecisionRecord[] {
  const out: PolicyDecisionRecord[] = [];
  for (const node of graph.nodes) {
    if (node.kind === "reduce") continue;
    const manifest = node.toolId ? registry.get(node.toolId) : undefined;
    if (!manifest) {
      out.push({
        nodeId: node.id,
        toolId: node.toolId ?? "?",
        decision: "deny",
        reason: "unregistered tool (registry lookup failed)",
        matchedGrantIds: [],
      });
      continue;
    }
    out.push(decideNode({ node, manifest, grants, devMode: options.devMode }, options));
  }
  return out;
}

/** Convert an approval decision into a persistent grant (Always allow). */
export function grantFromApproval(args: {
  toolId: string;
  capability: Capability;
  now: string;
}): PermissionGrant {
  return {
    id: `grant_${args.toolId}_${args.capability}`,
    kind: "toolCapability",
    subject: args.toolId,
    scope: args.capability,
    grantedAt: args.now,
    source: "approval:always",
    devOnly: false,
  };
}
