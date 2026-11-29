"use client";

import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { UserPlus } from "lucide-react";

import { ADAPTER_DISCOVERY_QUERY_KEY } from "@/components/adapter-select";
import { runtimeSettingsQueryKey } from "@/components/settings/InstanceRuntimeSettings";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import {
  discoverAdapters,
  getRuntimeSettings,
  isAdapterLaunchable,
  runtimeSettingsValue,
  updateRuntimeSettings,
  type AdapterDiscovery,
  type CopilotTeamAdapter,
  type CopilotTeamRoster,
} from "@/lib/api";
import type { FleetTeam } from "@/lib/fleet-api";
import { fleetKeys } from "@/lib/fleet-api";
import { toast } from "@/lib/toast";
import { useFleetCopy } from "./fleet-copy";

const MAX_MEMBERS = 12;
const EMPTY_ROSTER: CopilotTeamRoster = { maxParallelWriters: 3, members: [] };

/**
 * The roster after one-click setup: every installed CLI the Gateway can drive
 * becomes an enabled writer (and reviewer, for cross-CLI review). An existing
 * member of that CLI is enabled and given the writer role instead of a copy.
 * Returns the names added, or none when there is nothing to add.
 */
export function planTeamSetup(
  roster: CopilotTeamRoster,
  adapters: readonly AdapterDiscovery[],
  support: Partial<Record<CopilotTeamAdapter, boolean>> | undefined,
): { roster: CopilotTeamRoster; added: string[] } {
  const drivable = adapters.filter((adapter) => isAdapterLaunchable(adapter) && support?.[adapter.id] === true);
  const members = [...roster.members];
  const added: string[] = [];
  for (const adapter of drivable) {
    const index = members.findIndex((member) => member.adapter === adapter.id);
    if (index >= 0) {
      const member = members[index]!;
      if (member.enabled && member.roles.includes("writer")) continue;
      members[index] = { ...member, enabled: true, roles: member.roles.includes("writer") ? member.roles : [...member.roles, "writer"] };
      added.push(member.name);
      continue;
    }
    if (members.length >= MAX_MEMBERS) break;
    const taken = new Set(members.map((member) => member.id));
    let id = `${adapter.id}-writer`;
    for (let n = 2; taken.has(id); n += 1) id = `${adapter.id}-writer-${n}`;
    members.push({ id, name: adapter.label, title: "", description: "", adapter: adapter.id, roles: ["writer", "reviewer"], enabled: true });
    added.push(adapter.label);
  }
  return { roster: { ...roster, members }, added };
}

/** Shown on a fleet whose roster has no writer: nothing can be dispatched until one exists. */
export function FleetTeamSetup({ fleetId, team }: { fleetId: string; team: FleetTeam }) {
  return team.members.some((member) => member.roles.includes("writer")) ? null : <SetupBanner fleetId={fleetId} />;
}

function SetupBanner({ fleetId }: { fleetId: string }) {
  const copy = useFleetCopy();
  const { user } = useAuth();
  return (
    <section role="status" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-md border border-hue-gold/40 bg-hue-gold/10 px-3 py-2">
      <p className="min-w-0 text-sm">
        <span className="font-medium">{copy.teamSetupTitle}</span>{" "}
        <span className="text-muted-foreground">{copy.teamSetupBody}</span>
      </p>
      {user?.role === "admin" ? <AdminSetup fleetId={fleetId} /> : <p className="text-xs text-muted-foreground">{copy.teamSetupAskAdmin}</p>}
    </section>
  );
}

function AdminSetup({ fleetId }: { fleetId: string }) {
  const copy = useFleetCopy();
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: runtimeSettingsQueryKey, queryFn: getRuntimeSettings });
  const adapters = useQuery({ queryKey: ADAPTER_DISCOVERY_QUERY_KEY, queryFn: discoverAdapters });
  const roster = settings.data ? runtimeSettingsValue<CopilotTeamRoster>(settings.data, "copilot_team") ?? EMPTY_ROSTER : undefined;
  const plan = roster && adapters.data
    ? planTeamSetup(roster, adapters.data.adapters, settings.data?.capabilities?.programmaticDispatch)
    : undefined;
  const save = useMutation({
    mutationFn: (next: CopilotTeamRoster) => updateRuntimeSettings({ copilot_team: next }),
    onSuccess: (state) => {
      queryClient.setQueryData(runtimeSettingsQueryKey, state);
      void queryClient.invalidateQueries({ queryKey: fleetKeys.team(fleetId) });
      toast.success(copy.teamSetupAdded);
    },
    onError: () => toast.error(copy.teamSetupFailed),
  });
  const settingsLink = (
    <Button asChild size="sm" variant="outline">
      <Link href="/copilot/settings#copilot-team">{copy.teamSetupSettings}</Link>
    </Button>
  );
  if (!plan) return settingsLink;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {plan.added.length > 0 && !settings.data?.readonly ? (
        <Button size="sm" disabled={save.isPending} onClick={() => save.mutate(plan.roster)}>
          <UserPlus className="size-4" />{copy.teamSetupAdd(plan.added)}
        </Button>
      ) : plan.added.length === 0 ? (
        <p className="text-xs text-muted-foreground">{copy.teamSetupNoCli}</p>
      ) : null}
      {settingsLink}
    </div>
  );
}
