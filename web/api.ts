/** Thin fetch wrappers around the server's JSON API. */
import type {
  ConversationFields,
  ModelsResult,
  PostMessageBody,
  PostMessageResult,
  ReplyBody,
} from "../shared/api.ts";
import type { ChatNode, Conversation, ModelOption } from "../shared/tree.ts";

/** `text` parsed as JSON, or undefined when it is empty or not JSON (an HTML error page, a proxy failure). */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const value = parseJson(await response.text()) as { error?: string } | undefined;
  if (response.ok && value !== undefined) return value as T;
  throw new Error(
    value?.error ??
      `The server answered HTTP ${response.status} without JSON. Is the Tree Chat server running? Check its terminal.`,
  );
}

/** Models the server can use. */
export async function listModels(): Promise<ModelOption[]> {
  return (await call<ModelsResult>("GET", "/api/models")).models;
}

/** All conversations, most recently active first. */
export function listConversations(): Promise<Conversation[]> {
  return call("GET", "/api/conversations");
}

/** Every message of a conversation, oldest first (for the sidebar tree of a conversation that is not open). */
export function listNodes(conversationId: string): Promise<ChatNode[]> {
  return call("GET", `/api/conversations/${conversationId}/nodes`);
}

/** Create a conversation. */
export function createConversation(fields: ConversationFields = {}): Promise<Conversation> {
  return call("POST", "/api/conversations", fields);
}

/** Rename a conversation or change its system prompt or default model. */
export function updateConversation(id: string, fields: ConversationFields): Promise<Conversation> {
  return call("PATCH", `/api/conversations/${id}`, fields);
}

/** Delete a conversation and every message in it. */
export function deleteConversation(id: string): Promise<unknown> {
  return call("DELETE", `/api/conversations/${id}`);
}

/** Post a user message under `body.parentId`, with optional assistant replies. */
export function postMessage(conversationId: string, body: PostMessageBody): Promise<PostMessageResult> {
  return call("POST", `/api/conversations/${conversationId}/messages`, body);
}

/** Ask for more assistant replies to a user message. */
export async function requestReplies(nodeId: string, body: ReplyBody): Promise<ChatNode[]> {
  return (await call<{ replies: ChatNode[] }>("POST", `/api/nodes/${nodeId}/replies`, body)).replies;
}

/** Stop a reply that is still streaming. */
export function stopReply(nodeId: string): Promise<unknown> {
  return call("POST", `/api/nodes/${nodeId}/stop`);
}

/** Delete a message and its whole subtree. */
export function deleteNode(nodeId: string): Promise<unknown> {
  return call("DELETE", `/api/nodes/${nodeId}`);
}

/** URL of a conversation's server-sent event stream. */
export function eventsUrl(conversationId: string): string {
  return `/api/conversations/${conversationId}/events`;
}
