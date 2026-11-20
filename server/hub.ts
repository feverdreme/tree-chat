/**
 * Server-sent event fan-out: every open browser tab subscribes to one
 * conversation and receives each change to it as it happens.
 */
import type { ServerResponse } from "node:http";
import type { ServerEvent } from "../shared/api.ts";

const HEARTBEAT_MS = 25_000;

export class Hub {
  private clients = new Map<string, Set<ServerResponse>>();
  private heartbeat: NodeJS.Timeout;

  constructor() {
    // A comment line now and then keeps proxies from closing idle streams.
    this.heartbeat = setInterval(() => this.writeAll(": ping\n\n"), HEARTBEAT_MS);
    this.heartbeat.unref();
  }

  /** Turn `response` into an event stream for `conversationId`, starting with `first`. */
  subscribe(conversationId: string, response: ServerResponse, first: ServerEvent): void {
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    response.write(format(first));
    let group = this.clients.get(conversationId);
    if (!group) {
      group = new Set();
      this.clients.set(conversationId, group);
    }
    group.add(response);
    response.on("close", () => this.unsubscribe(conversationId, response));
  }

  /** Send `event` to every subscriber of `conversationId`. */
  send(conversationId: string, event: ServerEvent): void {
    const payload = format(event);
    for (const response of this.clients.get(conversationId) ?? []) response.write(payload);
  }

  /** End every open stream and stop the heartbeat. */
  close(): void {
    clearInterval(this.heartbeat);
    for (const group of this.clients.values()) for (const response of group) response.end();
    this.clients.clear();
  }

  private unsubscribe(conversationId: string, response: ServerResponse): void {
    const group = this.clients.get(conversationId);
    group?.delete(response);
    if (group?.size === 0) this.clients.delete(conversationId);
  }

  private writeAll(payload: string): void {
    for (const group of this.clients.values()) for (const response of group) response.write(payload);
  }
}

function format(event: ServerEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}
