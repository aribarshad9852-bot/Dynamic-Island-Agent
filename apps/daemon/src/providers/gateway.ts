/**
 * Provider gateway.
 *
 * The generic local workflow engine is the DEFAULT for every provider:
 * adapters translate provider responses into declarative workflow graphs
 * (validated with Zod + the workflow validator) — never executable code.
 *
 * Key material lives in Windows Credential Manager; the gateway receives a
 * `resolveSecret` callback that round-trips through the shell. Keys are held
 * only for the duration of a call and are never logged.
 */
import { WorkflowGraph, type AgentRequest, type ProviderAdapter, type ProviderCapabilities, type ProviderEvent, type ProviderValidation } from "@agent-island/contracts";
import { MockProvider, safeTitleFor } from "./mock.js";

export type SecretResolver = (account: string) => Promise<string | null>;

/* ------------------------------------------------------------------ *
 * Shared planning prompt (tools → JSON graph)
 * ------------------------------------------------------------------ */

function toolCatalog(tools: Array<{ id: string }>): string {
  return tools
    .map((t) => `- ${t.id}`)
    .join("\n");
}

function planningPrompt(request: AgentRequest): string {
  const objective = request.context.grantedFolders.length > 0
    ? request.objective
    : `${request.objective}\n(Note: no folders are currently granted; prefer tools that do not need file access.)`;
  return [
    "You plan safe agent workflows. Reply with ONLY a JSON object of shape:",
    '{"nodes":[{"id":"a","kind":"tool","toolId":"files.list","title":"Scan files","input":{...},"dependsOn":[]},',
    '{"id":"r","kind":"reduce","title":"Summarize","reduceStrategy":"summarize","dependsOn":["a"]}]}',
    "Rules: use ONLY the tools listed below; every node id must be unique; dependsOn must reference existing ids;",
    "no code, no shell, no arbitrary host actions — the local engine validates and executes everything.",
    "",
    `Objective: ${objective}`,
    "",
    "Available tools:",
    toolCatalog(request.context.tools as Array<{ id: string }>),
  ].join("\n");
}

/** Parse and validate a provider's graph output. Throws typed errors. */
export function parsePlannedGraph(raw: string, planId: string): WorkflowGraph {
  // Strip markdown fences if the model added them.
  const stripped = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const parsed: unknown = JSON.parse(stripped);
  const graph = WorkflowGraph.parse(parsed);
  return { planId, nodes: graph.nodes };
}

/* ------------------------------------------------------------------ *
 * Live HTTP adapter base
 * ------------------------------------------------------------------ */

abstract class HttpProvider implements ProviderAdapter {
  abstract readonly id: ProviderCapabilities["id"];
  abstract readonly capabilities: ProviderCapabilities;

  constructor(
    protected readonly opts: { resolveSecret: SecretResolver; model?: string; baseUrl?: string },
  ) {}

  protected abstract apiKeyAccount(): string;
  protected abstract endpoint(): string;
  protected abstract headers(key: string): Record<string, string>;
  protected abstract body(model: string, prompt: string): unknown;
  protected abstract extractText(response: unknown): string;

  async validateConfiguration(): Promise<ProviderValidation> {
    const key = await this.opts.resolveSecret(this.apiKeyAccount());
    const checkedAt = new Date().toISOString();
    if (!key) {
      return {
        ok: false,
        message: `No API key stored for ${this.displayName()}. Save one in Settings → Provider.`,
        checkedAt,
      };
    }
    return { ok: true, message: "Key present in Windows Credential Manager", checkedAt };
  }

  protected displayName(): string {
    return this.capabilities.displayName;
  }

  async *createWorkflow(request: AgentRequest): AsyncIterable<ProviderEvent> {
    const key = await this.opts.resolveSecret(this.apiKeyAccount());
    if (!key) {
      yield {
        kind: "error",
        code: "missing-key",
        message: `No API key for ${this.displayName()}. Add it in Settings → Provider, or switch to the local mock provider.`,
      };
      return;
    }
    yield { kind: "status", message: "Asking the provider to plan the workflow" };
    try {
      const response = await fetch(this.endpoint(), {
        method: "POST",
        headers: this.headers(key),
        body: JSON.stringify(this.body(this.opts.model ?? this.defaultModel(), planningPrompt(request))),
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        yield {
          kind: "error",
          code: `http-${response.status}`,
          message: `${this.displayName()} returned ${response.status}: ${text.slice(0, 160)}`,
        };
        return;
      }
      const json: unknown = await response.json();
      const graph = parsePlannedGraph(this.extractText(json), `${this.id}_${Date.now().toString(36)}`);
      yield { kind: "plan", graph, safeTitle: safeTitleFor(request.objective) };
    } catch (err) {
      yield {
        kind: "error",
        code: "request-failed",
        message: `${this.displayName()} request failed: ${(err as Error).message}`,
      };
    }
  }

  protected defaultModel(): string {
    return "";
  }

  async summarize(input: {
    objective: string;
    results: Array<{ nodeId: string; title: string; label: string }>;
  }): Promise<{ safeTitle: string; message: string; privacy: "redacted" | "normal" }> {
    // Local deterministic reduction; providers are not needed for the
    // glanceable summary (privacy: results never leave the machine here).
    const parts = input.results.map((r) => r.label).filter(Boolean);
    return {
      safeTitle: safeTitleFor(input.objective),
      message: parts.length > 0 ? `${input.results.length} steps completed — ${parts[parts.length - 1]}` : "Task finished",
      privacy: "normal",
    };
  }
}

/* ------------------------------------------------------------------ *
 * Anthropic (Claude)
 * ------------------------------------------------------------------ */

interface AnthropicResponse {
  content?: Array<{ type: string; text?: string }>;
}

export class AnthropicProvider extends HttpProvider {
  readonly id = "anthropic" as const;
  readonly capabilities: ProviderCapabilities = {
    id: "anthropic",
    displayName: "Anthropic (Claude)",
    plansWorkflows: true,
    programmaticToolCalling: true,
    streamingSummary: true,
    byokSupported: true,
  };

