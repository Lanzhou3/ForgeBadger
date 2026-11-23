"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ShieldCheck } from "lucide-react";
import { toast } from "@/lib/toast";

import { AdapterSelect, ADAPTER_DISCOVERY_QUERY_KEY, chooseDefaultAdapter, isAdapterSelectable } from "@/components/adapter-select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { useLanguage } from "@/hooks/use-language";
import {
  applyCliConfigToAdapter,
  discoverAdapters,
  getClaudeRoute,
  isAdapterLaunchable,
  previewCliConfigApply,
  setClaudeRoute,
  type AdapterDiscovery,
  type ClaudeModelSlot,
  type CodexReasoningEffort,
  type KimiPermissionMode,
  type ModelProfile,
  type ProviderCredentialSummary,
  type ProviderProfile,
  type ProviderSupportedAdapter,
} from "@/lib/api";
import { cn } from "@/lib/utils";
import { credentialDisplayName } from "./shared";

const CLAUDE_PRIMARY_SLOTS: Array<{ slot: ClaudeModelSlot; label: string }> = [
  { slot: "opus", label: "Opus" },
  { slot: "sonnet", label: "Sonnet" },
  { slot: "haiku", label: "Haiku" },
];

const CLAUDE_ADVANCED_SLOTS: Array<{ slot: ClaudeModelSlot; label: string }> = [
  { slot: "fable", label: "Fable" },
  { slot: "subagent", label: "Subagent" },
];

const CODEX_REASONING_EFFORTS: CodexReasoningEffort[] = ["minimal", "low", "medium", "high"];
const KIMI_PERMISSION_MODES: KimiPermissionMode[] = ["manual", "yolo", "auto"];
const EMPTY_ADAPTERS: AdapterDiscovery[] = [];

interface ApplyToCliDialogProps {
  provider: ProviderProfile;
  models: ModelProfile[];
  credentials: ProviderCredentialSummary[];
  open: boolean;
  /** Preselected CLI when opened from a CLI status cell. */
  initialAdapter?: string;
  onOpenChange: (open: boolean) => void;
}

