/**
 * Forum-style view of the whole tree.
 *
 * A run of messages with a single reply each is drawn as one straight
 * thread. Where a message has several replies the thread forks: every
 * branch is indented under a guide line and can be collapsed. Indenting only
 * at forks keeps long conversations readable.
 */
import type { ChatNode, ChildIndex } from "../shared/tree.ts";
import { Message, type MessageActions } from "./Message.tsx";
import { descendantCount } from "./navigation.ts";

export interface ThreadViewProps {
  children: ChildIndex;
  selected: string | null;
  /** Ids on the path from the root to the selected message. */
  pathIds: ReadonlySet<string>;
  collapsed: ReadonlySet<string>;
  toggleCollapsed(id: string): void;
  actions: MessageActions;
}

/** Messages from `start` down while each has exactly one reply. */
function straightRun(children: ChildIndex, start: ChatNode): ChatNode[] {
  const run = [start];
  let kids = children.get(start.id) ?? [];
  while (kids.length === 1) {
    run.push(kids[0]);
    kids = children.get(kids[0].id) ?? [];
  }
  return run;
}

function preview(node: ChatNode): string {
  const text = node.content.replace(/\s+/g, " ").trim();
  return text.length > 80 ? `${text.slice(0, 79)}…` : text || "(empty)";
}

interface BranchProps extends Omit<ThreadViewProps, "children"> {
  tree: ChildIndex;
  start: ChatNode;
}

/** One straight run of messages followed by its forks, if any. */
function Branch({ tree, start, selected, pathIds, collapsed, toggleCollapsed, actions }: BranchProps) {
  const run = straightRun(tree, start);
  const last = run[run.length - 1];
  const forks = tree.get(last.id) ?? [];
  return (
    <>
      {run.map((node) => (
        <Message
          key={node.id}
          node={node}
          actions={actions}
          selected={node.id === selected}
          onPath={pathIds.has(node.id)}
          replies={(tree.get(node.id) ?? []).length}
        />
      ))}
      {forks.length > 1 && (
        <div className="forks">
          {forks.map((kid, i) => {
            const isCollapsed = collapsed.has(kid.id);
            const onPath = pathIds.has(kid.id);
            return (
              <div key={kid.id} className={`fork${onPath ? " on-path" : ""}`}>
                <button className="fork-head" onClick={() => toggleCollapsed(kid.id)} title={isCollapsed ? "Expand" : "Collapse"}>
                  <span className="caret">{isCollapsed ? "▸" : "▾"}</span>
                  Branch {i + 1} of {forks.length}
                  {isCollapsed && (
                    <span className="fork-summary">
                      {" "}
                      · {descendantCount(tree, kid.id) + 1} messages · {preview(kid)}
                    </span>
                  )}
                </button>
                {!isCollapsed && (
                  <Branch
                    tree={tree}
                    start={kid}
                    selected={selected}
                    pathIds={pathIds}
                    collapsed={collapsed}
                    toggleCollapsed={toggleCollapsed}
                    actions={actions}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

/** Render every root thread of the conversation. */
export function ThreadView({ children, ...rest }: ThreadViewProps) {
  const roots = children.get(null) ?? [];
  if (roots.length === 1) return <Branch tree={children} start={roots[0]} {...rest} />;
  return (
    <div className="forks roots">
      {roots.map((root, i) => (
        <div key={root.id} className={`fork${rest.pathIds.has(root.id) ? " on-path" : ""}`}>
          <button className="fork-head" onClick={() => rest.toggleCollapsed(root.id)}>
            <span className="caret">{rest.collapsed.has(root.id) ? "▸" : "▾"}</span>
            Thread {i + 1} of {roots.length}
            {rest.collapsed.has(root.id) && <span className="fork-summary"> · {preview(root)}</span>}
          </button>
          {!rest.collapsed.has(root.id) && <Branch tree={children} start={root} {...rest} />}
        </div>
      ))}
    </div>
  );
}
