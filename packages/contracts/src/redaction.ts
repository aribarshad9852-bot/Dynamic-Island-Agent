/**
 * Shared redaction helpers. Every boundary that produces user-visible or
 * logged text funnels through these so secrets and sensitive content never
 * reach logs, the compact island, or diagnostics.
 */

/** Patterns that look like credentials / tokens. */
const SECRET_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\b(sk|pk)-[A-Za-z0-9_-]{16,}\b/g, label: "key" },
  { re: /\bBearer\s+[A-Za-z0-9._-]{10,}\b/gi, label: "token" },
  { re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g, label: "jwt" },
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, label: "github-token" },
  { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, label: "slack-token" },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, label: "aws-key" },
  { re: /\b(?:api[_-]?key|token|secret|password)\s*[:=]\s*\S+/gi, label: "credential" },
];

/**
 * Replace anything that looks like a credential with a redaction marker.
 * Order matters: longer structured patterns first.
 */
export function redactSecrets(input: string): string {
  let out = input;
  for (const { re, label } of SECRET_PATTERNS) {
    out = out.replace(re, `[${label}:REDACTED]`);
  }
  return out;
}

/** Hard size cap for any text that crosses a boundary (audit, island, logs). */
export const MAX_BOUNDARY_TEXT = 4000;

/** Redact secrets and clamp length; used for tool outputs and audit details. */
export function redactAndClamp(input: string, max = MAX_BOUNDARY_TEXT): string {
  const redacted = redactSecrets(input);
  if (redacted.length <= max) return redacted;
  return `${redacted.slice(0, max - 15)}…[truncated ${redacted.length - max + 15} chars]`;
}

/**
 * Deep-redact string values inside an object (keys matching secret-ish names
 * are dropped entirely). Returns a JSON-safe copy.
 */
export function redactObject(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[depth-limit]";
  if (typeof value === "string") return redactSecrets(value);
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => redactObject(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/secret|token|password|api[-_]?key|authorization|cookie/i.test(k)) {
        out[k] = "[REDACTED]";
        continue;
      }
      out[k] = redactObject(v, depth + 1);
    }
    return out;
  }
  return value;
}

/** FNV-1a hash (fast, dependency-free) — hex string. For audit payload hashes. */
export function hashPayload(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value) ?? "";
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/**
 * True when a string contains content that must not appear on the compact
 * island: long prose, email subjects, file paths with user directories, URLs
 * with query strings.
 */
export function looksSensitive(text: string): boolean {
  if (text.length > 120) return true;
  if (/[A-Z]:\\|\/home\/|\/Users\//.test(text)) return true;
  if (/https?:\/\/\S+\?\S+/.test(text)) return true;
  return false;
}
