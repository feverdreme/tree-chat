/**
 * Message box at the bottom. It always says where the message will go:
 * under the selected message, or as a new root thread.
 */
import { useEffect, useRef } from "react";
import { MAX_REPLIES } from "../shared/api.ts";
import type { ChatNode, ModelOption } from "../shared/tree.ts";

export interface ComposerProps {
  /** The message the new one will reply to; null starts a new thread. */
  parent: ChatNode | null;
  /** Set when "Edit as branch" is active: the new message becomes this node's sibling. */
  editing: ChatNode | null;
  text: string;
  setText(text: string): void;
  replies: number;
  setReplies(count: number): void;
  model: string;
  setModel(model: string): void;
  models: ModelOption[];
  send(): void;
  cancel(): void;
  /** Bumped by the app to move keyboard focus into the box. */
  focusKey: number;
}

function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 60 ? `${flat.slice(0, 59)}…` : flat;
}

/** Render the composer. Enter sends, Shift+Enter adds a line, Escape cancels. */
export function Composer(props: ComposerProps) {
  const { parent, editing, text, setText, replies, setReplies, model, setModel, models, send, cancel, focusKey } = props;
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => box.current?.focus(), [focusKey]);

  let target: string;
  if (editing) target = `New version of: “${clip(editing.content)}”`;
  else if (parent) target = `Replying to ${parent.role === "user" ? "your message" : "reply"}: “${clip(parent.content)}”`;
  else target = "Starting a new thread";

  return (
    <div className="composer">
      <div className="target">
        <span>{target}</span>
        {(editing || parent) && (
          <button className="link" onClick={cancel} title="Start a new root thread instead">
            {editing ? "Cancel edit" : "New thread instead"}
          </button>
        )}
      </div>
      <textarea
        ref={box}
        value={text}
        rows={3}
        placeholder="Message… (Enter to send, Shift+Enter for a new line)"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            send();
          } else if (event.key === "Escape") {
            event.currentTarget.blur();
          }
        }}
      />
      <div className="composer-bar">
        <label>
          Model{" "}
          <select value={model} onChange={(event) => setModel(event.target.value)}>
            {models.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label title="How many alternative replies to generate, side by side as branches">
          Replies{" "}
          <select value={replies} onChange={(event) => setReplies(Number(event.target.value))}>
            {Array.from({ length: MAX_REPLIES + 1 }, (_, n) => (
              <option key={n} value={n}>
                {n === 0 ? "none (just post)" : n}
              </option>
            ))}
          </select>
        </label>
        <button className="primary" onClick={send} disabled={text.trim() === ""}>
          Send
        </button>
      </div>
    </div>
  );
}
