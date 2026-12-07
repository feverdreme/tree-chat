# Tree Chat design

## Goal

A chat app where a conversation is a tree instead of a list. Any message can
get any number of replies, from you or from the model, the way a forum thread
or an iMessage inline reply works. The screen shows the tree. The model,
though, still gets a plain linear history: the one path from the first message
down to the message it is answering. Sibling branches never leak into each
other.

```
            u1  "What is a tree?"
            ├── a1  (answer A)                      ← two replies to one question
            │   └── u2 "Go deeper"
            │       └── a2
            └── a1' (answer B)
                ├── u3 "Other side"
                │   └── a3                           ← selected
                └── u4 "Shorter please"
                    └── a4

  Context sent for the next reply under a3:   u1 → a1' → u3 → a3 → (your message)
  Not sent: a1, u2, a2, u4, a4
```

## Terms

- **Node**: one message. It has a `role` (`user` or `assistant`) and a
  `parentId` (null for the first message of a thread).
- **Root**: a node with no parent. A conversation may hold several roots, so
  you can start a fresh thread in the same conversation.
- **Path**: the chain of nodes from a root down to one node.
- **Branch**: the path through the selected node, continued down to a leaf.
- **Fork**: a node with more than one child.
- **Siblings**: nodes that share a parent.

## Data model

Every message is a row with a pointer to its parent. Nothing is copied when
you branch; a branch is just a second child of the same parent.

```ts
interface ChatNode {
  id: string;
  conversationId: string;
  parentId: string | null;
  role: "user" | "assistant";
  content: string;
  model: string | null;        // which model wrote an assistant reply
  status: "done" | "streaming" | "stopped" | "error";
  error: string | null;
  createdAt: number;           // strictly increasing, gives a stable order
}
```

SQLite (`node:sqlite`, built into Node 24) stores two tables,
`conversations` and `nodes`. `nodes.parent_id` references `nodes.id` with
`ON DELETE CASCADE`, so deleting a message removes everything below it in one
statement. When the server starts, any node still marked `streaming` (left
over from a crash) is marked `stopped`, keeping its partial text.

## Building the model's context

`shared/tree.ts` holds the two functions that define the whole idea:

- `pathTo(nodes, id)` walks parent pointers up from `id` and reverses the
  result. It stops if it ever sees a node twice, so a corrupt cycle cannot
  hang the server.
- `buildContext(path)` turns that path into the message list a chat API
  accepts. It drops failed and empty replies and joins two turns of the same
  role with a blank line, because the APIs require user and assistant turns to
  alternate. (That situation is normal here: you may reply to your own
  message, or reply under a reply that failed.)

The same code runs in the browser, so the context panel shows exactly what
the server will send.

## Server

Plain Node `http`, no framework. Files under `server/`:

| File | Job |
| --- | --- |
| `store.ts` | SQLite reads and writes. |
| `chat.ts` | Posting messages, starting replies, stopping, deleting, auto-titling. |
| `providers.ts` | Model back ends; each turns `{system, messages}` into a stream of text chunks. |
| `hub.ts` | Server-sent event fan-out per conversation, with a heartbeat. |
| `app.ts` | Routing, JSON body parsing, static files from `dist/`. |
| `main.ts` | Starts everything on port 8790, or the port given by `--port`/`-p` or `PORT`; exits with a plain message when the port is busy. |

### API

| Method and path | Does |
| --- | --- |
| `GET /api/models` | Models this server can use. |
| `GET /api/conversations` | All conversations, most recently active first. |
| `POST /api/conversations` | Create one (`title`, `systemPrompt`, `model`, all optional). |
| `PATCH /api/conversations/:id` | Rename, change system prompt or model. |
| `DELETE /api/conversations/:id` | Delete it and every message in it. |
| `GET /api/conversations/:id/events` | Event stream: a snapshot, then every change. |
| `GET /api/conversations/:id/nodes` | Every message, oldest first; the sidebar uses it to draw the tree of a conversation that is not open. |
| `POST /api/conversations/:id/messages` | Add a user message under `parentId` (null = new root) and start `replies` (0 to 4) model replies. |
| `POST /api/nodes/:id/replies` | Start `count` more replies to a user message, as siblings. |
| `POST /api/nodes/:id/stop` | Stop a streaming reply, keeping its text. |
| `DELETE /api/nodes/:id` | Delete a message and its subtree, stopping replies in it. |

### Streaming

Writes return at once; the browser learns about progress from the event
stream, not from the response. Event types:

- `snapshot`: the conversation and all its nodes (sent on connect).
- `node`: a node was created or finished.
- `delta`: `{id, offset, text}`, a chunk of a streaming reply starting at
  character `offset`.
- `conversation`: title, prompt or model changed.
- `deleted`: ids that are gone.

