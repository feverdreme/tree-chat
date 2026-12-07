/**
 * Tests of the pure tree logic shared by server and browser: path context,
 * streaming deltas, navigation, branch memory, statistics, minimap layout, the
 * sidebar's subchat tree and the browser state reducer.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyDelta, buildContext, indexChildren, leafFrom, pathTo, subtreeIds, type ChatNode } from "../shared/tree.ts";
import {
  descendantCount,
  minimapLayout,
  neighbor,
  newestNode,
  rememberPath,
  siblingsOf,
  subchatTitle,
  subchatTree,
  switchSibling,
  treeStats,
  type Subchat,
} from "../web/navigation.ts";
import { EMPTY_STATE, reduce } from "../web/state.ts";

let clock = 0;

function node(id: string, parentId: string | null, role: ChatNode["role"], content = id, status: ChatNode["status"] = "done"): ChatNode {
  return { id, conversationId: "c", parentId, role, content, model: null, status, error: null, createdAt: ++clock };
}

/*
 *   u1
 *   └ a1
 *     ├ u2 ── a2
 *     └ u3 ─┬ a3
 *           └ a4
 *   u9 (second root)
 */
const list = [
  node("u1", null, "user"),
  node("a1", "u1", "assistant"),
  node("u2", "a1", "user"),
  node("a2", "u2", "assistant"),
  node("u3", "a1", "user"),
  node("a3", "u3", "assistant"),
  node("a4", "u3", "assistant"),
  node("u9", null, "user"),
];
const nodes = new Map(list.map((n) => [n.id, n]));
const children = indexChildren(list);

test("pathTo walks from the root to the node", () => {
  assert.deepEqual(pathTo(nodes, "a4").map((n) => n.id), ["u1", "a1", "u3", "a4"]);
  assert.deepEqual(pathTo(nodes, null), []);
  assert.deepEqual(pathTo(nodes, "missing"), []);
  const cyclic = new Map([["x", node("x", "y", "user")], ["y", node("y", "x", "assistant")]]);
  assert.deepEqual(pathTo(cyclic, "x").map((n) => n.id), ["y", "x"], "a cycle cannot loop forever");
});

test("buildContext is linear, skips failures and merges same-role turns", () => {
  assert.deepEqual(buildContext(pathTo(nodes, "a2")), [
    { role: "user", content: "u1" },
    { role: "assistant", content: "a1" },
    { role: "user", content: "u2" },
    { role: "assistant", content: "a2" },
  ]);
  const path = [
    node("p", null, "user", "q1"),
    node("e", "p", "assistant", "boom", "error"),
    node("q", "e", "user", "  q2  "),
    node("blank", "q", "assistant", "   "),
  ];
  assert.deepEqual(buildContext(path), [{ role: "user", content: "q1\n\nq2" }]);
});

test("applyDelta appends new text, ignores repeats and reports gaps", () => {
  assert.equal(applyDelta("Hel", 3, "lo"), "Hello");
  assert.equal(applyDelta("Hello", 3, "lo"), "Hello");
  assert.equal(applyDelta("Hell", 3, "lo!"), "Hello!");
  assert.equal(applyDelta("He", 3, "lo"), null);
});

test("leafFrom follows remembered branches, else the newest child", () => {
  assert.equal(leafFrom(children, "u1", new Map()), "a4");
  assert.equal(leafFrom(children, "u1", new Map([["a1", "u2"]])), "a2");
  assert.equal(leafFrom(children, "u3", new Map([["u3", "a3"]])), "a3");
  assert.equal(leafFrom(children, "u9", new Map()), "u9");
});

test("subtreeIds and descendantCount cover everything below a node", () => {
  assert.deepEqual(new Set(subtreeIds(children, "a1")), new Set(["a1", "u2", "a2", "u3", "a3", "a4"]));
  assert.equal(descendantCount(children, "a1"), 5);
  assert.equal(descendantCount(children, "a4"), 0);
});

test("keyboard moves go to parent, child and siblings", () => {
  const none = new Map<string, string>();
  assert.equal(neighbor(nodes, children, none, "a3", "parent"), "u3");
  assert.equal(neighbor(nodes, children, none, "u1", "parent"), null);
  assert.equal(neighbor(nodes, children, none, "a1", "child"), "u3");
  assert.equal(neighbor(nodes, children, new Map([["a1", "u2"]]), "a1", "child"), "u2");
  assert.equal(neighbor(nodes, children, none, "a4", "child"), null);
  assert.equal(neighbor(nodes, children, none, "a3", "next"), "a4");
  assert.equal(neighbor(nodes, children, none, "a3", "prev"), null);
  assert.equal(neighbor(nodes, children, none, "u9", "prev"), "u1", "roots are siblings too");
  assert.equal(neighbor(nodes, children, none, "missing", "next"), null);
});

test("sibling switching wraps around and lands on a remembered leaf", () => {
  const remembered = rememberPath(new Map(), nodes, "a3");
  assert.deepEqual([...remembered], [["u1", "a1"], ["a1", "u3"], ["u3", "a3"]]);
  assert.equal(switchSibling(children, remembered, nodes.get("u3")!, -1), "a2");
  assert.equal(switchSibling(children, remembered, nodes.get("u2")!, 1), "a3");
  assert.equal(switchSibling(children, remembered, nodes.get("a4")!, 1), "a3", "wraps to the first");
  const lone = node("lone", "nobody", "user");
  assert.deepEqual(siblingsOf(children, lone), [lone]);
});

