/**
 * Top-level component: owns the selection, the branch memory, the composer
 * and the tree actions, and lays out sidebar, conversation and side panel.
 *
 * The selected message is the "cursor" of the tree. A new message is posted
 * under it, and the context sent to the model is the path from the root to it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { indexChildren, leafFrom, pathTo, type ChatNode, type Conversation, type ModelOption } from "../shared/tree.ts";
import * as api from "./api.ts";
import { Composer } from "./Composer.tsx";
import { ContextPanel } from "./ContextPanel.tsx";
import type { MessageActions } from "./Message.tsx";
import { Minimap } from "./Minimap.tsx";
import { descendantCount, neighbor, newestNode, rememberPath, switchSibling, treeStats, type Move } from "./navigation.ts";
import { PathView } from "./PathView.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { ThreadView } from "./ThreadView.tsx";
import { useConversation } from "./useConversation.ts";

type ViewMode = "thread" | "path";

const KEY_MOVES: Record<string, Move> = {
  ArrowUp: "parent",
  ArrowDown: "child",
  ArrowLeft: "prev",
  ArrowRight: "next",
};

function conversationFromHash(): string | null {
  return window.location.hash.slice(1) || null;
}

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
}

/** Render the whole application. */
export function App() {
  const [models, setModels] = useState<ModelOption[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(conversationFromHash);
  const live = useConversation(activeId);
  const { conversation, nodes } = live;

  const [selected, setSelected] = useState<string | null>(null);
  const [preferred, setPreferred] = useState<Map<string, string>>(new Map());
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [view, setView] = useState<ViewMode>("thread");
  const [text, setText] = useState("");
  const [replies, setReplies] = useState(1);
  const [editing, setEditing] = useState<ChatNode | null>(null);
  const [focusKey, setFocusKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [systemDraft, setSystemDraft] = useState("");
  /** Set when a conversation is opened: select its newest message once the snapshot arrives. */
  const needsInitialSelection = useRef(true);
  /** Message to select when the snapshot arrives, set when a sidebar subchat opens another conversation. */
  const pendingNode = useRef<string | null>(null);

  const children = useMemo(() => indexChildren(nodes.values()), [nodes]);
  const path = useMemo(() => pathTo(nodes, selected), [nodes, selected]);
  const pathIds = useMemo(() => new Set(path.map((node) => node.id)), [path]);
  const branch = useMemo(() => {
    if (selected === null || !nodes.has(selected)) return path;
    return pathTo(nodes, leafFrom(children, selected, preferred));
  }, [nodes, children, selected, preferred, path]);
  const selectedNode = selected === null ? null : (nodes.get(selected) ?? null);
  const stats = useMemo(() => treeStats(nodes, children), [nodes, children]);

  const report = useCallback((caught: unknown) => setError(caught instanceof Error ? caught.message : String(caught)), []);

  const refreshConversations = useCallback(() => {
    api.listConversations().then(setConversations, report);
  }, [report]);

  useEffect(() => {
    api.listModels().then(setModels, report);
    refreshConversations();
    const onHash = () => setActiveId(conversationFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [refreshConversations, report]);

  // Opening another conversation starts with a clean cursor.
  useEffect(() => {
    needsInitialSelection.current = true;
    setSelected(null);
    setPreferred(new Map());
    setCollapsed(new Set());
    setEditing(null);
  }, [activeId]);

  // Once the snapshot is in, put the cursor on the message a sidebar subchat asked for, else the newest one.
  useEffect(() => {
    if (!needsInitialSelection.current || !live.connected || !conversation) return;
    needsInitialSelection.current = false;
    const pending = pendingNode.current;
    pendingNode.current = null;
    const first = pending !== null && nodes.has(pending) ? pending : newestNode(nodes);
    setSelected(first);
    setPreferred((current) => rememberPath(current, nodes, first));
  }, [live.connected, conversation, nodes]);

  // Keep the sidebar in step with title and activity changes from the stream.
  useEffect(() => {
    if (!conversation) return;
    setSystemDraft(conversation.systemPrompt);
    setConversations((list) =>
      [conversation, ...list.filter((item) => item.id !== conversation.id)].sort((a, b) => b.updatedAt - a.updatedAt),
    );
  }, [conversation]);

  // Keep the selected message in view, including while its reply streams in.
  const selectedLength = selectedNode?.content.length ?? 0;
  useEffect(() => {
    if (selected === null) return;
    document.querySelector(`.conversation [data-node="${selected}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selected, selectedLength, view]);

  const select = useCallback(
    (id: string | null) => {
      setSelected(id);
      setEditing(null);
      setPreferred((current) => rememberPath(current, nodes, id));
      if (id !== null) {
        // Make sure the message is visible in the thread view.
        const ids = new Set(pathTo(nodes, id).map((node) => node.id));
        setCollapsed((current) => new Set([...current].filter((item) => !ids.has(item))));
      }
    },
    [nodes],
  );

  const openConversation = useCallback(
    (id: string | null, nodeId?: string) => {
      if (id !== null && id === activeId) {
        if (nodeId !== undefined) select(nodeId);
        return;
      }
      pendingNode.current = nodeId ?? null;
      window.location.hash = id ?? "";
      setActiveId(id);
    },
    [activeId, select],
  );

  const createConversation = useCallback(async (): Promise<Conversation> => {
    const created = await api.createConversation({ model: conversation?.model });
    setConversations((list) => [created, ...list]);
    openConversation(created.id);
    return created;
  }, [conversation, openConversation]);

  const removeConversation = useCallback(
    async (target: Conversation) => {
      if (!window.confirm(`Delete “${target.title}” and all its messages?`)) return;
      await api.deleteConversation(target.id).catch(report);
      setConversations((list) => list.filter((item) => item.id !== target.id));
      if (target.id === activeId) openConversation(null);
    },
    [activeId, openConversation, report],
  );

  const send = useCallback(async () => {
    const content = text.trim();
    if (content === "") return;
    try {
      const target = conversation ?? (await createConversation());
      const parentId = editing ? editing.parentId : selected;
      const result = await api.postMessage(target.id, { parentId, content, replies, model: target.model });
      setText("");
      setEditing(null);
      const next = result.replies[0] ?? result.node;
      setSelected(next.id);
      setPreferred((current) => {
        const updated = new Map(current);
        if (parentId !== null) updated.set(parentId, result.node.id);
        updated.set(result.node.id, next.id);
        return rememberPath(updated, nodes, parentId);
      });
      setError(null);
    } catch (caught) {
      report(caught);
    }
  }, [text, conversation, createConversation, editing, selected, replies, nodes, report]);

  const actions: MessageActions = useMemo(
    () => ({
      select,
      switchSibling(node, delta) {
        select(switchSibling(children, preferred, node, delta));
      },
      regenerate(node) {
        const parentId = node.role === "user" ? node.id : node.parentId;
        if (parentId === null || !conversation) return;
        api
          .requestReplies(parentId, { model: conversation.model })
          .then((created) => created[0] && select(created[0].id), report);
      },
      editAsBranch(node) {
        setEditing(node);
        setText(node.content);
        setFocusKey((key) => key + 1);
      },
      stop(node) {
        api.stopReply(node.id).catch(report);
      },
      remove(node) {
        const below = descendantCount(children, node.id);
        const note = below > 0 ? ` and the ${below} message${below === 1 ? "" : "s"} below it` : "";
        if (!window.confirm(`Delete this message${note}?`)) return;
        if (pathIds.has(node.id)) select(node.parentId);
        api.deleteNode(node.id).catch(report);
      },
    }),
    [select, children, preferred, conversation, pathIds, report],
  );

  // Arrow keys walk the tree; Enter or "r" jumps to the composer; "t" switches views.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (isTyping(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
      const move = KEY_MOVES[event.key];
      if (move && selected !== null) {
        const target = neighbor(nodes, children, preferred, selected, move);
        if (target !== null) select(target);
        event.preventDefault();
      } else if (event.key === "Enter" || event.key === "r") {
        setFocusKey((key) => key + 1);
        event.preventDefault();
      } else if (event.key === "t") {
        setView((current) => (current === "thread" ? "path" : "thread"));
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nodes, children, preferred, selected, select]);

  const toggleCollapsed = useCallback((id: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

  const model = conversation?.model ?? models[0]?.id ?? "";
  const setModel = (id: string) => {
    if (conversation) api.updateConversation(conversation.id, { model: id }).catch(report);
  };

  return (
    <div className="app">
      <Sidebar
        conversations={conversations}
        activeId={activeId}
        activeChildren={children}
        selected={selected}
        pathIds={pathIds}
        open={openConversation}
        create={() => createConversation().catch(report)}
        remove={removeConversation}
        report={report}
      />
      <main className="main">
        <header className="topbar">
          <h1>{conversation?.title ?? "Tree Chat"}</h1>
          {conversation && (
            <span className="stats">
              {stats.messages} messages · {stats.forks} forks · {stats.leaves} threads
            </span>
          )}
          {activeId && !live.connected && <span className="offline">reconnecting…</span>}
          <div className="views" role="tablist">
            <button className={view === "thread" ? "on" : ""} onClick={() => setView("thread")} title="Whole tree, forum style (t)">
              Tree
            </button>
            <button className={view === "path" ? "on" : ""} onClick={() => setView("path")} title="One branch, chat style (t)">
              Branch
            </button>
          </div>
        </header>
        {error && (
          <div className="error-banner" onClick={() => setError(null)}>
            {error} <span className="muted">(click to dismiss)</span>
          </div>
        )}
        <section className="conversation">
          {nodes.size === 0 ? (
            <div className="empty">
              <h2>Conversations that branch</h2>
              <p>
                Every message can have any number of replies. Click a message to reply to it, ask for alternative
                answers side by side, and flip between branches. The model only ever sees the single path from the
                first message down to the one you are replying to.
              </p>
              <p className="muted">Keys: ↑ parent · ↓ child · ← → siblings · Enter compose · t switch view</p>
            </div>
          ) : view === "thread" ? (
            <ThreadView
              children={children}
              selected={selected}
              pathIds={pathIds}
              collapsed={collapsed}
              toggleCollapsed={toggleCollapsed}
              actions={actions}
            />
          ) : (
            <PathView branch={branch} children={children} selected={selected} actions={actions} />
          )}
        </section>
        <Composer
          parent={selectedNode}
          editing={editing}
          text={text}
          setText={setText}
          replies={replies}
          setReplies={setReplies}
          model={model}
          setModel={setModel}
          models={models}
          send={send}
          cancel={() => {
            if (editing) setText("");
            setEditing(null);
            if (!editing) select(null);
          }}
          focusKey={focusKey}
        />
      </main>
      <aside className="panel">
        <h3>Map</h3>
        <div className="minimap-wrap">
          <Minimap children={children} selected={selected} pathIds={pathIds} select={select} />
        </div>
        <h3>Context for the next reply</h3>
        <ContextPanel systemPrompt={conversation?.systemPrompt ?? ""} path={path} select={select} />
        {conversation && (
          <>
            <h3>System prompt</h3>
            <textarea
              className="system"
              rows={4}
              value={systemDraft}
              placeholder="You are a helpful assistant."
              onChange={(event) => setSystemDraft(event.target.value)}
              onBlur={() => {
                if (systemDraft !== conversation.systemPrompt) {
                  api.updateConversation(conversation.id, { systemPrompt: systemDraft }).catch(report);
                }
              }}
            />
          </>
        )}
      </aside>
    </div>
  );
}
