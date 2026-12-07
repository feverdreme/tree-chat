/**
 * End-to-end tests of the HTTP API: a real server on a random port, a real
 * SQLite store and the offline echo model, driven with fetch.
 */
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { PostMessageResult, ServerEvent } from "../shared/api.ts";
import type { ChatNode, Conversation } from "../shared/tree.ts";
import { createApp, type App } from "../server/app.ts";
import { availableModels, transcriptPrompt } from "../server/providers.ts";
import { Store } from "../server/store.ts";

process.env.ECHO_DELAY_MS = "1";

let app: App;
let store: Store;
let base: string;

before(async () => {
  store = new Store(":memory:");
  app = createApp({ store, models: [{ id: "echo:echo", label: "Echo" }] });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

after(async () => {
  await app.close();
  store.close();
});

async function call<T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const response = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as T };
}

async function newConversation(fields: object = {}): Promise<Conversation> {
  return (await call<Conversation>("POST", "/api/conversations", fields)).body;
}

async function post(conversationId: string, body: object): Promise<PostMessageResult> {
  const result = await call<PostMessageResult>("POST", `/api/conversations/${conversationId}/messages`, body);
  assert.equal(result.status, 201, JSON.stringify(result.body));
  return result.body;
}

function nodeOf(id: string): ChatNode {
  return store.getNode(id) as ChatNode;
}

test("replies see only the root-to-node path, never sibling branches", async () => {
  const conversation = await newConversation();
  assert.equal(conversation.model, "echo:echo");
  const first = await post(conversation.id, { parentId: null, content: "alpha", replies: 1 });
  await app.chat.idle();
  const reply = first.replies[0].id;

  // Two different follow-ups to the same reply: a fork.
  const left = await post(conversation.id, { parentId: reply, content: "left branch", replies: 1 });
  const right = await post(conversation.id, { parentId: reply, content: "right branch", replies: 1 });
  await app.chat.idle();

  const leftText = nodeOf(left.replies[0].id).content;
  const rightText = nodeOf(right.replies[0].id).content;
  assert.match(leftText, /^I see 3 messages on this path: U\(alpha\) → A\(I see 1 messages/);
  assert.match(leftText, /You said: left branch$/);
  assert.doesNotMatch(leftText, /right branch/);
  assert.match(rightText, /You said: right branch$/);
  assert.doesNotMatch(rightText, /left branch/);
  assert.equal(nodeOf(left.replies[0].id).status, "done");

  // The conversation is titled after its first message.
  assert.equal(store.getConversation(conversation.id)?.title, "alpha");
});

test("several replies at once become siblings, and more can be added later", async () => {
  const conversation = await newConversation({ title: "Siblings" });
  const posted = await post(conversation.id, { parentId: null, content: "pick a color", replies: 3 });
  assert.equal(posted.replies.length, 3);
  const more = await call<{ replies: ChatNode[] }>("POST", `/api/nodes/${posted.node.id}/replies`, { count: 2 });
  assert.equal(more.status, 201);
  await app.chat.idle();
  const kids = store.listNodes(conversation.id).filter((node) => node.parentId === posted.node.id);
  assert.equal(kids.length, 5);
  assert.ok(kids.every((kid) => kid.role === "assistant" && kid.status === "done"));
  assert.equal(store.getConversation(conversation.id)?.title, "Siblings");

  // Posting with zero replies stores the message alone; a user message may reply to a user message.
  const alone = await post(conversation.id, { parentId: posted.node.id, content: "an aside", replies: 0 });
  assert.deepEqual(alone.replies, []);
  assert.equal(alone.node.parentId, posted.node.id);
});

test("the event stream starts with a snapshot and then carries every change", async () => {
  const conversation = await newConversation();
  const controller = new AbortController();
  const response = await fetch(`${base}/api/conversations/${conversation.id}/events`, { signal: controller.signal });
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  const events: ServerEvent[] = [];
  const reading = (async () => {
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const bytes of response.body as ReadableStream<Uint8Array>) {
      buffer += decoder.decode(bytes, { stream: true });
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() ?? "";
      for (const block of blocks) if (block.startsWith("data: ")) events.push(JSON.parse(block.slice(6)));
      const done = events.some((e) => e.type === "node" && e.node.role === "assistant" && e.node.status === "done");
      if (done) return;
    }
  })();
  await new Promise((resolve) => setTimeout(resolve, 50));
  const posted = await post(conversation.id, { parentId: null, content: "stream me", replies: 1 });
  await reading;
  controller.abort();

  assert.equal(events[0].type, "snapshot");
  const types = new Set(events.map((e) => e.type));
  for (const type of ["node", "conversation", "delta"]) assert.ok(types.has(type as ServerEvent["type"]), type);
  // Deltas rebuild exactly the stored reply.
  const replyId = posted.replies[0].id;
  let text = "";
  for (const event of events) {
    if (event.type === "delta" && event.id === replyId) {
      assert.equal(event.offset, text.length);
      text += event.text;
    }
  }
  assert.equal(text, nodeOf(replyId).content);
});

