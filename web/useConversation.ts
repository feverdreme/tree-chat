/**
 * React hook that mirrors one conversation from the server's event stream.
 */
import { useEffect, useReducer, useState } from "react";
import type { ServerEvent } from "../shared/api.ts";
import { eventsUrl } from "./api.ts";
import { EMPTY_STATE, reduce, type ConversationState } from "./state.ts";

export interface LiveConversation extends ConversationState {
  /** False while the stream is (re)connecting. */
  connected: boolean;
}

/**
 * Subscribe to conversation `id` (null for none) and return its live state.
 *
 * EventSource reconnects by itself after a dropped connection; each new
 * connection starts with a snapshot, which replaces the whole state.
 */
export function useConversation(id: string | null): LiveConversation {
  const [state, dispatch] = useReducer(reduce, EMPTY_STATE);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    dispatch({ type: "reset" });
    setConnected(false);
    if (id === null) return;
    const source = new EventSource(eventsUrl(id));
    source.onopen = () => setConnected(true);
    source.onerror = () => setConnected(false);
    source.onmessage = (message) => dispatch(JSON.parse(message.data) as ServerEvent);
    return () => source.close();
  }, [id]);

  return { ...state, connected };
}
