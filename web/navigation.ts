/**
 * Pure helpers the views use to move around a message tree: siblings,
 * keyboard moves, remembered branch choices, statistics and the minimap
 * layout. None of them touch the DOM.
 */
import { leafFrom, pathTo, type ChatNode, type ChildIndex } from "../shared/tree.ts";

export type Move = "parent" | "child" | "prev" | "next";

/** The node's siblings (itself included), oldest first. */
export function siblingsOf(children: ChildIndex, node: ChatNode): ChatNode[] {
  return children.get(node.parentId) ?? [node];
}

/** Id of the most recently created node, or null for an empty tree. */
export function newestNode(nodes: ReadonlyMap<string, ChatNode>): string | null {
  let newest: ChatNode | null = null;
  for (const node of nodes.values()) if (!newest || node.createdAt > newest.createdAt) newest = node;
  return newest?.id ?? null;
}

/**
 * Where a keyboard move from `id` lands, or null when there is nowhere to go.
 *
 * "child" follows the remembered branch choice at a fork (newest child when
 * there is none); "prev" and "next" step between siblings.
 */
export function neighbor(
  nodes: ReadonlyMap<string, ChatNode>,
  children: ChildIndex,
  preferred: ReadonlyMap<string, string>,
  id: string,
  move: Move,
): string | null {
  const node = nodes.get(id);
  if (!node) return null;
  if (move === "parent") return node.parentId;
  if (move === "child") {
    const kids = children.get(id) ?? [];
    if (kids.length === 0) return null;
    return kids.find((kid) => kid.id === preferred.get(id))?.id ?? kids[kids.length - 1].id;
  }
  const siblings = siblingsOf(children, node);
  const index = siblings.findIndex((sibling) => sibling.id === id) + (move === "next" ? 1 : -1);
  return siblings[index]?.id ?? null;
}

/**
 * Record the branch taken at every fork on the path to `id`.
 *
 * Returns a new map from parent id to the chosen child id, so switching away
 * from a branch and back again returns to the same place.
 */
export function rememberPath(
  preferred: ReadonlyMap<string, string>,
  nodes: ReadonlyMap<string, ChatNode>,
  id: string | null,
): Map<string, string> {
  const next = new Map(preferred);
  for (const node of pathTo(nodes, id)) if (node.parentId !== null) next.set(node.parentId, node.id);
  return next;
}

/**
 * The leaf a sibling switch lands on: `delta` steps along the siblings
 * (wrapping around), then down the remembered branches to a leaf.
 */
export function switchSibling(
  children: ChildIndex,
  preferred: ReadonlyMap<string, string>,
  node: ChatNode,
  delta: number,
): string {
  const siblings = siblingsOf(children, node);
  const index = siblings.findIndex((sibling) => sibling.id === node.id);
  const target = siblings[(index + delta + siblings.length) % siblings.length];
  return leafFrom(children, target.id, preferred);
}

/** Total number of messages in the subtrees below `id` (the node itself excluded). */
export function descendantCount(children: ChildIndex, id: string): number {
  let count = 0;
  const stack = [...(children.get(id) ?? [])];
  while (stack.length > 0) {
    const node = stack.pop() as ChatNode;
    count++;
    stack.push(...(children.get(node.id) ?? []));
  }
  return count;
}

export interface TreeStats {
  messages: number;
  /** Messages with more than one reply. */
  forks: number;
  /** Messages with no reply: the ends of all threads. */
  leaves: number;
  /** Length of the longest root-to-leaf path. */
  depth: number;
}

/** Count messages, forks, leaves and the deepest path of a tree. */
export function treeStats(nodes: ReadonlyMap<string, ChatNode>, children: ChildIndex): TreeStats {
  let forks = 0;
  let leaves = 0;
  let depth = 0;
  const stack: [string, number][] = (children.get(null) ?? []).map((root) => [root.id, 1]);
  while (stack.length > 0) {
    const [id, level] = stack.pop() as [string, number];
    const kids = children.get(id) ?? [];
    depth = Math.max(depth, level);
    if (kids.length === 0) leaves++;
    if (kids.length > 1) forks++;
    for (const kid of kids) stack.push([kid.id, level + 1]);
  }
  return { messages: nodes.size, forks, leaves, depth };
}

export interface MapPoint {
  node: ChatNode;
  /** Column: leaves take consecutive columns, a parent sits centered over its children. */
  x: number;
  /** Row: the node's depth, roots at 0. */
  y: number;
  parent: { x: number; y: number } | null;
}

/** Lay the tree out for the minimap: one row per depth, one column per leaf. */
export function minimapLayout(children: ChildIndex): { points: MapPoint[]; columns: number; rows: number } {
  const placed = new Map<string, MapPoint>();
  let column = 0;
  let rows = 0;
  // Post-order walk without recursion, so very long threads cannot overflow the stack.
  const stack: { node: ChatNode; depth: number; expanded: boolean }[] = [...(children.get(null) ?? [])]
    .reverse()
    .map((node) => ({ node, depth: 0, expanded: false }));
  while (stack.length > 0) {
    const item = stack[stack.length - 1];
    const kids = children.get(item.node.id) ?? [];
    if (!item.expanded && kids.length > 0) {
      item.expanded = true;
      for (let i = kids.length - 1; i >= 0; i--) stack.push({ node: kids[i], depth: item.depth + 1, expanded: false });
      continue;
    }
    stack.pop();
    const x = kids.length === 0 ? column++ : (placed.get(kids[0].id)!.x + placed.get(kids[kids.length - 1].id)!.x) / 2;
    placed.set(item.node.id, { node: item.node, x, y: item.depth, parent: null });
    rows = Math.max(rows, item.depth + 1);
  }
  const points = [...placed.values()];
  for (const point of points) {
    const parent = point.node.parentId === null ? undefined : placed.get(point.node.parentId);
    point.parent = parent ? { x: parent.x, y: parent.y } : null;
  }
  return { points, columns: column, rows };
}