test("stopping a streaming reply keeps its partial text", async () => {
  process.env.ECHO_DELAY_MS = "40";
  try {
    const conversation = await newConversation();
    const posted = await post(conversation.id, { parentId: null, content: "a long answer please", replies: 1 });
    await new Promise((resolve) => setTimeout(resolve, 120));
    const stopped = await call<{ stopped: boolean }>("POST", `/api/nodes/${posted.replies[0].id}/stop`);
    assert.deepEqual(stopped.body, { stopped: true });
    await app.chat.idle();
    const node = nodeOf(posted.replies[0].id);
    assert.equal(node.status, "stopped");
    assert.ok(node.content.length > 0);
    const again = await call<{ stopped: boolean }>("POST", `/api/nodes/${node.id}/stop`);
    assert.deepEqual(again.body, { stopped: false });
  } finally {
    process.env.ECHO_DELAY_MS = "1";
  }
});

test("a failing model marks the reply as an error, which later context skips", async () => {
  const conversation = await newConversation();
  const posted = await post(conversation.id, { parentId: null, content: "please fail now", replies: 1 });
  await app.chat.idle();
  const failed = nodeOf(posted.replies[0].id);
  assert.equal(failed.status, "error");
  assert.equal(failed.error, "Echo model was asked to fail");

  const next = await post(conversation.id, { parentId: failed.id, content: "try again", replies: 1 });
  await app.chat.idle();
  // The failed reply is left out and the two user turns are merged into one.
  assert.match(nodeOf(next.replies[0].id).content, /^I see 1 messages on this path: U\(please fail now\n\ntry aga\)/);
});

test("deleting a message removes its whole subtree and stops its replies", async () => {
  process.env.ECHO_DELAY_MS = "40";
  try {
    const conversation = await newConversation();
    const root = await post(conversation.id, { parentId: null, content: "root", replies: 0 });
    const child = await post(conversation.id, { parentId: root.node.id, content: "child", replies: 2 });
    const deleted = await call<{ deleted: string[] }>("DELETE", `/api/nodes/${child.node.id}`);
    assert.equal(deleted.body.deleted.length, 3);
    await app.chat.idle();
    assert.deepEqual(
      store.listNodes(conversation.id).map((node) => node.id),
      [root.node.id],
    );
  } finally {
    process.env.ECHO_DELAY_MS = "1";
  }
});

test("conversations can be listed, renamed, re-modelled and deleted", async () => {
  const conversation = await newConversation({ title: "  Old  ", systemPrompt: "Be brief." });
  assert.equal(conversation.title, "Old");
  const renamed = await call<Conversation>("PATCH", `/api/conversations/${conversation.id}`, {
    title: "New name",
    systemPrompt: "",
    model: "echo:echo",
  });
  assert.equal(renamed.body.title, "New name");
  assert.equal(renamed.body.systemPrompt, "");
  const blank = await call<Conversation>("PATCH", `/api/conversations/${conversation.id}`, { title: "   " });
  assert.equal(blank.body.title, "New name");

  const hello = await post(conversation.id, { parentId: null, content: "hello", replies: 1 });
  await app.chat.idle();
  const nodes = await call<ChatNode[]>("GET", `/api/conversations/${conversation.id}/nodes`);
  assert.equal(nodes.status, 200);
  assert.deepEqual(
    nodes.body.map((n) => [n.id, n.parentId]),
    [
      [hello.node.id, null],
      [hello.replies[0].id, hello.node.id],
    ],
    "every message, oldest first, for the sidebar tree",
  );
  const list = await call<Conversation[]>("GET", "/api/conversations");
  assert.equal(list.body[0].id, conversation.id, "most recently active first");

  const removed = await call("DELETE", `/api/conversations/${conversation.id}`);
  assert.equal(removed.status, 200);
  await app.chat.idle();
  assert.equal(store.getConversation(conversation.id), undefined);
  assert.deepEqual(store.listNodes(conversation.id), []);
  assert.equal((await call("DELETE", `/api/conversations/${conversation.id}`)).status, 404);
});

