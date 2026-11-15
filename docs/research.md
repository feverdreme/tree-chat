# Background research

Notes gathered on 2026-12-01 while building Tree Chat. Each section lists what
was checked and where, so the facts can be re-verified later.

## 1. Why linear chat is a poor fit

Mainstream chat apps keep a conversation as one list of messages. Editing an
earlier message or regenerating a reply does create alternatives, but the UI
squeezes them back into one line: you see one version at a time behind a
`< 2 / 3 >` arrow, and there is no view of how the versions relate. "Branch
conversation" features copy the whole history into a new, unrelated chat, so
the link to the original is lost.

The structure underneath is already a tree: every message has exactly one
parent, and several messages can share a parent. Tree Chat makes that tree the
thing you look at and work with.

## 2. Prior art

| Project | What it does | What Tree Chat takes from it |
| --- | --- | --- |
| [Loom](https://github.com/socketteer/loom) (socketteer, Python/tkinter) | "Multiversal tree writing interface". Two views of one tree: *read mode* (the current root-to-node path as linear text) and *tree view* (a graph). Generates N children at once. Arrow keys map to tree moves: parent, child, previous/next sibling. "Save edits as new sibling" keeps the original. | Two synchronized views (Tree and Branch); N replies at once; arrow-key tree navigation; editing a message creates a sibling instead of overwriting. |
| ChatGPT / Claude.ai regenerate and edit | Alternatives hidden behind a `< 2 / 3 >` switcher on one bubble. | The switcher itself, kept in the Branch view. |
| graph-llm-chat, ChatTree, graph-chat, BranchGPT, GitChat, tldraw branching-chat-template (GitHub search results, descriptions not individually verified) | Graph or canvas views of a chat; branch from any node; several show "the exact context sent to the model". | A context panel that shows precisely which messages the next reply will see; a minimap of the whole tree. |

A common data model across these projects: a flat map of messages, each with a
`parentId`; the prompt for a node is built by walking from that node up to the
root and reversing.

## 3. Model APIs

### Anthropic Messages API (raw HTTP streaming)

Sources: platform.claude.com docs pages *Streaming*, *Messages API*,
*Versioning*, *Models overview*.

- `POST https://api.anthropic.com/v1/messages` with headers `x-api-key`,
  `anthropic-version`, `content-type: application/json`.
- `anthropic-version: 2023-06-01` still works. The newest version,
  `2026-10-21`, rejects `temperature`, `top_p` and `top_k` with HTTP 400.
  Tree Chat sends none of these, so either version is fine; it uses
  `2023-06-01`.
- The system prompt is the top-level `system` field. Turns must alternate and
  end with a user turn; prefilling an assistant turn is not supported on
  Claude 4.6 and later.
- With `"stream": true` the response is server-sent events (SSE: a long HTTP
  response made of `event:` / `data:` lines). Text arrives in
  `content_block_delta` events whose `delta.type` is `text_delta`, at
  `delta.text`. `ping` and unknown event types must be ignored; `error` can
  arrive mid-stream; the stream ends at `message_stop` (no `[DONE]` line).
- Current model ids: `claude-opus-5-5` (recommended default),
  `claude-sonnet-5-5`, `claude-haiku-5-5`, `claude-fable-5-2` (top tier).

### OpenAI Chat Completions (raw HTTP streaming)

Sources: developers.openai.com API reference for *Chat* and
*chat/completions create*, and the *Streaming responses* guide.

- Chat Completions is still a current, documented API. The docs suggest the
  newer Responses API for new projects, but Chat Completions is what most
  OpenAI-compatible servers (Ollama, vLLM, LM Studio, OpenRouter) implement,
  so Tree Chat uses it and lets `OPENAI_BASE_URL` point elsewhere.
- `POST /v1/chat/completions`, `Authorization: Bearer ...`, body
  `{model, messages, stream: true}`. Use `max_completion_tokens`, not the
  deprecated `max_tokens`; do not send `n` (newer models reject it).
- Each SSE line is `data: {chat.completion.chunk}`; text is at
  `choices[0].delta.content`; the stream ends with `data: [DONE]`.
- Model ids in the current enum include `gpt-6.2-astra`, `gpt-6.1-sol`,
  `gpt-5.4-mini`.

### Claude Code CLI (`claude -p`)

Sources: code.claude.com docs *Headless mode* and *Agent SDK: streaming vs
single mode*, plus local experiments.

- `claude -p --output-format stream-json --verbose --include-partial-messages`
  streams JSON lines; text is at `.event.delta.text` on lines where
  `.type == "stream_event"` and `.event.delta.type == "text_delta"`.
- `--system-prompt` replaces the default prompt, `--tools ""` disables tools.
- The CLI only accepts **user** turns as input. `--input-format stream-json`
  takes one `{"type":"user",...}` object per line; there is no documented way
  to inject earlier assistant turns. A local test confirmed it: feeding a
  user/assistant/user sequence made the CLI answer each user line separately.
- Consequence: for the CLI back end, Tree Chat flattens the root-to-node path
  into one prompt that holds the transcript in `<user>` / `<assistant>` tags
  and asks for the next assistant turn. A live test with two sibling branches
  ("my secret word is APPLE" vs "BANANA") answered APPLE and BANANA on the
  matching branches, so the flattening keeps branches separate.