test("tree statistics and the newest message", () => {
  assert.deepEqual(treeStats(nodes, children), { messages: 8, forks: 2, leaves: 4, depth: 4 });
  assert.equal(newestNode(nodes), "u9");
  assert.equal(newestNode(new Map()), null);
});

test("minimap gives leaves their own columns and centres parents", () => {
  const { points, columns, rows } = minimapLayout(children);
  assert.equal(columns, 4);
  assert.equal(rows, 4);
  const at = new Map(points.map((p) => [p.node.id, p]));
  assert.deepEqual(["a2", "a3", "a4", "u9"].map((id) => at.get(id)!.x), [0, 1, 2, 3]);
  assert.equal(at.get("u3")!.x, 1.5);
  assert.equal(at.get("a1")!.x, 0.75);
  assert.deepEqual(at.get("u3")!.parent, { x: 0.75, y: 1 });
  assert.equal(at.get("u1")!.parent, null);
  assert.deepEqual(minimapLayout(new Map()), { points: [], columns: 0, rows: 0 });
  // A 20,000-message thread lays out without recursion.
  const long: ChatNode[] = [];
  for (let i = 0; i < 20_000; i++) long.push(node(`n${i}`, i === 0 ? null : `n${i - 1}`, i % 2 ? "assistant" : "user"));
  assert.equal(minimapLayout(indexChildren(long)).rows, 20_000);
});

/** A subchat tree as nested [message ids, branches] pairs, easy to compare. */
function shape(subchats: Subchat[]): unknown[] {
  return subchats.map((subchat) => [subchat.nodes.map((n) => n.id), shape(subchat.branches)]);
}

test("the sidebar cuts a conversation into subchats at every fork, like folders", () => {
  // Two root threads: each is a top-level subchat; forks become folders.
  assert.deepEqual(shape(subchatTree(children)), [
    [["u1", "a1"], [[["u2", "a2"], []], [["u3"], [[["a3"], []], [["a4"], []]]]]],
    [["u9"], []],
  ]);
  // One root thread is the conversation itself: its top level is its branches.
  const single = indexChildren(list.filter((n) => n.id !== "u9"));
  assert.deepEqual(shape(subchatTree(single)), [
    [["u2", "a2"], []],
    [["u3"], [[["a3"], []], [["a4"], []]]],
  ]);
  assert.deepEqual(subchatTree(indexChildren(list.slice(0, 4))), [], "no fork, no subchats");
  assert.deepEqual(subchatTree(new Map()), []);
  // Named after the first user message, else the first message, on one line.
  const [first] = subchatTree(children);
  assert.equal(subchatTitle(first), "u1");
  assert.equal(subchatTitle(first.branches[1].branches[0]), "a3");
  const long = node("long", null, "user", `line one\n\n${"x".repeat(100)}`);
  const title = subchatTitle({ nodes: [long], branches: [] });
  assert.equal(title.length, 60);
  assert.match(title, /^line one x+…$/);
  // A 20,000-level chain of forks is built without recursion.
  const deep: ChatNode[] = [node("d0", null, "user")];
  for (let i = 1; i < 20_000; i++) {
    deep.push(node(`d${i}`, `d${i - 1}`, "user"), node(`s${i}`, `d${i - 1}`, "assistant"));
  }
  let level = subchatTree(indexChildren(deep));
  let depth = 0;
  while (level.length > 0) {
    depth++;
    level = level[0].branches;
  }
  assert.equal(depth, 19_999);
});

test("the browser reducer applies snapshots, nodes, deltas and deletions", () => {
  const conversation = { id: "c", title: "t", systemPrompt: "", model: "echo:echo", createdAt: 1, updatedAt: 1 };
  const reply = node("r", null, "assistant", "", "streaming");
  let state = reduce(EMPTY_STATE, { type: "snapshot", conversation, nodes: [reply] });
  state = reduce(state, { type: "delta", id: "r", offset: 0, text: "Hi" });
  state = reduce(state, { type: "delta", id: "r", offset: 0, text: "Hi" });
  assert.equal(state.nodes.get("r")!.content, "Hi");
  assert.equal(reduce(state, { type: "delta", id: "r", offset: 9, text: "x" }), state, "a gap waits for the final node");
  assert.equal(reduce(state, { type: "delta", id: "gone", offset: 0, text: "x" }), state);
  state = reduce(state, { type: "node", node: { ...reply, content: "Hi there", status: "done" } });
  assert.equal(state.nodes.get("r")!.status, "done");
  state = reduce(state, { type: "conversation", conversation: { ...conversation, title: "renamed" } });
  assert.equal(state.conversation!.title, "renamed");
  state = reduce(state, { type: "deleted", ids: ["r"] });
  assert.equal(state.nodes.size, 0);
  assert.equal(reduce(state, { type: "reset" }), EMPTY_STATE);
});
