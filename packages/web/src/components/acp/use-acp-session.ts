"use client";

import { useCallback, useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  ACP_SESSIONS_QUERY_KEY,
  acpSessionQueryKey,
  cancelAcpTurn,
  deleteAcpSession,
  getAcpSession,
  listAcpSessions,
  removeAcpQueuedPrompt,
  respondAcpPermission,
  resumeAcpSession,
  sendAcpPrompt,
  setAcpConfigOption,
  setAcpMode,
  setAcpModel,
  stopAcpSession,
  type AcpImageRef,
  type AcpSessionDetail,
} from "@/lib/acp-api";
import { FORGEBADGER_GATEWAY_CONNECTED, FORGEBADGER_GATEWAY_EVENT } from "@/lib/gateway-events";
import type { GatewayEvent } from "@/lib/notifications";
import { toast } from "@/lib/toast";
import { mergeAcpDetail } from "./acp-timeline-model";

const ACTIVE = new Set(["initializing", "running", "awaiting_permission"]);

function updateEventFor(event: Event): { sessionId: string; revision: number } | null {
  const detail = (event as CustomEvent<GatewayEvent>).detail;
  if (detail?.type !== "acp_session_updated") return null;
  const sessionId = detail.payload?.session_id;
  if (typeof sessionId !== "string") return null;
  return { sessionId, revision: Number(detail.payload?.revision) || 0 };
}

/**
 * Live ACP session detail. The events WebSocket says "revision N changed";
 * we then fetch only the timeline delta since the revision we hold. Slow
 * polling stays as a safety net for a dropped socket.
 */
export function useAcpSession(id: string) {
  const queryClient = useQueryClient();
  const key = acpSessionQueryKey(id);
  const signaled = useRef(0);

  const query = useQuery({
    queryKey: key,
    queryFn: async () => {
      const prev = queryClient.getQueryData<AcpSessionDetail>(key);
      const next = await getAcpSession(id, prev?.revision);
      return mergeAcpDetail(prev, next);
    },
    refetchInterval: (q) => (ACTIVE.has(q.state.data?.status ?? "") ? 5_000 : 20_000),
    retry: (count, error) => count < 2 && !(error instanceof Error && /not found/i.test(error.message)),
  });

  const { refetch, isFetching, data } = query;

  useEffect(() => {
    const onEvent = (event: Event) => {
      const update = updateEventFor(event);
      if (!update || update.sessionId !== id) return;
      signaled.current = Math.max(signaled.current, update.revision);
      const current = queryClient.getQueryData<AcpSessionDetail>(key);
      if (current && update.revision <= current.revision) return;
      if (!queryClient.isFetching({ queryKey: key })) void refetch({ cancelRefetch: false });
    };
    const onConnected = () => void refetch({ cancelRefetch: false });
    window.addEventListener(FORGEBADGER_GATEWAY_EVENT, onEvent);
    window.addEventListener(FORGEBADGER_GATEWAY_CONNECTED, onConnected);
    return () => {
      window.removeEventListener(FORGEBADGER_GATEWAY_EVENT, onEvent);
      window.removeEventListener(FORGEBADGER_GATEWAY_CONNECTED, onConnected);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, queryClient, refetch]);

  // An update signaled while a fetch was in flight: fetch again once it lands.
  useEffect(() => {
    if (!isFetching && data && signaled.current > data.revision) void refetch({ cancelRefetch: false });
  }, [isFetching, data, refetch]);

  const sync = useCallback(() => {
    void refetch({ cancelRefetch: false });
    void queryClient.invalidateQueries({ queryKey: ACP_SESSIONS_QUERY_KEY });
  }, [refetch, queryClient]);

  const onError = (error: unknown) => {
    toast.error(error instanceof Error ? error.message : String(error));
    sync();
  };

  const send = useMutation({
    mutationFn: (input: { text: string; images?: AcpImageRef[] }) => sendAcpPrompt(id, input.text, input.images ?? []),
    onSuccess: sync,
    onError,
  });
  const cancel = useMutation({ mutationFn: () => cancelAcpTurn(id), onSuccess: sync, onError });
  const respond = useMutation({
    mutationFn: (input: { requestId: string; optionId?: string; decision?: "allow" | "reject" }) =>
      respondAcpPermission(
        id,
        input.requestId,
        input.optionId ? { optionId: input.optionId } : { decision: input.decision ?? "reject" },
      ),
    onSuccess: sync,
    onError,
  });
  const removeQueued = useMutation({ mutationFn: (queueId: string) => removeAcpQueuedPrompt(id, queueId), onSuccess: sync, onError });
  const setMode = useMutation({ mutationFn: (modeId: string) => setAcpMode(id, modeId), onSuccess: sync, onError });
  const setModel = useMutation({ mutationFn: (modelId: string) => setAcpModel(id, modelId), onSuccess: sync, onError });
  const setConfig = useMutation({
    mutationFn: (input: { configId: string; value: string }) => setAcpConfigOption(id, input.configId, input.value),
    onSuccess: sync,
    onError,
  });
  const stop = useMutation({ mutationFn: () => stopAcpSession(id), onSuccess: sync, onError });
  const resume = useMutation({ mutationFn: () => resumeAcpSession(id), onSuccess: sync, onError });
  const remove = useMutation({
    mutationFn: () => deleteAcpSession(id),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: key });
      void queryClient.invalidateQueries({ queryKey: ACP_SESSIONS_QUERY_KEY });
    },
    onError,
  });

  return { query, send, cancel, respond, removeQueued, setMode, setModel, setConfig, stop, resume, remove };
}

/** All ACP sessions of the user, refreshed by push events (debounced). */
export function useAcpSessionList(enabled = true) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ACP_SESSIONS_QUERY_KEY,
    queryFn: listAcpSessions,
    enabled,
    refetchInterval: 30_000,
  });
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onEvent = (event: Event) => {
      if (!updateEventFor(event) || timer) return;
      timer = setTimeout(() => {
        timer = null;
        void queryClient.invalidateQueries({ queryKey: ACP_SESSIONS_QUERY_KEY });
      }, 400);
    };
    window.addEventListener(FORGEBADGER_GATEWAY_EVENT, onEvent);
    return () => {
      window.removeEventListener(FORGEBADGER_GATEWAY_EVENT, onEvent);
      if (timer) clearTimeout(timer);
    };
  }, [enabled, queryClient]);
  return query;
}
