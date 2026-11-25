"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Hourglass } from "lucide-react";

import { Button } from "@/components/ui/button";
import { decideFleetApproval, fleetKeys, listFleetApprovals, type FleetApproval, type FleetTask } from "@/lib/fleet-api";
import { toast } from "@/lib/toast";
import { useFleetCopy } from "./fleet-copy";

interface Props {
  fleetId: string;
  tasks: FleetTask[];
  /** Poll while the fleet is active; a paused fleet has no open approvals. */
  pollMs: number | false;
}

function instructionsOf(approval: FleetApproval): string | null {
  const value = (approval.input as { instructions?: unknown } | null)?.instructions;
  return typeof value === "string" && value.trim() ? value : null;
}

/** Calls the flagship deferred for the owner (runtime setting fleet_deferred_approvals). Renders nothing when none are open. */
export function FleetApprovals({ fleetId, tasks, pollMs }: Props) {
  const copy = useFleetCopy();
  const queryClient = useQueryClient();
  const approvals = useQuery({
    queryKey: fleetKeys.approvals(fleetId),
    queryFn: () => listFleetApprovals(fleetId),
    refetchInterval: pollMs,
  });
  const decide = useMutation({
    mutationFn: ({ id, status }: { id: string; status: "approved" | "rejected" }) => decideFleetApproval(fleetId, id, status),
    onSuccess: ({ approval }) => {
      toast.success(approval.status === "approved" ? copy.deferredApproved : copy.deferredRejected);
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : copy.actionFailed),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: fleetKeys.approvals(fleetId) });
      void queryClient.invalidateQueries({ queryKey: fleetKeys.detail(fleetId) });
    },
  });

  const open = (approvals.data?.approvals ?? []).filter((item) => item.status === "pending" || item.status === "approved");
  if (!open.length) return null;
  const taskById = new Map(tasks.map((task) => [task.id, task]));

  return (
    <section aria-labelledby="fleet-approvals-title" className="rounded-lg border border-hue-gold/40 bg-hue-gold/5 p-3">
      <h2 id="fleet-approvals-title" className="mb-2 flex items-center gap-2 text-sm font-medium">
        <Hourglass className="size-4 text-hue-gold" aria-hidden />
        {copy.deferredTitle}
      </h2>
      <ul className="space-y-2">
        {open.map((approval) => {
          const task = approval.taskId ? taskById.get(approval.taskId) : undefined;
          const instructions = instructionsOf(approval);
          const busy = decide.isPending && decide.variables?.id === approval.id;
          return (
            <li key={approval.id} className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-border/70 bg-card px-3 py-2">
              <div className="min-w-[14rem] flex-1 space-y-0.5">
                <p className="text-sm font-medium">
                  {copy.deferredTools[approval.tool] ?? approval.tool}
                  {task ? <span className="ml-2 font-normal text-muted-foreground">{copy.deferredTask(task.seq, task.description)}</span> : null}
                </p>
                {instructions ? <p className="line-clamp-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">{instructions}</p> : null}
              </div>
              {approval.status === "approved" ? (
                <span role="status" className="text-xs text-muted-foreground">{copy.deferredQueued}</span>
              ) : (
                <div className="flex shrink-0 gap-2">
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => decide.mutate({ id: approval.id, status: "rejected" })}>
                    {copy.deferredReject}
                  </Button>
                  <Button size="sm" disabled={busy} onClick={() => decide.mutate({ id: approval.id, status: "approved" })}>
                    {copy.deferredApprove}
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
