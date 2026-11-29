"use client";

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { Check, ChevronDown, Copy, FolderOpen, GitBranch, MessagesSquare, SquareTerminal, Terminal } from "lucide-react";

import { AdapterSelect, ADAPTER_DISCOVERY_QUERY_KEY } from "@/components/adapter-select";
import { CliBrandChip } from "@/components/cli-brand-chip";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useLanguage } from "@/hooks/use-language";
import {
  createSession,
  discoverAdapters,
  getProjectWorkspaceConfig,
  listTerminalShells,
  type RuntimeAdapterId,
  type Session,
  type TerminalShell,
} from "@/lib/api";
import { useOrderedAdapters } from "@/lib/adapter-order";
import { ACP_AGENTS_QUERY_KEY, createAcpSession, listAcpAgents } from "@/lib/acp-api";
import { useAcpCopy } from "@/components/acp/acp-copy";
import { cn } from "@/lib/utils";
import {
  defaultTerminalShellForPlatform,
  pickAvailableShell,
  platformShellOrder,
} from "@/lib/terminal-shells";

type LaunchMode = "cli" | "terminal";
/** How a CLI session is driven: its native TUI, or a structured ACP chat. */
type LaunchInterface = "terminal" | "chat";
const INTERFACE_PREF_KEY = "forgebadger.launch.interface";

export interface LaunchableProjectOption {
  id: string;
  name: string;
  path?: string | null;
}