export function ApplyToCliDialog({ provider, models, credentials, open, initialAdapter, onOpenChange }: ApplyToCliDialogProps) {
  const { t } = useLanguage();
  const queryClient = useQueryClient();
  const targets = useMemo(() => [...provider.supportedAdapters], [provider.supportedAdapters]);
  const activeModels = useMemo(() => models.filter((model) => model.status === "active"), [models]);
  const activeCredentials = useMemo(() => credentials.filter((credential) => credential.status === "active"), [credentials]);
  const defaultModel = activeModels.find((model) => model.isDefault) ?? activeModels[0];

  const [adapter, setAdapter] = useState<ProviderSupportedAdapter | "">(targets[0] ?? "");
  // Providers with only an OpenAI endpoint cannot speak the Anthropic protocol
  // directly, so Claude Code must connect through the Gateway route. Providers
  // with an Anthropic endpoint (apiFormat "anthropic" or an explicit
  // anthropicBaseUrl) can connect directly, but may optionally be routed for
  // the Gateway's retry/compatibility layer.
  const routeRequired = adapter === "claude" && !provider.anthropicBaseUrl && provider.apiFormat !== "anthropic";
  const routeOptionalSupported = adapter === "claude" && !routeRequired
    && (provider.apiFormat === "anthropic" || Boolean(provider.anthropicBaseUrl));
  const routeSupported = routeRequired && (provider.apiFormat === "openai-responses" || provider.apiFormat === "openai-compatible");
  const routeUnsupported = routeRequired && !routeSupported;
  const [routeOptional, setRouteOptional] = useState(false);
  const routeEffective = routeRequired || (routeOptionalSupported && routeOptional);
  const routeQuery = useQuery({
    queryKey: ["claude-route"],
    queryFn: getClaudeRoute,
    enabled: open && (routeRequired || routeOptionalSupported),
    retry: false,
    staleTime: 30_000,
  });
  const routeEnabled = routeQuery.data?.enabled === true;

  const [modelProfileId, setModelProfileId] = useState("");
  const [credentialId, setCredentialId] = useState("");
  const [modelMapping, setModelMapping] = useState<Partial<Record<ClaudeModelSlot, string>>>({});
  const [reasoningEffort, setReasoningEffort] = useState<CodexReasoningEffort | "">("");
  const [permissionMode, setPermissionMode] = useState<KimiPermissionMode | "">("");
  const adaptersQuery = useQuery({
    queryKey: ADAPTER_DISCOVERY_QUERY_KEY,
    queryFn: discoverAdapters,
    enabled: open,
    staleTime: 30_000,
  });
  const detectedAdapters = useMemo(
    () => adaptersQuery.data?.adapters ?? EMPTY_ADAPTERS,
    [adaptersQuery.data]
  );
  // Selected adapter's live detection. Unknown (discovery still loading) is
  // optimistic, mirroring chooseDefaultAdapter's behavior; a known-missing
  // CLI blocks the apply even though the value was preset programmatically.
  const selectedDetection = useMemo(
    () => (adapter ? detectedAdapters.find((entry) => entry.id === adapter) : undefined),
    [adapter, detectedAdapters]
  );
  const selectedCliMissing = selectedDetection !== undefined && !isAdapterLaunchable(selectedDetection);

  const [advancedOpen, setAdvancedOpen] = useState(false);
  // Track the route requirement across renders so the open effect can default
  // the advanced section open when the banner carries a blocking decision.
  const routeRequiredRef = useRef(routeRequired);
  routeRequiredRef.current = routeRequired;

  useEffect(() => {
    if (!open) return;
    // An explicit entry point (CLI status cell) wins; otherwise default to a
    // locally installed, provider-supported CLI when possible, falling back to
    // the first supported CLI so the dialog still renders.
    const detected = new Map(detectedAdapters.map((adapter) => [adapter.id, adapter]));
    // The preset entry point (a CLI status cell) must pass the same
    // selectability check as the default path: preselecting an uninstalled
    // CLI otherwise leaves a disabled dropdown value the user can confirm
    // without ever opening the menu.
    const preset = initialAdapter && targets.includes(initialAdapter as ProviderSupportedAdapter)
      ? (initialAdapter as ProviderSupportedAdapter)
      : undefined;
    const presetDetected = preset ? detected.get(preset) : undefined;
    const usablePreset =
      preset && (presetDetected ? isAdapterSelectable(presetDetected, targets) : true) ? preset : undefined;
    const fallback = usablePreset ?? chooseDefaultAdapter(detectedAdapters, targets) ?? targets[0] ?? "";
    setAdapter((current) =>
      current !== "" && !usablePreset && targets.includes(current) && (detected.get(current) ? isAdapterSelectable(detected.get(current)!, targets) : true)
        ? current
        : fallback
    );
    setModelProfileId(defaultModel?.id ?? "");
    setCredentialId(activeCredentials[0]?.id ?? "");
    setModelMapping({});
    setReasoningEffort("");
    setPermissionMode("");
    setRouteOptional(false);
    setAdvancedOpen(routeRequiredRef.current);
    setPreviewExpanded(false);
  }, [open, targets, defaultModel?.id, activeCredentials, detectedAdapters, initialAdapter]);

  const agyNativeOauth = adapter === "agy" && provider.authType === "oauth";
  const previewInput = useMemo(
    () => {
      const mapping = Object.fromEntries(
        Object.entries(modelMapping).filter(([, value]) => Boolean(value))
      ) as Partial<Record<ClaudeModelSlot, string>>;
      return {
        providerProfileId: provider.id,
        // OpenCode apply is additive and carries no single model selection.
        ...(adapter !== "opencode" && modelProfileId ? { modelProfileId } : {}),
        ...(!agyNativeOauth && credentialId ? { credentialId } : {}),
        ...(adapter === "claude" && Object.keys(mapping).length > 0 ? { modelMapping: mapping } : {}),
        ...(adapter === "codex" && reasoningEffort ? { reasoningEffort } : {}),
        ...(adapter === "kimi" && permissionMode ? { permissionMode } : {}),
        // Preview the routed document (Gateway URL + masked token) so the diff
        // matches what "enable route and apply" will write.
        ...(routeEffective ? { routeThroughGateway: true } : {}),
      };
    },
    [adapter, agyNativeOauth, credentialId, modelMapping, modelProfileId, permissionMode, routeEffective, provider.id, reasoningEffort]
  );

  // The change summary is pulled lazily: only while the section is expanded,
  // debounced so rapid selection changes do not spam preview requests.
  const [previewExpanded, setPreviewExpanded] = useState(false);
  const [debouncedPreviewInput, setDebouncedPreviewInput] = useState(previewInput);
  useEffect(() => {
    if (!previewExpanded) return;
    const timer = setTimeout(() => setDebouncedPreviewInput(previewInput), 400);
    return () => clearTimeout(timer);
  }, [previewInput, previewExpanded]);

  const previewQuery = useQuery({
    queryKey: ["cli-config-apply-preview", adapter, debouncedPreviewInput],
    queryFn: () => {
      if (adapter === "") throw new Error("No CLI selected");
      return previewCliConfigApply(adapter, debouncedPreviewInput);
    },
    // Gate on the debounce having caught up: expanding the summary must not
    // fire a request with the stale (pre-selection) input, and selection
    // changes pause the query until the 400ms debounce settles.
    enabled: open && previewExpanded && targets.length > 0 && debouncedPreviewInput === previewInput,
    retry: false,
    staleTime: 0,
  });

  const applyMutation = useMutation({
    mutationFn: async () => {
      if (!adapter) throw new Error("No CLI selected");
      // Defense in depth behind the disabled button: never fire an apply for
      // a CLI the live detection says is missing.
      const detection = detectedAdapters.find((entry) => entry.id === adapter);
      if (detection && !isAdapterLaunchable(detection)) throw new Error(t("models.applyToCliCliMissing"));
      // One-tap path: enable the route first, then apply through it.
      if (routeEffective && !routeEnabled) {
        await setClaudeRoute(true);
      }
      return applyCliConfigToAdapter(adapter, {
        ...previewInput,
        ...(routeEffective ? { routeThroughGateway: true } : {}),
      });
    },
    onSuccess: async (result) => {
      const targetPath = result.files?.[0]?.targetPath ?? "—";
      toast.success(t("models.applyToCliSuccess").replace("{targetPath}", targetPath));
      if (result.backupId) {
        toast.info(t("models.applyToCliRollbackHint"));
      }
      onOpenChange(false);
      await queryClient.invalidateQueries({ queryKey: ["cli-config"] });
      await queryClient.invalidateQueries({ queryKey: ["applied-providers"] });
      await queryClient.invalidateQueries({ queryKey: ["applied-provider"] });
      if (adapter === "claude") {
        await queryClient.invalidateQueries({ queryKey: ["claude-route"] });
      }
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : t("models.applyToCliFailed"));
    },
  });

  const preview = previewQuery.data;
  const previewFiles = preview?.files ?? [];
  // Machine-readable markers; the localized banners carry the UX and these
  // codes are filtered out of the generic warning list.
  const previewWarnings = preview?.warnings ?? [];
  const codexWireApiBlocked = previewWarnings.includes("CODEX_WIRE_API_UNSUPPORTED");
  const warnings = previewWarnings.filter(
    (warning) => warning !== "OPENAI_PROTOCOL_REQUIRES_ROUTE" && warning !== "CODEX_WIRE_API_UNSUPPORTED"
  );
  // PI apply writes every active model of the provider into models.json; the
  // single selection only pins the startup default (settings.json), so the
  // label must not read as "the only model that will be applied".
  const modelLabel = adapter === "pi" ? t("models.applyToCliDefaultModel") : t("projects.model");

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!applyMutation.isPending) onOpenChange(next); }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("models.applyToCli")}</DialogTitle>
          <DialogDescription>{t("models.applyToCliDescription")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 md:grid-cols-3">
          <div className="space-y-2">
            <Label htmlFor="apply-cli-adapter">{t("common.aiTool")}</Label>
            <AdapterSelect
              id="apply-cli-adapter"
              ariaLabel={t("common.aiTool")}
              className="h-9 w-full"
              value={adapter}
              onValueChange={setAdapter}
              supported={targets}
              placeholder={t("common.loading")}
            />
          </div>
          {adapter !== "opencode" && (
            <div className="space-y-2">
              <Label htmlFor="apply-cli-model">{modelLabel}</Label>
              <select
                id="apply-cli-model"
                aria-label={modelLabel}
                className="h-9 w-full rounded-md border bg-background px-3 text-sm"
                value={modelProfileId}
                onChange={(event) => setModelProfileId(event.target.value)}
              >
                {activeModels.length === 0 ? <option value="">{t("models.noModelsAvailable")}</option> : null}
                {activeModels.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
              </select>
              {adapter === "pi" && (
                <p className="text-xs text-muted-foreground">{t("models.applyToCliPiHint")}</p>
              )}
            </div>
          )}
          {!agyNativeOauth && (
            <div className="space-y-2">
              <Label htmlFor="apply-cli-credential">{t("models.credentials")}</Label>
              <select
                id="apply-cli-credential"
                aria-label={t("models.credentials")}
                className="h-9 w-full rounded-md border bg-background px-3 text-sm"
                value={credentialId}
                onChange={(event) => setCredentialId(event.target.value)}
              >
                <option value="">{t("models.applyToCliNoCredential")}</option>
                {activeCredentials.map((credential) => (
                  <option key={credential.id} value={credential.id}>{credentialDisplayName(credential, t("models.apiKey"))}</option>
                ))}
              </select>
            </div>
          )}
        </div>

        {adapter === "opencode" && (
          <p className="rounded-md border border-border/70 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
            {t("models.opencodeApplyHint")}
          </p>
        )}

        {(adapter === "claude" || adapter === "codex" || adapter === "kimi" || routeRequired) && (
          <div className="rounded-md border border-border/70">
            <button
              type="button"
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm font-medium"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((value) => !value)}
            >
              {t("models.applyAdvancedOptions")}
              <ChevronDown className={cn("size-4 text-muted-foreground transition-transform duration-200", advancedOpen && "rotate-180")} />
            </button>
            {advancedOpen && (
              <div className="space-y-3 border-t border-border/70 px-3 py-3">
                {adapter === "claude" && (
                  <div className="space-y-2">
                    <div className="space-y-0.5">
                      <span className="text-sm font-medium">{t("models.roleMapping")}</span>
                      <p className="text-xs text-muted-foreground">{t("models.roleMappingDescription")}</p>
                    </div>
                    <div className="grid gap-3 md:grid-cols-3">
                      {[...CLAUDE_PRIMARY_SLOTS, ...CLAUDE_ADVANCED_SLOTS].map(({ slot, label }) => (
                        <div key={slot} className="space-y-1">
                          <Label htmlFor={`apply-cli-slot-${slot}`} className="text-xs">{label}</Label>
                          <select
                            id={`apply-cli-slot-${slot}`}
                            aria-label={label}
                            className="h-9 w-full rounded-md border bg-background px-3 text-sm"
                            value={modelMapping[slot] ?? ""}
                            onChange={(event) =>
                              setModelMapping((current) => ({ ...current, [slot]: event.target.value }))
                            }
                          >
                            <option value="">{t("models.followPrimaryModel")}</option>
                            {activeModels.map((model) => (
                              <option key={model.id} value={model.id}>{model.name}</option>
                            ))}
                          </select>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {adapter === "codex" && (
                  <div className="space-y-2">
                    <Label htmlFor="apply-cli-effort">{t("models.reasoningEffort")}</Label>
                    <select
                      id="apply-cli-effort"
                      aria-label={t("models.reasoningEffort")}
                      className="h-9 w-full rounded-md border bg-background px-3 text-sm md:max-w-xs"
                      value={reasoningEffort}
                      onChange={(event) => setReasoningEffort(event.target.value as CodexReasoningEffort | "")}
                    >
                      <option value="">{t("models.reasoningEffortDefault")}</option>
                      {CODEX_REASONING_EFFORTS.map((effort) => (
                        <option key={effort} value={effort}>{effort}</option>
                      ))}
                    </select>
                  </div>
                )}

                {adapter === "kimi" && (
                  <div className="space-y-2">
                    <Label htmlFor="apply-cli-permission-mode">{t("models.kimiDefaultPermissionMode")}</Label>
                    <select
                      id="apply-cli-permission-mode"
                      aria-label={t("models.kimiDefaultPermissionMode")}
                      className="h-9 w-full rounded-md border bg-background px-3 text-sm md:max-w-xs"
                      value={permissionMode}
                      onChange={(event) => setPermissionMode(event.target.value as KimiPermissionMode | "")}
                    >
                      <option value="">{t("models.kimiPermissionKeepCurrent")}</option>
                      {KIMI_PERMISSION_MODES.map((mode) => (
                        <option key={mode} value={mode}>
                          {mode === "manual"
                            ? t("models.kimiPermissionManual")
                            : mode === "yolo"
                              ? t("models.kimiPermissionYolo")
                              : t("models.kimiPermissionAuto")}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {adapter === "claude" && routeOptionalSupported && (
                  <label className="flex items-start gap-2 rounded-md border border-border/70 px-3 py-2">
                    <Checkbox
                      id="apply-cli-route-optional"
                      aria-label={t("models.claudeRouteOptional")}
                      checked={routeOptional}
                      onCheckedChange={(value) => setRouteOptional(value === true)}
                      className="mt-0.5"
                    />
                    <span className="text-xs">
                      <span className="font-medium text-sm">{t("models.claudeRouteOptional")}</span>
                      <span className="block text-muted-foreground">{t("models.claudeRouteOptionalDescription")}</span>
                      {routeOptional && !routeEnabled && (
                        <span className="mt-1 block text-amber-700 dark:text-amber-300">{t("models.claudeRouteWillEnable")}</span>
                      )}
                    </span>
                  </label>
                )}

                {routeUnsupported && (
                  <p className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    {t("models.claudeRouteUnsupported")}
                  </p>
                )}
                {routeSupported && (
                  <div
                    className={
                      routeEnabled
                        ? "space-y-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs"
                        : "space-y-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs"
                    }
                  >
                    <p className={routeEnabled ? "font-medium text-emerald-700 dark:text-emerald-300" : "font-medium text-amber-700 dark:text-amber-300"}>
                      {routeEnabled
                        ? t("models.claudeRouteEnabledHint").replace("{gatewayUrl}", routeQuery.data?.gatewayUrl ?? "—")
                        : t("models.claudeRouteBanner")}
                    </p>
                    {!routeEnabled && (
                      <p className="text-muted-foreground">{t("models.claudeRouteBannerDescription")}</p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        <div className="rounded-md border border-border/70">
          <button
            type="button"
            className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm font-medium"
            aria-expanded={previewExpanded}
            onClick={() => setPreviewExpanded((value) => !value)}
          >
            {t("models.applyChangeSummary")}
            <ChevronDown className={cn("size-4 text-muted-foreground transition-transform duration-200", previewExpanded && "rotate-180")} />
          </button>
          {previewExpanded && (
            <div className="space-y-2 border-t border-border/70 px-3 py-3 text-xs">
              {previewQuery.isPending ? (
                <p className="text-muted-foreground">{t("common.loading")}</p>
              ) : previewQuery.error ? (
                <p className="text-destructive">{previewQuery.error instanceof Error ? previewQuery.error.message : t("models.applyPreviewFailed")}</p>
              ) : preview ? (
                <>
                  {codexWireApiBlocked && (
                    <p className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                      {t("models.codexWireApiBlocked")}
                    </p>
                  )}
                  {previewFiles.map((file) => (
                    <div key={file.targetPath} className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-muted-foreground">{t("models.applyTargetPath")}:</span>
                        <span className="break-all font-mono">{file.targetPath || "—"}</span>
                        <Badge variant="outline">{file.operation}</Badge>
                      </div>
                      {file.proposed ? (
                        <pre className="max-h-48 overflow-auto rounded-md border border-border/70 bg-background/60 p-2 font-mono whitespace-pre-wrap">{maskSecrets(file.proposed)}</pre>
                      ) : null}
                    </div>
                  ))}
                  {warnings.length > 0 ? (
                    <ul className="list-disc space-y-1 pl-5 text-amber-700 dark:text-amber-300">
                      {warnings.map((warning) => <li key={warning}>{maskSecrets(warning)}</li>)}
                    </ul>
                  ) : null}
                </>
              ) : null}
            </div>
          )}
        </div>

        {selectedCliMissing && (
          <p className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive" data-testid="apply-cli-missing">
            {t("models.applyToCliCliMissing")}
          </p>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" disabled={applyMutation.isPending} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            disabled={
              !adapter ||
              applyMutation.isPending ||
              routeUnsupported ||
              codexWireApiBlocked ||
              selectedCliMissing ||
              (routeEffective && routeQuery.isLoading)
            }
            onClick={() => applyMutation.mutate()}
          >
            <ShieldCheck className="size-4" />
            {applyMutation.isPending
              ? t("models.applyingToCli")
              : routeEnabled && routeEffective
                ? t("models.claudeRouteApply")
                : routeEffective
                  ? t("models.claudeRouteEnableAndApply")
                  : t("models.applyConfig")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Defensive masking: the preview should already be redacted server-side, but
// never echo token-looking values back to the UI if they slip through. Each
// pattern keeps a short recognizable prefix so the shape stays identifiable.
// Exported for unit tests; not part of the component's public API surface.
export function maskSecrets(text: string): string {
  return text
    .replace(/\b(sk-[A-Za-z0-9_-]{2})[A-Za-z0-9_-]+/g, "$1…")
    .replace(/((?:api[-_]?key|auth[-_]?token|token|secret)["'\s]*[:=]["'\s]*)([^\s,"']{4})[^\s,"']*/giu, "$1$2…")
    .replace(/(Bearer\s+)([A-Za-z0-9._-]{6})[A-Za-z0-9._-]+/giu, "$1$2…")
    .replace(/\b((?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{4})[A-Za-z0-9_]+/g, "$1…")
    .replace(/\b(github_pat_[A-Za-z0-9_]{4})[A-Za-z0-9_]+/g, "$1…")
    .replace(/\b(xox[baprs]-[A-Za-z0-9-]{4})[A-Za-z0-9-]+/giu, "$1…")
    .replace(/\b((?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{4})[A-Z0-9]+/g, "$1…")
    .replace(/\b(AIza[0-9A-Za-z_-]{4})[0-9A-Za-z_-]+/g, "$1…")
    .replace(/\b(eyJ[A-Za-z0-9_-]{4})[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "$1…");
}
