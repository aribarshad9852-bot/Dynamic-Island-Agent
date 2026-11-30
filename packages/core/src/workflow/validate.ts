/**
 * Declarative workflow graph validation.
 *
 * Structural validation (cycles, duplicates, unknown tools, schema-checked
 * inputs) happens here before any policy evaluation. Validation never trusts
 * model output: every node must reference a registered tool and pass that
 * tool's input schema.
 */
import {
  type ToolManifestInfo,
  type ValidationIssue,
  type ValidationResult,
  type WorkflowGraph,
} from "@agent-island/contracts";

const MAX_NODES = 32;

export interface GraphLike {
  planId: string;
  nodes: Array<{
    id: string;
    kind: "tool" | "reduce";
    toolId?: string;
    title?: string;
    reduceStrategy?: string;
    input?: unknown;
    dependsOn?: string[];
  }>;
}

/**
 * Validate graph structure against a tool registry (id → manifest info).
 * Returns all issues, not just the first, so providers can self-correct and
 * audit logs are complete.
 */
export function validateWorkflow(
  graph: GraphLike,
  registry: ReadonlyMap<string, ToolManifestInfo>,
): ValidationResult {
  const issues: ValidationIssue[] = [];

  if (!graph.nodes || graph.nodes.length === 0) {
    issues.push({ code: "emptyGraph", message: "Workflow has no nodes" });
    return { ok: false, issues };
  }
  if (graph.nodes.length > MAX_NODES) {
    issues.push({
      code: "nodeLimit",
      message: `Workflow exceeds the ${MAX_NODES}-node limit (${graph.nodes.length})`,
    });
  }

  const seen = new Set<string>();
  for (const node of graph.nodes) {
    if (seen.has(node.id)) {
      issues.push({ code: "duplicateNode", nodeId: node.id, message: `Duplicate node id "${node.id}"` });
    }
    seen.add(node.id);
  }

  for (const node of graph.nodes) {
    if (node.kind === "tool") {
      if (!node.toolId) {
        issues.push({
          code: "missingToolId",
          nodeId: node.id,
          message: `Tool node "${node.id}" has no toolId`,
        });
        continue;
      }
      const manifest = registry.get(node.toolId);
      if (!manifest) {
        issues.push({
          code: "unknownTool",
          nodeId: node.id,
          message: `Node "${node.id}" references unregistered tool "${node.toolId}"`,
        });
        continue;
      }
      // Input is validated with the manifest's JSON-schema-shaped check here
      // (structural). Deep schema validation with Zod happens in the daemon
      // which holds the real Zod schemas; this check keeps core dependency-free.
      if (node.input === undefined && requiresInput(manifest)) {
        issues.push({
          code: "invalidInput",
          nodeId: node.id,
          message: `Node "${node.id}" is missing required input for tool "${node.toolId}"`,
        });
      }
    } else {
      // reduce nodes
      if (!node.reduceStrategy) {
        issues.push({
          code: "invalidReduce",
          nodeId: node.id,
          message: `Reduce node "${node.id}" has no strategy`,
        });
      }
    }
    for (const dep of node.dependsOn ?? []) {
      if (!seen.has(dep)) {
        issues.push({
          code: "unknownDependency",
          nodeId: node.id,
          message: `Node "${node.id}" depends on unknown node "${dep}"`,
        });
      } else if (dep === node.id) {
        issues.push({ code: "cycle", nodeId: node.id, message: `Node "${node.id}" depends on itself` });
      }
    }
  }

  // Cycle detection (DFS, iterative).
  if (issues.every((i) => i.code !== "cycle")) {
    const deps = new Map<string, string[]>();
    for (const node of graph.nodes) deps.set(node.id, [...(node.dependsOn ?? [])]);
    const visiting = new Set<string>();
    const done = new Set<string>();
    const visit = (id: string): boolean => {
      if (done.has(id)) return false;
      if (visiting.has(id)) return true;
      visiting.add(id);
      for (const dep of deps.get(id) ?? []) {
        if (!deps.has(dep)) continue;
        if (visit(dep)) {
          issues.push({ code: "cycle", nodeId: id, message: `Dependency cycle involving "${id}"` });
          visiting.delete(id);
          return true;
        }
      }
      visiting.delete(id);
      done.add(id);
      return false;
    };
    for (const id of deps.keys()) visit(id);
  }

  if (issues.length > 0) return { ok: false, issues };
  return { ok: true };
}

/** Tools whose input schema declares required properties. */
function requiresInput(manifest: ToolManifestInfo): boolean {
  const schema = manifest.inputSchema as { required?: string[] } | undefined;
  return Array.isArray(schema?.required) && (schema?.required?.length ?? 0) > 0;
}

/**
 * Compute a crash-recovery plan: which node run states may resume after a
 * daemon restart. Only idempotent, read-only nodes may re-run. Anything else
 * that was mid-flight is marked cancelled — never silently re-executed.
 */
export type RecoveryAction = "resume" | "cancel";

export function computeRecoveryPlan(
  nodes: Array<{ id: string; toolId?: string }>,
  nodeRuns: Array<{ nodeId: string; state: string }>,
  registry: ReadonlyMap<string, ToolManifestInfo>,
): Map<string, RecoveryAction> {
  const plan = new Map<string, RecoveryAction>();
  for (const run of nodeRuns) {
    const node = nodes.find((n) => n.id === run.nodeId);
    const manifest = node?.toolId ? registry.get(node.toolId) : undefined;
    const interrupted = run.state === "running" || run.state === "ready";
    if (interrupted) {
      const resumable =
        manifest !== undefined &&
        manifest.capability === "read" &&
        manifest.idempotency === "idempotent";
      plan.set(run.nodeId, resumable ? "resume" : "cancel");
    } else {
      plan.set(run.nodeId, "resume");
    }
  }
  return plan;
}
