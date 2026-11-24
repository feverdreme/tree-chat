/**
 * Linear reading view: only the branch through the selected message, from
 * the root down to that branch's leaf, like a classic chat. Each message
 * whose parent forks gets a `‹ 2 / 3 ›` switcher to flip between branches.
 *
 * Messages below the selected one are dimmed: they are on screen for
 * orientation but are not part of the context of the next reply.
 */
import type { ChatNode, ChildIndex } from "../shared/tree.ts";
import { Message, type MessageActions } from "./Message.tsx";
import { siblingsOf } from "./navigation.ts";

export interface PathViewProps {
  /** Root-to-leaf branch through the selected message. */
  branch: ChatNode[];
  children: ChildIndex;
  selected: string | null;
  actions: MessageActions;
}

/** Render one branch of the tree as a linear chat. */
export function PathView({ branch, children, selected, actions }: PathViewProps) {
  const selectedIndex = branch.findIndex((node) => node.id === selected);
  return (
    <>
      {branch.map((node, i) => {
        const siblings = siblingsOf(children, node);
        return (
          <Message
            key={node.id}
            node={node}
            actions={actions}
            selected={node.id === selected}
            onPath={i <= selectedIndex}
            after={i > selectedIndex}
            replies={(children.get(node.id) ?? []).length}
            sibling={{ index: siblings.findIndex((s) => s.id === node.id), total: siblings.length }}
          />
        );
      })}
    </>
  );
}
