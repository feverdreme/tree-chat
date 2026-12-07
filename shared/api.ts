/** Shapes exchanged between the browser and the server. */
import type { ChatNode, Conversation, ModelOption } from "./tree.ts";

/**
 * Port the server listens on when neither `--port` nor PORT is given; the Vite
 * dev proxy points at it too. Not 8787, which other local tools often hold.
 */
export const DEFAULT_PORT = 8790;

/** Most replies one request may ask for at once. */
export const MAX_REPLIES = 4;

/**
 * Messages on a conversation's event stream.
 *
 * The first message is always a `snapshot`; after that the server sends
 * every change, so the browser never has to poll.
 */
export type ServerEvent =
  | { type: "snapshot"; conversation: Conversation; nodes: ChatNode[] }
  | { type: "conversation"; conversation: Conversation }
  | { type: "node"; node: ChatNode }
  | { type: "delta"; id: string; offset: number; text: string }
  | { type: "deleted"; ids: string[] };

export interface ConversationFields {
  title?: string;
  systemPrompt?: string;
  model?: string;
}

/** Body of POST /api/conversations/:id/messages. */
export interface PostMessageBody {
  /** The message being replied to; null starts a new root thread. */
  parentId: string | null;
  content: string;
  /** How many assistant replies to generate (0 posts the message alone). */
  replies?: number;
  model?: string;
}

export interface PostMessageResult {
  node: ChatNode;
  replies: ChatNode[];
}

/** Body of POST /api/nodes/:id/replies: more assistant replies to a user message. */
export interface ReplyBody {
  count?: number;
  model?: string;
}

export interface ModelsResult {
  models: ModelOption[];
}