  protected apiKeyAccount(): string {
    return "anthropic";
  }

  protected override endpoint(): string {
    return "https://api.anthropic.com/v1/messages";
  }

  protected headers(key: string): Record<string, string> {
    return {
      "content-type": "application/json",
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
    };
  }

  protected body(model: string, prompt: string): unknown {
    return {
      model: model || "claude-sonnet-4-5",
      max_tokens: 1024,
      messages: [{ role: "user", content: prompt }],
    };
  }

  protected extractText(response: unknown): string {
    const r = response as AnthropicResponse;
    return r.content?.filter((c) => c.type === "text").map((c) => c.text ?? "").join("") ?? "";
  }

  protected override defaultModel(): string {
    return "claude-sonnet-4-5";
  }
}

/* ------------------------------------------------------------------ *
 * OpenAI + OpenAI-compatible
 * ------------------------------------------------------------------ */

interface OpenAiResponse {
  choices?: Array<{ message?: { content?: string } }>;
}

abstract class OpenAiBase extends HttpProvider {
  protected apiKeyAccount(): string {
    return this.id;
  }

  protected headers(key: string): Record<string, string> {
    return { "content-type": "application/json", authorization: `Bearer ${key}` };
  }

  protected body(model: string, prompt: string): unknown {
    return {
      model,
      messages: [
        { role: "system", content: "You output only valid JSON workflow graphs." },
        { role: "user", content: prompt },
      ],
      response_format: { type: "json_object" },
    };
  }

  protected extractText(response: unknown): string {
    const r = response as OpenAiResponse;
    return r.choices?.[0]?.message?.content ?? "";
  }
}

export class OpenAiProvider extends OpenAiBase {
  readonly id = "openai" as const;
  readonly capabilities: ProviderCapabilities = {
    id: "openai",
    displayName: "OpenAI",
    plansWorkflows: true,
    programmaticToolCalling: false,
    streamingSummary: false,
    byokSupported: true,
  };

  protected override endpoint(): string {
    return "https://api.openai.com/v1/chat/completions";
  }

  protected override defaultModel(): string {
    return "gpt-4o-mini";
  }
}

export class OpenAiCompatibleProvider extends OpenAiBase {
  readonly id = "openai-compatible" as const;
  readonly capabilities: ProviderCapabilities = {
    id: "openai-compatible",
    displayName: "OpenAI-compatible (BYO base URL)",
    plansWorkflows: true,
    programmaticToolCalling: false,
    streamingSummary: false,
    byokSupported: true,
  };

  protected override endpoint(): string {
    return this.opts.baseUrl ?? "https://api.openai.com/v1/chat/completions";
  }

  protected override defaultModel(): string {
    return "gpt-4o-mini";
  }
}

/* ------------------------------------------------------------------ *
 * Google Gemini
 * ------------------------------------------------------------------ */

interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
}

export class GeminiProvider extends HttpProvider {
  readonly id = "gemini" as const;
  readonly capabilities: ProviderCapabilities = {
    id: "gemini",
    displayName: "Google Gemini",
    plansWorkflows: true,
    programmaticToolCalling: false,
    streamingSummary: false,
    byokSupported: true,
  };

  protected apiKeyAccount(): string {
    return "gemini";
  }

  protected override endpoint(): string {
    const model = this.opts.model || "gemini-2.0-flash";
    return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  }

  protected headers(key: string): Record<string, string> {
    return { "content-type": "application/json", "x-goog-api-key": key };
  }

  protected body(model: string, prompt: string): unknown {
    return {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: "application/json" },
    };
  }

  protected extractText(response: unknown): string {
    const r = response as GeminiResponse;
    return r.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  }

  protected override defaultModel(): string {
    return "gemini-2.0-flash";
  }
}

/** Build the gateway from settings. The mock needs no key. */
export function buildGateway(args: {
  providerId: string;
  resolveSecret: SecretResolver;
  model?: string;
  baseUrl?: string;
}): ProviderAdapter {
  switch (args.providerId) {
    case "anthropic":
      return new AnthropicProvider({ resolveSecret: args.resolveSecret, model: args.model });
    case "openai":
      return new OpenAiProvider({ resolveSecret: args.resolveSecret, model: args.model });
    case "openai-compatible":
      return new OpenAiCompatibleProvider({ resolveSecret: args.resolveSecret, model: args.model, baseUrl: args.baseUrl });
    case "gemini":
      return new GeminiProvider({ resolveSecret: args.resolveSecret, model: args.model });
    default:
      return new MockProvider();
  }
}
