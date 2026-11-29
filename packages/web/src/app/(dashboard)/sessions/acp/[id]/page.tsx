"use client";

import { useParams } from "next/navigation";

import { AcpConversation } from "@/components/acp/AcpConversation";

export default function AcpSessionPage() {
  const params = useParams<{ id: string }>();
  const id = typeof params?.id === "string" ? decodeURIComponent(params.id) : "";
  return id ? <AcpConversation key={id} sessionId={id} /> : null;
}
