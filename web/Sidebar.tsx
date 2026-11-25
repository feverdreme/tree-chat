/** List of conversations with buttons to create and delete them. */
import type { Conversation } from "../shared/tree.ts";

export interface SidebarProps {
  conversations: Conversation[];
  activeId: string | null;
  open(id: string): void;
  create(): void;
  remove(conversation: Conversation): void;
}

/** Render the conversation list. */
export function Sidebar({ conversations, activeId, open, create, remove }: SidebarProps) {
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
      <ul className="conversations">
        {conversations.map((conversation) => (
          <li key={conversation.id} className={conversation.id === activeId ? "active" : ""}>
            <button className="open" onClick={() => open(conversation.id)} title={conversation.title}>
              {conversation.title}
            </button>
            <button className="icon danger" title="Delete conversation" onClick={() => remove(conversation)}>
              ×
            </button>
          </li>
        ))}
      </ul>
    </aside>
  );
}
