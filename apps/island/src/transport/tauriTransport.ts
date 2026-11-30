/**
 * Tauri-backed transport. Commands go to the Rust shell via `invoke`;
 * shell/daemon events arrive on the `shell://event` channel as JSON payloads
 * (validated shape-side by the provider before use).
 */
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { IslandTransport, ShellEvent, UiCommand } from "./transport.js";

interface ShellEventPayload {
  channel: string;
  data: unknown;
}

export class TauriTransport implements IslandTransport {
  readonly mode = "tauri" as const;
  private handlers = new Set<(e: ShellEvent) => void>();
  private unlisten: UnlistenFn | null = null;
  private queue: ShellEventPayload[] = [];

  async bind(): Promise<void> {
    this.unlisten = await listen<ShellEventPayload>("shell://event", (e) => {
      const payload = e.payload;
      if (!payload || typeof payload !== "object" || !("channel" in payload)) return;
      this.dispatch(payload);
    });
    // Deliver events that arrived before bind completed.
    const queued = this.queue.splice(0);
    for (const item of queued) this.dispatch(item);
  }

  private dispatch(payload: ShellEventPayload): void {
    if (!this.unlisten) {
      this.queue.push(payload);
      return;
    }
    const event = payload.data as ShellEvent | undefined;
    if (!event || typeof event !== "object" || !("kind" in event)) return;
    for (const h of this.handlers) h(event);
  }

  send(cmd: UiCommand): void {
    void invoke("ui_command", { kind: cmd.kind, payload: cmd });
  }

  onEvent(handler: (e: ShellEvent) => void): () => void {
    this.handlers.add(handler);
    // Binding happens lazily on first subscription.
    if (!this.unlisten) void this.bind();
    return () => {
      this.handlers.delete(handler);
    };
  }
}
