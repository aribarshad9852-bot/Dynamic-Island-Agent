/**
 * stdio JSON-lines protocol (daemon side).
 *
 * One JSON envelope per line, versioned, zod-validated at every boundary.
 * See packages/contracts/src/ipc.ts for the message tables.
 */
import { createInterface } from "node:readline";
import { makeEnvelope, parseMessage, PROTOCOL_VERSION, type Envelope } from "@agent-island/contracts";

export interface ParsedFrame {
  kind: string;
  msgId: string;
  inReplyTo?: string;
  payload: unknown;
}

export class ProtocolWriter {
  constructor(private readonly write: (line: string) => void) {}

  send(kind: string, payload: unknown, msgId = `d_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, inReplyTo?: string): void {
    const envelope: Envelope = makeEnvelope(kind, msgId, payload, inReplyTo);
    try {
      this.write(JSON.stringify(envelope));
    } catch {
      // Writing to a closed pipe means the shell is gone; nothing to do.
    }
  }
}

/** Frame errors are reported, never thrown: one bad line must not kill the daemon. */
export function createReader(
  input: NodeJS.ReadableStream,
  onFrame: (frame: ParsedFrame) => void,
  onError: (message: string) => void,
): void {
  const rl = createInterface({ input });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      onError(`non-JSON line: ${line.slice(0, 120)}`);
      return;
    }
    const parsed = parseMessage(raw, "shellToDaemon");
    if (!parsed.ok) {
      // Unknown kinds within the same major version are ignored (forward
      // compatibility); malformed envelopes are reported.
      if (parsed.error.startsWith("unknown-kind:")) return;
      onError(parsed.error);
      return;
    }
    onFrame(parsed.msg);
  });
}

/** Compatibility guard for the handshake. */
export function protocolCompatible(v: number): boolean {
  return Math.trunc(v) === PROTOCOL_VERSION;
}
