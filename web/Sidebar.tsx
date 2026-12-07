/**
 * Conversation list with buttons to create and delete conversations.
 *
 * Each conversation expands like a folder into its subchats: straight runs
 * of messages with no fork inside. A subchat that forks is a folder holding
 * its branches; one that does not is a file. Clicking a subchat selects its
 * last message, so the next message continues it. The open conversation's
 * tree follows the live stream; a closed one is loaded when first expanded.
 */
import { useEffect, useState } from "react";
import { indexChildren, type ChildIndex, type Conversation } from "../shared/tree.ts";
import * as api from "./api.ts";
import { subchatTitle, subchatTree, type Subchat } from "./navigation.ts";

export interface SidebarProps {
  conversations: Conversation[];
  activeId: string | null;
  /** Message tree of the open conversation. */
  activeChildren: ChildIndex;
  selected: string | null;
  /** Ids on the path from the root to the selected message. */
  pathIds: ReadonlySet<string>;
  /** Open a conversation, optionally with message `nodeId` selected. */
  open(id: string, nodeId?: string): void;
  create(): void;
  remove(conversation: Conversation): void;
  report(error: unknown): void;
}

interface TreeProps {
  subchats: Subchat[];
  depth: number;
  selected: string | null;
  pathIds: ReadonlySet<string>;
  /** Folder state the user chose, keyed by the first message id; folders on the selected path open by default. */
  folders: ReadonlyMap<string, boolean>;
  toggleFolder(id: string, open: boolean): void;
  pick(nodeId: string): void;
}

const NO_IDS: ReadonlySet<string> = new Set();

/** Nested list of subchats, one level per fork. */
function SubchatList({ subchats, depth, ...rest }: TreeProps) {
  const { selected, pathIds, folders, toggleFolder, pick } = rest;
  return (
    <ul className="subchats" role="group">
      {subchats.map((subchat) => {
        const first = subchat.nodes[0];
        const last = subchat.nodes[subchat.nodes.length - 1];
        const isFolder = subchat.branches.length > 0;
        const onPath = pathIds.has(first.id);
        const isOpen = isFolder && (folders.get(first.id) ?? onPath);
        const title = subchatTitle(subchat);
        const classes = ["subchat", isFolder ? "folder" : "file"];
        if (onPath) classes.push("on-path");
        if (subchat.nodes.some((node) => node.id === selected)) classes.push("current");
        return (
          <li key={first.id} role="treeitem" aria-expanded={isFolder ? isOpen : undefined}>
            <div className={classes.join(" ")} style={{ paddingLeft: depth * 14 }}>
              {isFolder ? (
                <button className="caret" title={isOpen ? "Collapse" : "Expand"} onClick={() => toggleFolder(first.id, !isOpen)}>
                  {isOpen ? "▾" : "▸"}
                </button>
              ) : (
                <span className="caret" aria-hidden />
              )}
              <button className="open" data-node={last.id} title={title} onClick={() => pick(last.id)}>
                {title}
              </button>
              <span className="count" title="Messages in this subchat">
                {subchat.nodes.length}
              </span>
            </div>
            {isOpen && <SubchatList subchats={subchat.branches} depth={depth + 1} {...rest} />}
          </li>
        );
      })}
    </ul>
  );
}

/** Render the conversation list with its expandable subchat trees. */
export function Sidebar({
  conversations,
  activeId,
  activeChildren,
  selected,
  pathIds,
  open,
  create,
  remove,
  report,
}: SidebarProps) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [loaded, setLoaded] = useState<Map<string, ChildIndex>>(new Map());
  const [folders, setFolders] = useState<Map<string, boolean>>(new Map());

  function load(id: string) {
    api.listNodes(id).then((nodes) => setLoaded((current) => new Map(current).set(id, indexChildren(nodes))), report);
  }

  // The open conversation is shown expanded. Every other expanded one is
  // reloaded, so the conversation just left keeps a current tree.
  useEffect(() => {
    for (const id of expanded) if (id !== activeId) load(id);
    if (activeId !== null) setExpanded((current) => (current.has(activeId) ? current : new Set(current).add(activeId)));
  }, [activeId]);

  function toggleConversation(id: string, isOpen: boolean) {
    setExpanded((current) => {
      const next = new Set(current);
      if (isOpen) next.delete(id);
      else next.add(id);
      return next;
    });
    // A closed conversation's tree is fetched on every expand, so it is never stale for long.
    if (!isOpen && id !== activeId) load(id);
  }

  function toggleFolder(id: string, isOpen: boolean) {
    setFolders((current) => new Map(current).set(id, isOpen));
  }

  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="logo" aria-hidden>
          ⑂
        </span>
        Tree Chat
      </div>
      <button className="primary wide" onClick={create}>
        New conversation
      </button>
      <ul className="conversations" role="tree">
        {conversations.map((conversation) => {
          const isActive = conversation.id === activeId;
          const isOpen = expanded.has(conversation.id);
          const tree = isActive ? activeChildren : loaded.get(conversation.id);
          const subchats = isOpen && tree ? subchatTree(tree) : [];
          return (
            <li key={conversation.id} role="treeitem" aria-expanded={isOpen} data-conversation={conversation.id}>
              <div className={`row${isActive ? " active" : ""}`}>
                <button
                  className="caret"
                  title={isOpen ? "Hide subchats" : "Show subchats"}
                  onClick={() => toggleConversation(conversation.id, isOpen)}
                >
                  {isOpen ? "▾" : "▸"}
                </button>
                <button className="open" onClick={() => open(conversation.id)} title={conversation.title}>
                  {conversation.title}
                </button>
                <button className="icon danger" title="Delete conversation" onClick={() => remove(conversation)}>
                  ×
                </button>
              </div>
              {subchats.length > 0 && (
                <SubchatList
                  subchats={subchats}
                  depth={1}
                  selected={isActive ? selected : null}
                  pathIds={isActive ? pathIds : NO_IDS}
                  folders={folders}
                  toggleFolder={toggleFolder}
                  pick={(nodeId) => open(conversation.id, nodeId)}
                />
              )}
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
