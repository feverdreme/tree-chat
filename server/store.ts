/**
 * SQLite persistence for conversations and their message trees.
 *
 * Each node row keeps a foreign key to its parent with ON DELETE CASCADE, so
 * deleting one node removes the whole subtree below it.
 */
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type { ChatNode, Conversation, NodeStatus, Role } from "../shared/tree.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  system_prompt TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES nodes(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  model TEXT,
  status TEXT NOT NULL,
  error TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS nodes_by_conversation ON nodes(conversation_id);
CREATE INDEX IF NOT EXISTS nodes_by_parent ON nodes(parent_id);
`;

const CONVERSATION_COLUMNS = `id, title, system_prompt AS systemPrompt, model,
  created_at AS createdAt, updated_at AS updatedAt`;

const NODE_COLUMNS = `id, conversation_id AS conversationId, parent_id AS parentId, role,
  content, model, status, error, created_at AS createdAt`;

export interface NewNode {
  conversationId: string;
  parentId: string | null;
  role: Role;
  content: string;
  model: string | null;
  status: NodeStatus;
}

export class Store {
  private db: DatabaseSync;
  private lastTime = 0;

  /** Open (or create) the database at `path`; ":memory:" gives a throwaway store. */
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
    // A reply that was streaming when the server last stopped can never finish.
    this.db.exec("UPDATE nodes SET status = 'stopped' WHERE status = 'streaming'");
  }

  /** Close the database. */
  close(): void {
    this.db.close();
  }

  /** Strictly increasing millisecond timestamps, so creation order is never a tie. */
  private now(): number {
    this.lastTime = Math.max(Date.now(), this.lastTime + 1);
    return this.lastTime;
  }

  /** All conversations, most recently active first. */
  listConversations(): Conversation[] {
    return this.db
      .prepare(`SELECT ${CONVERSATION_COLUMNS} FROM conversations ORDER BY updated_at DESC`)
      .all() as unknown as Conversation[];
  }

  /** One conversation, or undefined when the id is unknown. */
  getConversation(id: string): Conversation | undefined {
    return this.db
      .prepare(`SELECT ${CONVERSATION_COLUMNS} FROM conversations WHERE id = ?`)
      .get(id) as unknown as Conversation | undefined;
  }

  /** Create a conversation and return it. */
  createConversation(fields: Pick<Conversation, "title" | "systemPrompt" | "model">): Conversation {
    const time = this.now();
    const conversation: Conversation = { id: randomUUID(), ...fields, createdAt: time, updatedAt: time };
    this.db
      .prepare(
        `INSERT INTO conversations (id, title, system_prompt, model, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(conversation.id, conversation.title, conversation.systemPrompt, conversation.model, time, time);
    return conversation;
  }

  /** Save the editable fields of `conversation` and mark it as just used. */
  saveConversation(conversation: Conversation): Conversation {
    const updated = { ...conversation, updatedAt: this.now() };
    this.db
      .prepare("UPDATE conversations SET title = ?, system_prompt = ?, model = ?, updated_at = ? WHERE id = ?")
      .run(updated.title, updated.systemPrompt, updated.model, updated.updatedAt, updated.id);
    return updated;
  }

  /** Delete a conversation with all of its nodes. */
  deleteConversation(id: string): void {
    this.db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
  }

  /** Every node of a conversation, oldest first. */
  listNodes(conversationId: string): ChatNode[] {
    return this.db
      .prepare(`SELECT ${NODE_COLUMNS} FROM nodes WHERE conversation_id = ? ORDER BY created_at`)
      .all(conversationId) as unknown as ChatNode[];
  }

  /** One node, or undefined when the id is unknown. */
  getNode(id: string): ChatNode | undefined {
    return this.db.prepare(`SELECT ${NODE_COLUMNS} FROM nodes WHERE id = ?`).get(id) as unknown as
      | ChatNode
      | undefined;
  }

  /** Insert a node and return it. */
  addNode(fields: NewNode): ChatNode {
    const node: ChatNode = { id: randomUUID(), ...fields, error: null, createdAt: this.now() };
    this.db
      .prepare(
        `INSERT INTO nodes (id, conversation_id, parent_id, role, content, model, status, error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(node.id, node.conversationId, node.parentId, node.role, node.content, node.model, node.status, node.createdAt);
    return node;
  }

  /** Append streamed text to a node's content. */
  appendContent(id: string, text: string): void {
    this.db.prepare("UPDATE nodes SET content = content || ? WHERE id = ?").run(text, id);
  }

  /** Record the final status of a reply; returns the updated node, or undefined if it was deleted. */
  finishNode(id: string, status: NodeStatus, error: string | null): ChatNode | undefined {
    this.db.prepare("UPDATE nodes SET status = ?, error = ? WHERE id = ?").run(status, error, id);
    return this.getNode(id);
  }

  /** Delete a node; the foreign keys remove its descendants too. */
  deleteNode(id: string): void {
    this.db.prepare("DELETE FROM nodes WHERE id = ?").run(id);
  }
}
