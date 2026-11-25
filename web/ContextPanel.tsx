/**
 * Shows exactly what the model will receive for the next reply: the system
 * prompt and the linear root-to-selected path, with the new message last.
 * Branches off that path are not part of it.
 */
import { buildContext, type ChatNode } from "../shared/tree.ts";

export interface ContextPanelProps {
  systemPrompt: string;
  /** Root-to-selected path. */
  path: ChatNode[];
  select(id: string): void;
}

function clip(text: string): string {
  return text.length > 220 ? `${text.slice(0, 219)}…` : text;
}

/** Render the context preview. */
export function ContextPanel({ systemPrompt, path, select }: ContextPanelProps) {
  const messages = buildContext(path);
  const characters = messages.reduce((sum, m) => sum + m.content.length, systemPrompt.length);
  const usable = path.filter((node) => node.status !== "error" && node.content.trim() !== "");
  return (
    <div className="context">
      <p className="muted">
        {messages.length} message{messages.length === 1 ? "" : "s"} · about {Math.ceil(characters / 4)} tokens
      </p>
      <ol>
        <li className="ctx system">
          <b>system</b> {systemPrompt.trim() ? clip(systemPrompt) : <i>default prompt</i>}
        </li>
        {usable.map((node) => (
          <li key={node.id} className={`ctx ${node.role}`} onClick={() => select(node.id)}>
            <b>{node.role}</b> {clip(node.content)}
          </li>
        ))}
        <li className="ctx user next">
          <b>user</b> <i>your next message</i>
        </li>
      </ol>
    </div>
  );
}
