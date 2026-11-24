/**
 * One message bubble. User messages sit on the right, replies on the left,
 * as in a messaging app; the toolbar holds the tree actions.
 */
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ChatNode } from "../shared/tree.ts";

/** Tree actions a bubble can trigger; implemented once in App. */
export interface MessageActions {
  select(id: string): void;
  /** Step `delta` places along the node's siblings (path view switcher). */
  switchSibling(node: ChatNode, delta: number): void;
  /** Ask the model for another reply next to this one (or to this user message). */
  regenerate(node: ChatNode): void;
  /** Start a sibling of a user message with its text in the composer. */
  editAsBranch(node: ChatNode): void;
  stop(node: ChatNode): void;
  remove(node: ChatNode): void;
}

export interface MessageProps {
  node: ChatNode;
  actions: MessageActions;
  selected: boolean;
  /** On the branch that runs through the selected message. */
  onPath: boolean;
  /** Below the selected message: shown for orientation, not sent as context. */
  after?: boolean;
  /** Number of direct replies; shown as a badge when the thread forks here. */
  replies: number;
  /** Sibling position for the `‹ 2 / 3 ›` switcher; omitted in the thread view. */
  sibling?: { index: number; total: number };
}

function shortModel(model: string | null): string {
  if (!model) return "";
  return model.slice(model.indexOf(":") + 1);
}

/** Render one message with its toolbar. */
export function Message({ node, actions, selected, onPath, after, replies, sibling }: MessageProps) {
  const classes = ["message", node.role, node.status];
  if (selected) classes.push("selected");
  if (onPath) classes.push("on-path");
  if (after) classes.push("after");
  const streaming = node.status === "streaming";
  return (
    <div className={classes.join(" ")} data-node={node.id}>
      <div
        className="bubble"
        role="button"
        tabIndex={-1}
        onClick={(event) => {
          if (!(event.target as HTMLElement).closest("a, button")) actions.select(node.id);
        }}
      >
        {node.role === "assistant" ? (
          node.content === "" && streaming ? (
            <span className="typing" aria-label="Writing">
              <i />
              <i />
              <i />
            </span>
          ) : (
            <div className="markdown">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{node.content}</ReactMarkdown>
            </div>
          )
        ) : (
          <div className="plain">{node.content}</div>
        )}
        {node.status === "error" && <div className="status-note">Failed: {node.error}</div>}
        {node.status === "stopped" && <div className="status-note">Stopped</div>}
      </div>
      <div className="meta">
        {sibling && sibling.total > 1 && (
          <span className="switcher">
            <button title="Previous alternative" onClick={() => actions.switchSibling(node, -1)}>
              ‹
            </button>
            {sibling.index + 1} / {sibling.total}
            <button title="Next alternative" onClick={() => actions.switchSibling(node, 1)}>
              ›
            </button>
          </span>
        )}
        {node.role === "assistant" && <span className="model">{shortModel(node.model)}</span>}
        {replies > 1 && <span className="fork-badge">{replies} replies</span>}
        <span className="tools">
          <button onClick={() => actions.select(node.id)}>Reply</button>
          {!streaming && (
            <button
              title={node.role === "user" ? "Get another reply to this message" : "Generate an alternative to this reply"}
              onClick={() => actions.regenerate(node)}
            >
              {node.role === "user" ? "Another reply" : "Alternative"}
            </button>
          )}
          {node.role === "user" && (
            <button title="Write a different version of this message as a new branch" onClick={() => actions.editAsBranch(node)}>
              Edit as branch
            </button>
          )}
          {streaming && <button onClick={() => actions.stop(node)}>Stop</button>}
          <button onClick={() => navigator.clipboard?.writeText(node.content)}>Copy</button>
          <button className="danger" onClick={() => actions.remove(node)}>
            Delete
          </button>
        </span>
      </div>
    </div>
  );
}