interface SessionLaunchDialogProps {
  projectId?: string;
  projectName?: string;
  projects?: readonly LaunchableProjectOption[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (session: Session) => void;
  /** Called with the new ACP conversation id; defaults to opening it. */
  onAcpCreated?: (sessionId: string) => void;
  initialAdapter?: RuntimeAdapterId;
}

const isWindowsPlatform = () =>
  typeof navigator !== "undefined" && navigator.platform?.startsWith("Win");

const TERMINAL_SHELLS_QUERY_KEY = ["terminal-shell-availability"] as const;

interface ShellOption {
  value: TerminalShell;
  label: string;
  disabled?: boolean;
}

export function SessionLaunchDialog({
  projectId,
  projectName,
  projects,
  open,
  onOpenChange,
  onCreated,
  onAcpCreated,
  initialAdapter,
}: SessionLaunchDialogProps) {
  const { t } = useLanguage();
  const c = useAcpCopy();
  const router = useRouter();
  const [launchInterface, setLaunchInterface] = useState<LaunchInterface>("terminal");
  const [firstPrompt, setFirstPrompt] = useState("");
  const [copiedHint, setCopiedHint] = useState(false);
  const [mode, setMode] = useState<LaunchMode>("cli");
  const [selectedProjectId, setSelectedProjectId] = useState<string>(projectId ?? projects?.[0]?.id ?? "");
  const [adapter, setAdapter] = useState<RuntimeAdapterId | "">(initialAdapter ?? "");
  const [workspaceMode, setWorkspaceMode] = useState<"project" | "worktree">("project");
  const [runSetup, setRunSetup] = useState(false);
  const [shell, setShell] = useState<TerminalShell>(() =>
    defaultTerminalShellForPlatform(isWindowsPlatform())
  );
  const effectiveProjectId = projectId ?? selectedProjectId;
  const resolvedProjectName = useMemo(
    () => projectName ?? projects?.find((entry) => entry.id === effectiveProjectId)?.name,
    [effectiveProjectId, projectName, projects]
  );

  useEffect(() => {
    if (!open) return;
    if (projectId) {
      setSelectedProjectId(projectId);
      return;
    }
    if (projects && projects.length > 0 && !projects.some((entry) => entry.id === selectedProjectId)) {
      setSelectedProjectId(projects[0]!.id);
    }
  }, [open, projectId, projects, selectedProjectId]);
  const discoveryQuery = useQuery({ queryKey: ADAPTER_DISCOVERY_QUERY_KEY, queryFn: discoverAdapters, enabled: open });
  const acpAgentsQuery = useQuery({ queryKey: ACP_AGENTS_QUERY_KEY, queryFn: listAcpAgents, enabled: open, staleTime: 30_000 });

  useEffect(() => {
    if (!open) return;
    setFirstPrompt("");
    const saved = window.localStorage.getItem(INTERFACE_PREF_KEY);
    if (saved === "chat" || saved === "terminal") setLaunchInterface(saved);
  }, [open]);
  const chooseInterface = (next: LaunchInterface) => {
    setLaunchInterface(next);
    window.localStorage.setItem(INTERFACE_PREF_KEY, next);
  };
  const workspaceQuery = useQuery({
    queryKey: ["project-workspace-config", effectiveProjectId],
    queryFn: () => getProjectWorkspaceConfig(effectiveProjectId),
    enabled: open && Boolean(effectiveProjectId),
    retry: false,
  });
  // Probe which shells are actually installed so the default can fall back
  // (e.g. Windows without PowerShell 7 → Windows PowerShell 5.1) and missing
  // options can be greyed out. A failed probe just keeps the static default.
  const shellAvailability = useQuery({ queryKey: TERMINAL_SHELLS_QUERY_KEY, queryFn: listTerminalShells, enabled: open });
  const isWindows = shellAvailability.data
    ? shellAvailability.data.platform === "win32"
    : isWindowsPlatform();
  const shellOrder = useMemo(() => platformShellOrder(isWindows), [isWindows]);

  useEffect(() => {
    if (!open) return;
    const data = shellAvailability.data;
    const installed = data
      ? data.shells.filter((entry) => entry.available).map((entry) => entry.shell)
      : null;
    setShell((current) => pickAvailableShell(current, shellOrder, installed));
  }, [open, shellAvailability.data, shellOrder]);

  // Offer shells for the Gateway host, including when it runs inside WSL.
  // Only offer shells that can plausibly exist on this platform — zsh/bash
  // never show up on Windows, pwsh/cmd never on POSIX. The availability probe
  // below additionally greys out platform-plausible shells that are missing.
  const shellOptions = useMemo<ShellOption[]>(() => {
    const base: ShellOption[] = isWindows
      ? [
          { value: "pwsh", label: "pwsh (PowerShell 7+)" },
          { value: "powershell", label: "powershell (Windows PowerShell 5.1)" },
          { value: "cmd", label: "cmd.exe" }
        ]
      : [
          { value: "sh", label: t("projects.terminalShellSystem") },
          { value: "bash", label: "bash" },
          { value: "zsh", label: "zsh" }
        ];
    const probe = shellAvailability.data;
    return base.map((option) => {
      const missing = probe !== undefined &&
        !probe.shells.some((entry) => entry.shell === option.value && entry.available);
      return missing
        ? { ...option, label: option.label + t("projects.terminalShellNotInstalled"), disabled: true }
        : option;
    });
  }, [isWindows, t, shellAvailability.data]);

  const launchableAdapters = useMemo(
    () => (discoveryQuery.data?.adapters ?? []).filter((entry) => entry.available && entry.launchEnabled && entry.runtimeModes.includes("terminal")),
    [discoveryQuery.data?.adapters]
  );
  const orderedLaunchableAdapters = useOrderedAdapters(launchableAdapters);

  useEffect(() => {
    if (!open) return;
    const next = initialAdapter && orderedLaunchableAdapters.some((entry) => entry.id === initialAdapter)
      ? initialAdapter
      : orderedLaunchableAdapters[0]?.id as RuntimeAdapterId | undefined;
    if (next) setAdapter(next);
  }, [initialAdapter, orderedLaunchableAdapters, open]);

  useEffect(() => {
    if (!open) return;
    setWorkspaceMode("project");
    setRunSetup(false);
  }, [open, effectiveProjectId]);

  const worktreeSupported = Boolean(workspaceQuery.data?.worktreeSupported);
  const workspaceConfig = workspaceQuery.data?.config ?? null;

  const acpAgent = (acpAgentsQuery.data ?? []).find((agent) => agent.id === adapter);
  const chatSelected = mode === "cli" && launchInterface === "chat";
  const chatReady = Boolean(acpAgent?.available);
  const adapterLabel = acpAgent?.label ?? (adapter || "CLI");

  const createMutation = useMutation({
    mutationFn: async (): Promise<{ kind: "pty"; session: Session } | { kind: "acp"; id: string }> => {
      if (!effectiveProjectId) {
        throw new Error("No project selected");
      }
      if (chatSelected) {
        if (!adapter) throw new Error("No CLI selected");
        const created = await createAcpSession({
          projectId: effectiveProjectId,
          agentId: adapter,
          ...(workspaceMode === "worktree" && worktreeSupported ? { workspaceMode: "worktree" as const } : {}),
          ...(firstPrompt.trim() ? { prompt: firstPrompt.trim() } : {}),
        });
        return { kind: "acp", id: created.id };
      }
      const worktreeFields =
        workspaceMode === "worktree" && worktreeSupported
          ? {
              workspaceMode: "worktree" as const,
              ...(runSetup && workspaceConfig?.setupCommand ? { runSetup: true } : {}),
            }
          : {};
      const result = mode === "terminal"
        ? await createSession({ projectId: effectiveProjectId, aiTool: "terminal", shell, ...worktreeFields })
        : adapter
          ? await createSession({ projectId: effectiveProjectId, aiTool: adapter, ...worktreeFields })
          : null;
      if (!result) throw new Error("No CLI selected");
      return { kind: "pty", session: result.session };
    },
    onSuccess: (result) => {
      onOpenChange(false);
      if (result.kind === "pty") {
        onCreated(result.session);
      } else if (onAcpCreated) {
        onAcpCreated(result.id);
      } else {
        router.push(`/sessions/acp/${encodeURIComponent(result.id)}`);
      }
    },
  });

  const loading = discoveryQuery.isLoading;
  const error = discoveryQuery.error ?? createMutation.error;
  const cliDisabled = loading || launchableAdapters.length === 0;
  const showProjectPicker = !projectId && Boolean(projects && projects.length > 0);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle>{t("projects.newSession")}</DialogTitle>
            {!showProjectPicker && resolvedProjectName ? (
              <span className="inline-flex max-w-60 items-center gap-1.5 truncate rounded-full border border-border/70 bg-muted/40 px-2.5 py-0.5 text-xs font-normal text-muted-foreground">
                <FolderOpen className="size-3 shrink-0" aria-hidden="true" />
                <span className="truncate">{resolvedProjectName}</span>
              </span>
            ) : null}
          </div>
          <DialogDescription>
            {mode === "terminal" ? t("projects.launchTerminalDescription") : t("projects.launchSessionDescription")}
          </DialogDescription>
        </DialogHeader>
        {loading ? <p className="py-6 text-center text-sm text-muted-foreground">{t("common.loading")}</p> : (
          <div className="space-y-4">
            {showProjectPicker && projects ? (
              <div className="space-y-2">
                <Label htmlFor="launch-project">{t("sessions.project")}</Label>
                <Select value={effectiveProjectId} onValueChange={setSelectedProjectId}>
                  <SelectTrigger id="launch-project" aria-label={t("sessions.project")} className="h-10 w-full">
                    <SelectValue placeholder={t("sessions.chooseProjectTitle")} />
                  </SelectTrigger>
                  <SelectContent>
                    {projects.map((project) => (
                      <SelectItem key={project.id} value={project.id}>
                        <span className="flex min-w-0 items-center gap-2">
                          <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                          <span className="truncate font-medium">{project.name}</span>
                          {project.path ? (
                            <span className="hidden max-w-52 truncate font-mono text-xs text-muted-foreground sm:inline">
                              {project.path}
                            </span>
                          ) : null}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            <div role="group" aria-label={t("projects.newSession")} className="grid grid-cols-2 gap-1 rounded-lg border border-border/70 bg-muted/40 p-1">
              <button
                type="button"
                aria-pressed={mode === "cli"}
                className="rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground transition-[background-color,color,box-shadow] hover:text-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                onClick={() => setMode("cli")}
              >
                {t("common.aiTool")}
              </button>
              <button
                type="button"
                aria-pressed={mode === "terminal"}
                className="rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground transition-[background-color,color,box-shadow] hover:text-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                onClick={() => setMode("terminal")}
              >
                {t("projects.launchTerminalTab")}
              </button>
            </div>
            {mode === "cli" ? (
              <>
                <div className="space-y-2">
                  <Label htmlFor="launch-adapter">{t("common.aiTool")}</Label>
                  <AdapterSelect
                    id="launch-adapter"
                    showMissing={false}
                    ariaLabel={t("common.aiTool")}
                    className="h-10 w-full"
                    value={adapter}
                    onValueChange={setAdapter}
                    placeholder={t("common.loading")}
                  />
                </div>
                <div className="space-y-2">
                  <Label>{c.modeLabel}</Label>
                  <div role="radiogroup" aria-label={c.modeLabel} className="grid grid-cols-2 gap-2">
                    {([
                      { value: "terminal", icon: SquareTerminal, title: c.modeTerminal, hint: c.modeTerminalHint },
                      { value: "chat", icon: MessagesSquare, title: c.modeChat, hint: c.modeChatHint },
                    ] as const).map((option) => {
                      const selected = launchInterface === option.value;
                      const unsupported = option.value === "chat" && acpAgent?.support === "unsupported";
                      return (
                        <button
                          key={option.value}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          disabled={unsupported}
                          onClick={() => chooseInterface(option.value)}
                          className={cn(
                            "forgebadger-motion-surface relative flex flex-col items-start gap-1 rounded-lg border px-3 py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-45",
                            selected
                              ? "border-brand/55 bg-brand/[0.06] shadow-xs"
                              : "border-border/70 bg-muted/20 hover:border-border hover:bg-muted/40",
                          )}
                        >
                          <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                            <option.icon className={cn("size-4", selected ? "text-brand" : "text-muted-foreground")} aria-hidden="true" />
                            {option.title}
                          </span>
                          <span className="text-[11px] leading-snug text-muted-foreground">{option.hint}</span>
                          {selected ? (
                            <span className="absolute top-2 right-2 flex size-4 items-center justify-center rounded-full bg-brand text-brand-foreground">
                              <Check className="size-2.5" aria-hidden="true" />
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                  {launchInterface === "chat" && acpAgent && !chatReady ? (
                    <div className="space-y-1.5 rounded-md border border-warning/35 bg-warning/[0.06] px-3 py-2 text-xs text-muted-foreground">
                      {acpAgent.support === "unsupported" ? (
                        <p>{acpAgent.unsupportedReason ?? c.fmt("chatUnsupported", { cli: adapterLabel })}</p>
                      ) : acpAgent.installHint ? (
                        <>
                          <p>{c.fmt("chatNeedsBridge", { cli: adapterLabel })}</p>
                          <div className="flex items-center gap-1.5">
                            <code className="min-w-0 flex-1 truncate rounded bg-background/80 px-2 py-1 font-mono text-[11px] text-foreground">
                              {acpAgent.installHint}
                            </code>
                            <button
                              type="button"
                              onClick={() => {
                                void navigator.clipboard?.writeText(acpAgent.installHint ?? "").then(() => {
                                  setCopiedHint(true);
                                  window.setTimeout(() => setCopiedHint(false), 1400);
                                });
                              }}
                              className="inline-flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-[11px] text-brand hover:bg-brand/10"
                            >
                              {copiedHint ? <Check className="size-3" /> : <Copy className="size-3" />}
                              {copiedHint ? c.copied : c.copy}
                            </button>
                          </div>
                        </>
                      ) : (
                        <p>{c.fmt("chatNotInstalled", { command: [acpAgent.command, ...acpAgent.args].join(" ") })}</p>
                      )}
                    </div>
                  ) : null}
                </div>
                {launchInterface === "chat" && chatReady ? (
                  <div className="space-y-2">
                    <Label htmlFor="launch-first-prompt">
                      {c.firstPromptLabel} <span className="font-normal text-muted-foreground">· {c.optional}</span>
                    </Label>
                    <textarea
                      id="launch-first-prompt"
                      rows={3}
                      value={firstPrompt}
                      onChange={(event) => setFirstPrompt(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !createMutation.isPending) {
                          event.preventDefault();
                          createMutation.mutate();
                        }
                      }}
                      placeholder={c.firstPromptPlaceholder}
                      className="block w-full resize-none rounded-md border border-input bg-control px-3 py-2 text-sm shadow-xs outline-none placeholder:text-muted-foreground/70 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    />
                  </div>
                ) : (
                  <div className="flex items-center gap-2 rounded-md border border-border/70 bg-muted/25 px-3 py-2 text-xs text-muted-foreground">
                    <CliBrandChip aiTool={adapter} />
                    <span className="min-w-0 flex-1">{t("projects.hostEnvironmentHint")}</span>
                  </div>
                )}
              </>
            ) : (
              <div className="space-y-2">
                <Label htmlFor="launch-shell">{t("projects.terminalShell")}</Label>
                <div className="relative">
                  <Terminal className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                  <select
                    id="launch-shell"
                    className="h-10 w-full appearance-none rounded-md border border-input bg-control pl-9 pr-9 text-sm text-foreground shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-control dark:hover:bg-control-hover"
                    value={shell}
                    onChange={(e) => setShell(e.target.value as TerminalShell)}
                  >
                    {shellOptions.map((option) => (
                      <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground opacity-60" aria-hidden="true" />
                </div>
              </div>
            )}
            <div className="space-y-2">
              <Label>{t("sessions.workspaceModeLabel")}</Label>
              <div
                role="group"
                aria-label={t("sessions.workspaceModeLabel")}
                className="grid grid-cols-2 gap-1 rounded-lg border border-border/70 bg-muted/40 p-1"
              >
                <button
                  type="button"
                  aria-pressed={workspaceMode === "project"}
                  className="rounded-md px-3 py-1.5 text-xs font-medium text-muted-foreground transition-[background-color,color,box-shadow] hover:text-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                  onClick={() => setWorkspaceMode("project")}
                >
                  {t("sessions.workspaceModeProject")}
                </button>
                <button
                  type="button"
                  aria-pressed={workspaceMode === "worktree"}
                  disabled={!worktreeSupported}
                  title={!worktreeSupported ? workspaceQuery.data?.unsupportedReason : undefined}
                  className="inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium text-muted-foreground transition-[background-color,color,box-shadow] hover:text-foreground disabled:cursor-not-allowed disabled:opacity-45 aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                  onClick={() => {
                    if (worktreeSupported) setWorkspaceMode("worktree");
                  }}
                >
                  <GitBranch className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>{t("sessions.workspaceModeWorktree")}</span>
                </button>
              </div>
              {workspaceMode === "worktree" && worktreeSupported ? (
                <div className="space-y-2 rounded-md border border-border/70 bg-muted/25 px-3 py-2 text-xs text-muted-foreground">
                  <p>{t("sessions.workspaceWorktreeHint")}</p>
                  {workspaceQuery.data?.configPresent && workspaceQuery.data.configError ? (
                    <p className="text-destructive">
                      {t("sessions.workspaceConfigError").replace("{error}", workspaceQuery.data.configError)}
                    </p>
                  ) : workspaceConfig ? (
                    <>
                      <p>
                        {t("sessions.workspaceConfigDetected")
                          .replace("{shared}", String(workspaceConfig.sharedPaths?.length ?? 0))
                          .replace("{copied}", String(workspaceConfig.copyPaths?.length ?? 0))}
                      </p>
                      {workspaceConfig.setupCommand && !chatSelected ? (
                        <label className="flex cursor-pointer items-center gap-2 text-foreground">
                          <input
                            type="checkbox"
                            className="size-3.5 rounded border-input accent-primary"
                            checked={runSetup}
                            onChange={(event) => setRunSetup(event.target.checked)}
                          />
                          <span>{t("sessions.workspaceRunSetup")}</span>
                          <code className="truncate rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
                            {workspaceConfig.setupCommand}
                          </code>
                        </label>
                      ) : null}
                    </>
                  ) : null}
                </div>
              ) : !worktreeSupported && workspaceQuery.data?.unsupportedReason ? (
                <p className="text-[11px] text-muted-foreground">{workspaceQuery.data.unsupportedReason}</p>
              ) : null}
            </div>
          </div>
        )}
        {error instanceof Error ? <p className="text-sm text-destructive">{error.message}</p> : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
          <Button
            type="button"
            variant="brand"
            disabled={!effectiveProjectId || loading || (mode === "cli" && cliDisabled) || (chatSelected && !chatReady) ||
              (mode === "terminal" && (shellAvailability.isLoading ||
                !shellOptions.some((option) => option.value === shell && !option.disabled))) || createMutation.isPending}
            onClick={() => createMutation.mutate()}
          >
            {createMutation.isPending
              ? chatSelected ? c.starting : t("projects.creating")
              : chatSelected ? c.startChat : t("projects.newSession")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
