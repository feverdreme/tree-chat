/**
 * HTTP layer: a small JSON API, one server-sent event stream per
 * conversation, and the built web app from `dist/` when it exists.
 *
 *   GET    /api/models                       models usable on this machine
 *   GET    /api/conversations                list conversations
 *   POST   /api/conversations                create one
 *   PATCH  /api/conversations/:id            rename, change system prompt or model
 *   DELETE /api/conversations/:id            delete with all messages
 *   GET    /api/conversations/:id/events     event stream (snapshot first)
 *   GET    /api/conversations/:id/nodes      every message, oldest first
 *   POST   /api/conversations/:id/messages   post a message, optionally with replies
 *   POST   /api/nodes/:id/replies            more replies to a user message
 *   POST   /api/nodes/:id/stop               stop a streaming reply
 *   DELETE /api/nodes/:id                    delete a message and its subtree
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import type { ConversationFields, PostMessageBody, ReplyBody } from "../shared/api.ts";
import type { ModelOption } from "../shared/tree.ts";
import { Chat, RequestError } from "./chat.ts";
import { Hub } from "./hub.ts";
import type { Store } from "./store.ts";

const MAX_BODY_BYTES = 2_000_000;

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
};

export interface AppOptions {
  store: Store;
  models: ModelOption[];
  /** Folder with the built web app; requests outside /api are served from it. */
  staticDir?: string;
}

export interface App {
  server: Server;
  chat: Chat;
  /** Stop running replies, close event streams and the HTTP server. */
  close(): Promise<void>;
}

/** Build the HTTP server (not yet listening) around `store`. */
export function createApp(options: AppOptions): App {
  const hub = new Hub();
  const chat = new Chat(options.store, hub);
  const server = createServer((request, response) => {
    handle(request, response, options, chat, hub).catch((error) => sendError(response, error));
  });
  async function close(): Promise<void> {
    await chat.shutdown();
    hub.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  return { server, chat, close };
}

async function handle(
  request: IncomingMessage,
  response: ServerResponse,
  options: AppOptions,
  chat: Chat,
  hub: Hub,
): Promise<void> {
  const url = new URL(request.url ?? "/", "http://localhost");
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const method = request.method ?? "GET";
  const store = options.store;
  if (parts[0] !== "api") return serveStatic(url.pathname, response, options.staticDir);
  const [, resource, id, action] = parts;

  if (resource === "models" && method === "GET") return sendJson(response, 200, { models: options.models });

  if (resource === "conversations" && id === undefined) {
    if (method === "GET") return sendJson(response, 200, store.listConversations());
    if (method === "POST") {
      const body = (await readJson(request)) as ConversationFields;
      const model = body.model || options.models[0].id;
      const conversation = store.createConversation({
        title: body.title?.trim() || "New conversation",
        systemPrompt: body.systemPrompt ?? "",
        model,
      });
      return sendJson(response, 201, conversation);
    }
  }

  if (resource === "conversations" && id !== undefined) {
    if (action === undefined && method === "PATCH") {
      return sendJson(response, 200, chat.updateConversation(id, (await readJson(request)) as ConversationFields));
    }
    if (action === undefined && method === "DELETE") {
      chat.conversation(id);
      chat.deleteConversation(id);
      return sendJson(response, 200, { ok: true });
    }
    if (action === "events" && method === "GET") {
      const conversation = chat.conversation(id);
      return hub.subscribe(id, response, { type: "snapshot", conversation, nodes: store.listNodes(id) });
    }
    if (action === "nodes" && method === "GET") {
      chat.conversation(id);
      return sendJson(response, 200, store.listNodes(id));
    }
    if (action === "messages" && method === "POST") {
      const body = (await readJson(request)) as PostMessageBody;
      if (typeof body.content !== "string") throw new RequestError(400, "content must be a string");
      const result = chat.postMessage(id, body.parentId ?? null, body.content, body.replies ?? 1, body.model);
      return sendJson(response, 201, result);
    }
  }

  if (resource === "nodes" && id !== undefined) {
    if (action === "replies" && method === "POST") {
      const body = (await readJson(request)) as ReplyBody;
      return sendJson(response, 201, { replies: chat.reply(id, body.count ?? 1, body.model) });
    }
    if (action === "stop" && method === "POST") {
      chat.node(id);
      return sendJson(response, 200, { stopped: chat.stop(id) });
    }
    if (action === undefined && method === "DELETE") return sendJson(response, 200, { deleted: chat.deleteNode(id) });
  }

  throw new RequestError(404, `No route for ${method} ${url.pathname}`);
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  // An oversized body is still read to the end (and dropped): leaving the
  // loop early would destroy the socket and the client would get a reset
  // instead of the 413 answer.
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) throw new RequestError(413, "Request body too large");
  const text = Buffer.concat(chunks).toString("utf8");
  if (text === "") return {};
  try {
    const value = JSON.parse(text);
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new RequestError(400, "Body must be a JSON object");
  }
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}

function sendError(response: ServerResponse, error: unknown): void {
  if (response.headersSent) {
    response.end();
    return;
  }
  const status = error instanceof RequestError ? error.status : 500;
  const message = error instanceof Error ? error.message : String(error);
  if (status === 500) console.error(error);
  sendJson(response, status, { error: message });
}

/** Serve a file of the built app; unknown paths get index.html so the app can route itself. */
async function serveStatic(pathname: string, response: ServerResponse, dir: string | undefined): Promise<void> {
  if (!dir) throw new RequestError(404, "The web app is served by Vite in development (pnpm dev)");
  const relative = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, "");
  let file = join(dir, relative);
  if (!file.startsWith(dir)) throw new RequestError(403, "Forbidden");
  const info = await stat(file).catch(() => undefined);
  if (!info?.isFile()) file = join(dir, "index.html");
  const body = await readFile(file).catch(() => undefined);
  if (!body) throw new RequestError(404, "Run pnpm build first");
  response.writeHead(200, { "content-type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream" });
  response.end(body);
}
