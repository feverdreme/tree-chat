/**
 * Conversation logic: posting messages, generating replies on the
 * root-to-node path, stopping replies and deleting subtrees.
 *
 * Every change is written to the store first and then broadcast through the
 * hub, so a tab that reconnects gets the same state from its snapshot.
 */
import { MAX_REPLIES, type PostMessageResult } from "../shared/api.ts";
import {
  buildContext,
  indexChildren,
  pathTo,
  subtreeIds,
  type ChatNode,
  type ContextMessage,
  type Conversation,
} from "../shared/tree.ts";
import type { Hub } from "./hub.ts";
import { complete } from "./providers.ts";
import type { Store } from "./store.ts";

/** An error the HTTP layer reports with the given status code. */
export class RequestError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const TITLE_LENGTH = 60;

export class Chat {
  private store: Store;
  private hub: Hub;
  /** Replies being generated, by node id. */
  private running = new Map<string, AbortController>();
  /** Settles once every reply started so far has finished. */
  private pending = new Set<Promise<void>>();

  constructor(store: Store, hub: Hub) {
    this.store = store;
    this.hub = hub;
  }

  /** The conversation with `id`, or a 404 error. */
  conversation(id: string): Conversation {
    const conversation = this.store.getConversation(id);
    if (!conversation) throw new RequestError(404, "Conversation not found");
    return conversation;
  }

  /** The node with `id`, or a 404 error. */
  node(id: string): ChatNode {
    const node = this.store.getNode(id);
    if (!node) throw new RequestError(404, "Message not found");
    return node;
  }

  /** Update a conversation's title, system prompt or default model and broadcast it. */
  updateConversation(id: string, fields: Partial<Pick<Conversation, "title" | "systemPrompt" | "model">>): Conversation {
    const current = this.conversation(id);
    const updated = this.store.saveConversation({
      ...current,
      title: fields.title?.trim() || current.title,
      systemPrompt: fields.systemPrompt ?? current.systemPrompt,
      model: fields.model || current.model,
    });
    this.hub.send(id, { type: "conversation", conversation: updated });
    return updated;
  }

  /**
   * Add a user message under `parentId` (null starts a new root thread) and
   * start `replies` assistant replies to it.
   *
   * A message may be posted under an assistant reply (the usual case) or
   * under another user message; the context still follows the single path
   * from the root.
   */
  postMessage(
    conversationId: string,
    parentId: string | null,
    content: string,
    replies: number,
    model: string | undefined,
  ): PostMessageResult {
    const conversation = this.conversation(conversationId);
    if (content.trim() === "") throw new RequestError(400, "Message is empty");
    checkReplyCount(replies);
    if (parentId !== null && this.node(parentId).conversationId !== conversationId) {
      throw new RequestError(400, "Parent belongs to another conversation");
    }
    const node = this.store.addNode({
      conversationId,
      parentId,
      role: "user",
      content,
      model: null,
      status: "done",
    });
    this.hub.send(conversationId, { type: "node", node });
    const untitled = this.store.listNodes(conversationId).length === 1 && conversation.title === "New conversation";
    if (untitled) this.updateConversation(conversationId, { title: titleFrom(content) });
    else this.hub.send(conversationId, { type: "conversation", conversation: this.store.saveConversation(conversation) });
    return { node, replies: this.reply(node.id, replies, model) };
  }

  /** Start `count` new assistant replies to the user message `nodeId`, as siblings. */
  reply(nodeId: string, count: number, model: string | undefined): ChatNode[] {
    const parent = this.node(nodeId);
    if (parent.role !== "user") throw new RequestError(400, "Only user messages can be replied to by the model");
    checkReplyCount(count);
    const conversation = this.conversation(parent.conversationId);
    const nodes = new Map(this.store.listNodes(conversation.id).map((node) => [node.id, node]));
    const context = buildContext(pathTo(nodes, nodeId));
    const replies: ChatNode[] = [];
    for (let i = 0; i < count; i++) {
      const node = this.store.addNode({
        conversationId: conversation.id,
        parentId: nodeId,
        role: "assistant",
        content: "",
        model: model || conversation.model,
        status: "streaming",
      });
      this.hub.send(conversation.id, { type: "node", node });
      replies.push(node);
      this.track(this.generate(node, conversation.systemPrompt, context));
    }
    return replies;
  }

  /** Stop a reply that is still being generated. Returns false if it was not running. */
  stop(nodeId: string): boolean {
    const controller = this.running.get(nodeId);
    controller?.abort(new Error("Stopped"));
    return controller !== undefined;
  }

  /** Delete a node and everything below it, stopping any replies in that subtree. */
  deleteNode(nodeId: string): string[] {
    const node = this.node(nodeId);
    const ids = subtreeIds(indexChildren(this.store.listNodes(node.conversationId)), nodeId);
    for (const id of ids) this.stop(id);
    this.store.deleteNode(nodeId);
    this.hub.send(node.conversationId, { type: "deleted", ids });
    return ids;
  }

  /** Delete a conversation, stopping its running replies first. */
  deleteConversation(id: string): void {
    for (const node of this.store.listNodes(id)) this.stop(node.id);
    this.store.deleteConversation(id);
  }

  /** Stop every running reply and wait for them to be recorded. */
  async shutdown(): Promise<void> {
    for (const controller of this.running.values()) controller.abort(new Error("Server shutting down"));
    await this.idle();
  }

  /** Resolve once no reply is being generated. */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.all(this.pending);
  }

  private track(task: Promise<void>): void {
    this.pending.add(task);
    task.finally(() => this.pending.delete(task));
  }

  private async generate(node: ChatNode, system: string, context: ContextMessage[]): Promise<void> {
    const controller = new AbortController();
    this.running.set(node.id, controller);
    let length = 0;
    let status: ChatNode["status"] = "done";
    let error: string | null = null;
    try {
      const stream = complete({ model: node.model ?? "", system, messages: context, signal: controller.signal });
      for await (const text of stream) {
        if (controller.signal.aborted) break;
        this.store.appendContent(node.id, text);
        this.hub.send(node.conversationId, { type: "delta", id: node.id, offset: length, text });
        length += text.length;
      }
      if (controller.signal.aborted) status = "stopped";
    } catch (caught) {
      if (controller.signal.aborted) status = "stopped";
      else {
        status = "error";
        error = caught instanceof Error ? caught.message : String(caught);
      }
    } finally {
      this.running.delete(node.id);
    }
    const finished = this.store.finishNode(node.id, status, error);
    if (finished) this.hub.send(node.conversationId, { type: "node", node: finished });
  }
}

function checkReplyCount(count: number): void {
  if (!Number.isInteger(count) || count < 0 || count > MAX_REPLIES) {
    throw new RequestError(400, `Reply count must be between 0 and ${MAX_REPLIES}`);
  }
}

/** A conversation title from its first message: the first line, shortened. */
export function titleFrom(content: string): string {
  const line = content.trim().split("\n")[0].trim();
  return line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH - 1)}…` : line;
}
