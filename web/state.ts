/**
 * Browser-side copy of one conversation, kept current by the server's event
 * stream. `reduce` is a pure function so it can be tested without a browser.
 */
import type { ServerEvent } from "../shared/api.ts";
import { applyDelta, type ChatNode, type Conversation } from "../shared/tree.ts";

export interface ConversationState {
  conversation: Conversation | null;
  nodes: Map<string, ChatNode>;
}

export type Action = ServerEvent | { type: "reset" };

export const EMPTY_STATE: ConversationState = { conversation: null, nodes: new Map() };

/** Apply one server event (or a reset) and return the new state. */
export function reduce(state: ConversationState, action: Action): ConversationState {
  switch (action.type) {
    case "reset":
      return EMPTY_STATE;
    case "snapshot":
      return { conversation: action.conversation, nodes: new Map(action.nodes.map((node) => [node.id, node])) };
    case "conversation":
      return { ...state, conversation: action.conversation };
    case "node": {
      const nodes = new Map(state.nodes);
      nodes.set(action.node.id, action.node);
      return { ...state, nodes };
    }
    case "delta": {
      const node = state.nodes.get(action.id);
      if (!node) return state;
      const content = applyDelta(node.content, action.offset, action.text);
      if (content === null || content === node.content) return state;
      const nodes = new Map(state.nodes);
      nodes.set(node.id, { ...node, content });
      return { ...state, nodes };
    }
    case "deleted": {
      const nodes = new Map(state.nodes);
      for (const id of action.ids) nodes.delete(id);
      return { ...state, nodes };
    }
  }
}
