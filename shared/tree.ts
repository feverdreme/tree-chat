/**
 * Core data model of Tree Chat, shared by the server and the browser.
 *
 * A conversation is a forest of message nodes. Every node points at its
 * parent, so any number of replies can hang off one message. The model
 * never sees the tree: the context for a reply is the single path from the
 * root down to the message being replied to.
 */

export type Role = "user" | "assistant";

/** `streaming` while a reply is being generated; the other states are final. */
export type NodeStatus = "done" | "streaming" | "stopped" | "error";

export interface ChatNode {
  id: string;
  conversationId: string;
  parentId: string | null;
  role: Role;
  content: string;
  /** Model id ("provider:model") that wrote an assistant node; null for user nodes. */
  model: string | null;
  status: NodeStatus;
  error: string | null;
  createdAt: number;
}

export interface Conversation {
  id: string;
  title: string;
  systemPrompt: string;
  /** Model id used for new replies unless a request names another. */
  model: string;
  createdAt: number;
  updatedAt: number;
}

export interface ContextMessage {
  role: Role;
  content: string;
}

export interface ModelOption {
  /** "provider:model", e.g. "anthropic:claude-sonnet-5-5". */
  id: string;
  label: string;
}

export type ChildIndex = Map<string | null, ChatNode[]>;

function byCreation(a: ChatNode, b: ChatNode): number {
  return a.createdAt - b.createdAt || a.id.localeCompare(b.id);
}

/**
 * Group nodes by parent id, each group ordered oldest first.
 *
 * Root nodes are listed under the key `null`.
 */
export function indexChildren(nodes: Iterable<ChatNode>): ChildIndex {
  const index: ChildIndex = new Map();
  for (const node of nodes) {
    const group = index.get(node.parentId);
    if (group) group.push(node);
    else index.set(node.parentId, [node]);
  }
  for (const group of index.values()) group.sort(byCreation);
  return index;
}

/**
 * Return the nodes from the root down to `id`, inclusive.
 *
 * Returns an empty list for `null` or an unknown id. A parent id that is
 * missing from `nodes` ends the walk, so a partial map yields a partial path.
 */
export function pathTo(nodes: ReadonlyMap<string, ChatNode>, id: string | null): ChatNode[] {
  const path: ChatNode[] = [];
  const seen = new Set<string>();
  let node = id === null ? undefined : nodes.get(id);
  while (node && !seen.has(node.id)) {
    seen.add(node.id);
    path.push(node);
    node = node.parentId === null ? undefined : nodes.get(node.parentId);
  }
  return path.reverse();
}

/**
 * Turn a root-to-node path into the linear message list a model receives.
 *
 * Failed and empty nodes are skipped, and consecutive messages of the same
 * role are joined with a blank line, because chat APIs expect turns to
 * alternate between user and assistant.
 */
export function buildContext(path: readonly ChatNode[]): ContextMessage[] {
  const messages: ContextMessage[] = [];
  for (const node of path) {
    const content = node.content.trim();
    if (node.status === "error" || content === "") continue;
    const last = messages.at(-1);
    if (last && last.role === node.role) last.content += `\n\n${content}`;
    else messages.push({ role: node.role, content });
  }
  return messages;
}

/**
 * Apply a streamed chunk that starts at character `offset` of a reply.
 *
 * Returns the new content, the unchanged content when the chunk is already
 * included, or null when chunks before `offset` were missed (the caller then
 * waits for the final full node).
 */
export function applyDelta(content: string, offset: number, text: string): string | null {
  if (offset > content.length) return null;
  const end = offset + text.length;
  if (end <= content.length) return content;
  return content + text.slice(content.length - offset);
}

/**
 * Follow children down from `id` to a leaf.
 *
 * At each fork the child recorded in `preferred` (keyed by parent id) wins;
 * without a preference the newest child is taken. Returns the leaf's id.
 */
export function leafFrom(
  children: ChildIndex,
  id: string,
  preferred: ReadonlyMap<string, string>,
): string {
  let current = id;
  for (;;) {
    const kids = children.get(current);
    if (!kids || kids.length === 0) return current;
    const choice = preferred.get(current);
    current = kids.find((kid) => kid.id === choice)?.id ?? kids[kids.length - 1].id;
  }
}

/** Return `id` and the ids of all its descendants. */
export function subtreeIds(children: ChildIndex, id: string): string[] {
  const ids: string[] = [];
  const stack = [id];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    ids.push(current);
    for (const kid of children.get(current) ?? []) stack.push(kid.id);
  }
  return ids;
}
