"use client";

import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { getConversationTodos, type CopilotTodo } from "@/lib/copilot-api";

const EMPTY: CopilotTodo[] = [];

/**
 * The conversation's live todo list. Copilot rewrites it during a run, so it
 * polls while a run is in flight and reads once more when the run settles.
 */
export function useCopilotTodos(conversationId: string | null, active: boolean): CopilotTodo[] {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["copilot-todos", conversationId],
    queryFn: () => getConversationTodos(conversationId!),
    enabled: Boolean(conversationId),
    refetchInterval: active ? 3000 : false,
    retry: false,
  });

  const wasActive = useRef(active);
  useEffect(() => {
    if (wasActive.current && !active && conversationId) void client.invalidateQueries({ queryKey: ["copilot-todos", conversationId] });
    wasActive.current = active;
  }, [active, client, conversationId]);

  return query.data?.todos ?? EMPTY;
}