Because each delta carries its offset, the browser can drop duplicates and
notice gaps (`applyDelta` returns null); after a gap it simply waits for the
final `node` event, which carries the full text. Reconnecting gets a fresh
snapshot, so a closed laptop lid costs nothing.

Several sibling replies stream at the same time, each with its own
`AbortController`, so Stop and Delete cancel exactly the replies they touch.

### Model back ends

Model ids are `provider:model`:

- `anthropic:*`: Messages API over SSE, when `ANTHROPIC_API_KEY` is set.
- `openai:*`: Chat Completions over SSE, when `OPENAI_API_KEY` is set;
  `OPENAI_BASE_URL` points it at any compatible server (Ollama, vLLM,
  OpenRouter).
- `claude-cli:*`: the local `claude` command, when it is installed. It only
  takes user turns, so the path is flattened into one transcript prompt (see
  `docs/research.md`).
- `echo:echo`: an offline model that repeats back what it was given. Tests
  use it, and it makes the path rule visible by hand.

## Interface

Three columns: conversations on the left, the conversation in the middle,
a map and the context on the right (hidden on narrow windows).

**Selection is the reply target.** Clicking a bubble selects it; the composer
then says "Replying to reply: ..." and anything you send goes under it. "New
thread instead" clears the selection and starts another root.

**Two views of the same tree**, switched with the Tree / Branch buttons or
`t`:

- *Tree*: forum style. A run of messages that each have one reply is drawn
  as a straight chat. At a fork, each branch is indented under a guide line
  with a "Branch i of n" header that collapses it. Indenting only at forks
  keeps a long conversation from drifting off the right edge. The path to the
  selected message is outlined in amber.
- *Branch*: classic chat of only the branch through the selection. Each
  message whose parent forks gets a `‹ 2 / 3 ›` switcher. Messages below the
  selection are dimmed, since they are not part of the next reply's context.

**Branch memory.** Moving between siblings remembers which child you last
chose at each fork, so flipping back lands where you were, not at the newest
leaf.

**Actions on a message**: Reply, Another reply (on your message) or
Alternative (on a reply), Edit as branch (writes a new sibling of your
message, the original stays), Stop, Copy, Delete (with a count of what goes
with it).

**Replies per send**: 0 to 4. Zero posts a note without asking the model;
several give side-by-side alternatives.

**Sidebar tree.** A conversation is an append-only tree, so the sidebar
shows it the way a file browser shows folders. Each conversation has a caret
that expands it into *subchats*: runs of messages with no fork inside. A
subchat that ends in a fork is a folder whose entries are its branches; one
that never forks is a file. A conversation with a single root thread is that
thread, so its top level lists the thread's branches (nothing until it first
forks). Entries are named after their first user message and show their
message count. Clicking one selects its last message, opening the
conversation first if needed, so the composer continues that subchat.
Folders on the selected path open by themselves and the current subchat is
highlighted. The open conversation's tree comes from its live stream; a
closed one is fetched from `GET /api/conversations/:id/nodes` when expanded.
The tree is built without recursion (`subchatTree` in `web/navigation.ts`).
The map on the right stays as the overview, like a minimap.

**Map**: an SVG drawing with one dot per message, leaves in their own
columns and parents centred above their children. It is laid out without
recursion, so very deep trees do not overflow the stack.

**Context panel**: the system prompt and each message the next reply will
see, with a rough token count (characters / 4).

**Keyboard**: `↑` parent, `↓` child (the remembered one), `←` `→`
siblings, `Enter` or `r` to write, `t` to switch views.

## Choices and trade-offs

- **Server-owned generation.** Replies run on the server, not in the tab, so
  they finish and get saved even if the tab closes, and two tabs on the same
  conversation stay in sync.
- **No framework on the server.** Ten routes do not need one, and it keeps the
  dependency list short.
- **Running TypeScript directly.** Node 24 strips types, so the server has no
  build step; only the web app goes through Vite.
- **Limit of 4 replies per request**, to keep one click from starting a large
  number of paid model calls.
- **Not done (yet)**: moving a subtree to another parent, merging branches,
  search, attachments, per-branch model settings, accounts. The server binds
  to `127.0.0.1` only and has no login; it is meant for one person on one
  machine.

## Tests

- `test/tree.test.ts`: the pure tree functions and the browser state reducer.
- `test/server.test.ts`: a real server on a random port with SQLite and the
  echo model, driven over HTTP, including that a reply on one branch never
  sees text from a sibling branch.
- `test/main.test.ts`: starts `server/main.ts` as a real process with the
  `--port`/`-p` flag, the `PORT` variable, and bad values.
- `test/e2e/browser.test.ts`: the built app in Google Chrome through
  Playwright: forked replies, follow-ups on each branch, the context panel,
  the Branch view switcher, arrow keys, reload, subtree delete.