test("bad requests get clear errors", async () => {
  const conversation = await newConversation();
  const other = await newConversation();
  const reply = (await post(conversation.id, { parentId: null, content: "hi", replies: 1 })).replies[0];
  await app.chat.idle();
  const cases: [string, string, unknown, number, RegExp][] = [
    ["POST", `/api/conversations/${conversation.id}/messages`, { parentId: null, content: "  " }, 400, /empty/],
    ["POST", `/api/conversations/${conversation.id}/messages`, { parentId: null }, 400, /string/],
    ["POST", `/api/conversations/${conversation.id}/messages`, { parentId: null, content: "x", replies: 9 }, 400, /between/],
    ["POST", `/api/conversations/${other.id}/messages`, { parentId: reply.id, content: "x" }, 400, /another/],
    ["POST", `/api/conversations/${conversation.id}/messages`, { parentId: "nope", content: "x" }, 404, /Message not found/],
    ["POST", "/api/conversations/nope/messages", { parentId: null, content: "x" }, 404, /Conversation not found/],
    ["POST", `/api/nodes/${reply.id}/replies`, {}, 400, /Only user messages/],
    ["POST", `/api/conversations/${conversation.id}/messages`, "[1,2]", 400, /JSON object/],
    ["POST", `/api/conversations/${conversation.id}/messages`, "{not json", 400, /JSON object/],
    ["POST", "/api/nodes/nope/stop", undefined, 404, /Message not found/],
    ["GET", "/api/conversations/nope/events", undefined, 404, /Conversation not found/],
    ["GET", "/api/conversations/nope/nodes", undefined, 404, /Conversation not found/],
    ["GET", "/api/nowhere", undefined, 404, /No route/],
    ["GET", "/index.html", undefined, 404, /pnpm dev/],
  ];
  for (const [method, path, body, status, message] of cases) {
    const result = await call<{ error: string }>(method, path, body);
    assert.equal(result.status, status, `${method} ${path}`);
    assert.match(result.body.error, message, `${method} ${path}`);
  }
  const huge = await call<{ error: string }>("POST", `/api/conversations/${conversation.id}/messages`, {
    parentId: null,
    content: "x".repeat(2_100_000),
  });
  assert.equal(huge.status, 413);

  const empty = await fetch(`${base}/api/conversations`, { method: "POST" });
  assert.equal(empty.status, 201, "an empty body counts as {}");
  const models = await call<{ models: unknown[] }>("GET", "/api/models");
  assert.deepEqual(models.body, { models: [{ id: "echo:echo", label: "Echo" }] });
});

test("the built web app is served with a fallback to index.html", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tree-chat-dist-"));
  writeFileSync(join(dir, "index.html"), "<p>app</p>");
  writeFileSync(join(dir, "app.js"), "console.log(1)");
  const staticStore = new Store(":memory:");
  const staticApp = createApp({ store: staticStore, models: [{ id: "echo:echo", label: "Echo" }], staticDir: dir });
  await new Promise<void>((resolve) => staticApp.server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(staticApp.server.address() as AddressInfo).port}`;
  try {
    const script = await fetch(`${url}/app.js`);
    assert.equal(script.headers.get("content-type"), "text/javascript; charset=utf-8");
    assert.equal(await script.text(), "console.log(1)");
    const deep = await fetch(`${url}/some/client/route`);
    assert.equal(await deep.text(), "<p>app</p>");
    const escape = await fetch(`${url}/..%2F..%2Fetc%2Fpasswd`);
    assert.equal(await escape.text(), "<p>app</p>", "paths cannot leave the app folder");
  } finally {
    await staticApp.close();
    staticStore.close();
  }
});

test("a restarted server marks interrupted replies as stopped", () => {
  const file = join(mkdtempSync(join(tmpdir(), "tree-chat-db-")), "chat.db");
  const first = new Store(file);
  const conversation = first.createConversation({ title: "t", systemPrompt: "", model: "echo:echo" });
  const user = first.addNode({ conversationId: conversation.id, parentId: null, role: "user", content: "q", model: null, status: "done" });
  const reply = first.addNode({
    conversationId: conversation.id,
    parentId: user.id,
    role: "assistant",
    content: "partial",
    model: "echo:echo",
    status: "streaming",
  });
  first.close();
  const second = new Store(file);
  assert.equal(second.getNode(reply.id)?.status, "stopped");
  assert.equal(second.getNode(reply.id)?.content, "partial");
  second.close();
});

test("the echo model is always offered, last", () => {
  const models = availableModels();
  assert.equal(models.at(-1)?.id, "echo:echo");
});

test("the CLI transcript keeps every turn of the path in order", () => {
  assert.equal(transcriptPrompt([{ role: "user", content: "just one" }]), "just one");
  const prompt = transcriptPrompt([
    { role: "user", content: "first" },
    { role: "assistant", content: "second" },
    { role: "user", content: "third" },
  ]);
  assert.match(prompt, /<user>\nfirst\n<\/user>\n\n<assistant>\nsecond\n<\/assistant>\n\n<user>\nthird\n<\/user>/);
});
