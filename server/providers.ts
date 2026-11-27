/**
 * Model back ends. Each one turns a linear context (system prompt plus the
 * messages on one root-to-node path) into a stream of text chunks.
 *
 * Model ids have the form "provider:model":
 *   anthropic:<model>  Anthropic Messages API, needs ANTHROPIC_API_KEY
 *   openai:<model>     OpenAI Chat Completions, needs OPENAI_API_KEY
 *                      (OPENAI_BASE_URL points it at a compatible server)
 *   claude-cli:<alias> the locally installed Claude Code CLI (`claude -p`)
 *   echo:echo          offline test model that describes the context it got
 */
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import type { ContextMessage, ModelOption } from "../shared/tree.ts";

export interface CompletionRequest {
  model: string;
  system: string;
  messages: ContextMessage[];
  signal: AbortSignal;
}

const DEFAULT_SYSTEM = "You are a helpful assistant.";

const ANTHROPIC_MODELS: ModelOption[] = [
  { id: "anthropic:claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
  { id: "anthropic:claude-opus-5-5", label: "Claude Opus 5.5" },
  { id: "anthropic:claude-haiku-5-5", label: "Claude Haiku 5.5" },
];

const OPENAI_MODELS: ModelOption[] = [
  { id: "openai:gpt-6.2-astra", label: "GPT-6.2 Astra" },
  { id: "openai:gpt-6.1-sol", label: "GPT-6.1 Sol" },
  { id: "openai:gpt-5.4-mini", label: "GPT-5.4 mini" },
];

const CLAUDE_CLI_MODELS: ModelOption[] = [
  { id: "claude-cli:sonnet", label: "Claude Sonnet (Claude Code CLI)" },
  { id: "claude-cli:opus", label: "Claude Opus (Claude Code CLI)" },
  { id: "claude-cli:haiku", label: "Claude Haiku (Claude Code CLI)" },
];

const ECHO_MODEL: ModelOption = { id: "echo:echo", label: "Echo (offline test model)" };

function claudeBinary(): string {
  return process.env.CLAUDE_BIN || "claude";
}

function hasClaudeCli(): boolean {
  return spawnSync(claudeBinary(), ["--version"], { stdio: "ignore", timeout: 10_000 }).status === 0;
}

/** The models that can be used on this machine, best first; the echo model is always last. */
export function availableModels(): ModelOption[] {
  const models: ModelOption[] = [];
  if (process.env.ANTHROPIC_API_KEY) models.push(...ANTHROPIC_MODELS);
  if (process.env.OPENAI_API_KEY) models.push(...OPENAI_MODELS);
  if (hasClaudeCli()) models.push(...CLAUDE_CLI_MODELS);
  models.push(ECHO_MODEL);
  return models;
}

/** Stream the reply to `request` as text chunks. Throws on provider errors. */
export function complete(request: CompletionRequest): AsyncGenerator<string> {
  const split = request.model.indexOf(":");
  const provider = request.model.slice(0, split);
  const model = request.model.slice(split + 1);
  const system = request.system.trim() || DEFAULT_SYSTEM;
  if (provider === "anthropic") return anthropicStream(model, system, request);
  if (provider === "openai") return openaiStream(model, system, request);
  if (provider === "claude-cli") return claudeCliStream(model, system, request);
  if (provider === "echo") return echoStream(request);
  throw new Error(`Unknown model "${request.model}"`);
}

/** Yield the `data:` payload of each server-sent event in a fetch response. */
async function* sseData(response: Response): AsyncGenerator<string> {
  if (!response.ok || !response.body) {
    throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 500)}`);
  }
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const bytes of response.body) {
    buffer += decoder.decode(bytes, { stream: true });
    let end = buffer.search(/\r?\n\r?\n/);
    while (end !== -1) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end).replace(/^\r?\n\r?\n/, "");
      const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (data) yield data;
      end = buffer.search(/\r?\n\r?\n/);
    }
  }
}

async function* anthropicStream(model: string, system: string, request: CompletionRequest): AsyncGenerator<string> {
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    signal: request.signal,
    headers: {
      "x-api-key": process.env.ANTHROPIC_API_KEY ?? "",
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({ model, max_tokens: 8192, system, messages: request.messages, stream: true }),
  });
  for await (const data of sseData(response)) {
    const event = JSON.parse(data);
    if (event.type === "error") throw new Error(event.error?.message ?? data);
    if (event.type === "content_block_delta" && event.delta?.type === "text_delta") yield event.delta.text;
  }
}

async function* openaiStream(model: string, system: string, request: CompletionRequest): AsyncGenerator<string> {
  const base = process.env.OPENAI_BASE_URL || "https://api.openai.com/v1";
  const response = await fetch(`${base}/chat/completions`, {
    method: "POST",
    signal: request.signal,
    headers: {
      authorization: `Bearer ${process.env.OPENAI_API_KEY ?? ""}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      stream: true,
      messages: [{ role: "system", content: system }, ...request.messages],
    }),
  });
  for await (const data of sseData(response)) {
    if (data === "[DONE]") return;
    const chunk = JSON.parse(data);
    if (chunk.error) throw new Error(chunk.error.message ?? data);
    const text = chunk.choices?.[0]?.delta?.content;
    if (text) yield text;
  }
}

