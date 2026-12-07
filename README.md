# Tree Chat

A chat app for AI models where a conversation is a **tree**, not a list.

In most chat apps, regenerating or editing a message hides the old version
behind a `< 2 / 3 >` arrow, and "branching" copies the whole chat into a new,
unrelated one. Tree Chat works more like a forum thread or an iMessage inline
reply: any message can get any number of replies, from you or from the model,
and you see all of them laid out as a tree.

The model still gets a normal, linear history. When it answers a message, it
sees only the path from the first message down to that one. Other branches
never leak in.

```
u1 "What is a tree?"
├── a1  answer A
│   └── u2 "Go deeper" ── a2
└── a1' answer B
    └── u3 "Other side" ── a3   ← replying here sends: u1, a1', u3, a3
```

## Quick start

You need Node 24 or newer and pnpm.

```sh
cd ~/Documents/tree-chat
pnpm install
pnpm build      # builds the web app into dist/
pnpm start      # serves app + API on http://localhost:8790
```

To use another port, pass `--port` (or `-p`):

```sh
pnpm start --port 3000
```

`--port 0` picks any free port, and the startup line prints the one it got.
The flag wins over the `PORT` environment variable. It applies to
`pnpm start` only; `pnpm dev` keeps the server on 8790 because the Vite proxy
points there. If the port is busy, the server stops with a message saying so.

For development with hot reload, run `pnpm dev` and open
http://localhost:5173 (Vite serves the page and forwards `/api` to the server
on port 8790).

## Choosing a model

The server offers whichever back ends it can find when it starts:

| Back end | How to enable | Model ids |
| --- | --- | --- |
| Anthropic API | `export ANTHROPIC_API_KEY=...` | `anthropic:claude-opus-5-5`, `anthropic:claude-sonnet-5-5`, `anthropic:claude-haiku-5-5` |
| OpenAI API, or any OpenAI-compatible server | `export OPENAI_API_KEY=...`, optionally `OPENAI_BASE_URL=http://localhost:11434/v1` for Ollama and similar | `openai:gpt-6.2-astra`, `openai:gpt-6.1-sol`, `openai:gpt-5.4-mini` |
| Claude Code CLI | have `claude` installed and logged in (or set `CLAUDE_BIN`) | `claude-cli:sonnet`, `claude-cli:opus`, `claude-cli:haiku` |
| Echo | always on | `echo:echo`: an offline model that repeats back the context it got. Handy for seeing the path rule at work. |

Pick the model per conversation in the box under the message field. Each
reply remembers which model wrote it.

Other settings: `PORT` (default 8790; `--port` overrides it) and `TREE_CHAT_DB` (default
`data/tree-chat.db`).

## Using it

- **Click any message to reply to it.** The line above the text box always
  says where your message will go. "New thread instead" starts a fresh root.
- **Replies: 0 to 4.** Ask for several answers at once and they appear side by
  side as branches. Zero posts your message without asking the model.
- **Tree / Branch** (or press `t`). *Tree* shows everything, forum style:
  straight runs stay flat, and each fork indents its branches under a
  collapsible "Branch i of n" header. *Branch* shows one path as a normal
  chat, with `‹ 2 / 3 ›` arrows to flip between alternatives.
- **Message actions** (hover a message): Reply, Another reply / Alternative,
  Edit as branch (your edited text becomes a new sibling; the original stays),
  Stop, Copy, Delete (removes everything below it too).
- **Sidebar tree**: each conversation expands like a folder (the `▸` caret)
  into its *subchats*. A subchat is a stretch of messages with no fork
  inside; where it forks it becomes a folder holding one entry per branch,
  and a branch that never forks is a file. Entries are named after their
  first message from you and show how many messages they hold. Clicking one
  opens that conversation with the subchat's last message selected, so your
  next message continues it. Folders on the selected path open by themselves.
- **Right panel**: a small map of the whole tree (click a dot to jump there),
  and the exact list of messages the next reply will see, with a rough token
  count. The system prompt is edited there as well.
- **Keys**: `↑` parent, `↓` child, `←` `→` siblings, `Enter` or `r` to write,
  `t` to switch views.

Replies are generated on the server, so they keep going and get saved if you
close the tab, and several tabs on the same conversation stay in sync.

## Project layout

```
shared/   tree model and API types used by both server and browser
server/   Node HTTP server, SQLite store, model back ends, event stream
web/      React + TypeScript interface
test/     node:test suites; test/e2e drives Chrome with Playwright
docs/     design.md (how it works) and research.md (background research)
```

## Checks

```sh
pnpm typecheck   # tsc, no output means clean
pnpm test        # tree logic and HTTP API tests, offline
pnpm test:e2e    # builds, then drives the app in Google Chrome
```

`test:e2e` uses your installed Google Chrome. To use Playwright's own
Chromium instead, run `pnpm exec playwright install chromium` and set
`PLAYWRIGHT_CHANNEL=chromium`.

## Limits

It is a single-user app: the server listens on `127.0.0.1` only and has no
login. Not built yet: moving a subtree to a new parent, merging branches,
search, and file attachments. See `docs/design.md` for the reasoning behind
the main choices.