/**
 * Render a multi-turn context as one prompt.
 *
 * `claude -p` only accepts user turns, so earlier replies are passed as a
 * transcript and the model is asked to write the next assistant turn.
 */
export function transcriptPrompt(messages: readonly ContextMessage[]): string {
  if (messages.length === 1) return messages[0].content;
  const turns = messages.map((m) => `<${m.role}>\n${m.content}\n</${m.role}>`).join("\n\n");
  return (
    "Below is the conversation so far. Write the assistant's reply to the last user turn. " +
    "Reply with the message text only, without tags.\n\n" +
    `<conversation>\n${turns}\n</conversation>`
  );
}

async function* claudeCliStream(model: string, system: string, request: CompletionRequest): AsyncGenerator<string> {
  const child = spawn(
    claudeBinary(),
    [
      "-p",
      "--model", model,
      "--system-prompt", system,
      "--tools", "",
      "--setting-sources", "",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--output-format", "stream-json",
      "--include-partial-messages",
      "--verbose",
    ],
    { cwd: tmpdir(), stdio: ["pipe", "pipe", "pipe"], signal: request.signal },
  );
  let stderr = "";
  child.stderr.on("data", (bytes) => (stderr += bytes));
  child.on("error", (error) => (stderr += String(error)));
  const exited = new Promise<number | null>((resolve) => child.on("close", resolve));
  child.stdin.end(transcriptPrompt(request.messages));

  let failure = "";
  for await (const line of createInterface({ input: child.stdout })) {
    if (!line.startsWith("{")) continue;
    const message = JSON.parse(line);
    const delta = message.event?.delta;
    if (message.type === "stream_event" && delta?.type === "text_delta") yield delta.text;
    if (message.type === "result" && message.is_error) failure = String(message.result ?? "Claude CLI error");
  }
  const code = await exited;
  request.signal.throwIfAborted();
  if (failure || code !== 0) throw new Error(failure || stderr.trim() || `claude exited with code ${code}`);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), reject(signal.reason)), { once: true });
  });
}

/**
 * Offline model: describes the context it received, word by word.
 *
 * A last message whose final line contains "fail" makes it throw, so error
 * handling can be exercised without a real provider.
 */
async function* echoStream(request: CompletionRequest): AsyncGenerator<string> {
  const last = request.messages.at(-1)?.content ?? "";
  if (/\bfail\b/i.test(last.split("\n").at(-1) ?? "")) throw new Error("Echo model was asked to fail");
  const turns = request.messages.map((m) => `${m.role === "user" ? "U" : "A"}(${m.content.slice(0, 24)})`);
  const text = `I see ${request.messages.length} messages on this path: ${turns.join(" → ")}. You said: ${last}`;
  for (const word of text.split(/(?<= )/)) {
    await sleep(Number(process.env.ECHO_DELAY_MS ?? 15), request.signal);
    yield word;
  }
}
