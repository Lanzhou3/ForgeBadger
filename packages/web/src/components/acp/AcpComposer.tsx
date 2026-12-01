"use client";

import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ArrowUp, ChevronDown, ListPlus, Square, SquareSlash, X } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAutoGrowTextarea } from "@/hooks/use-auto-grow-textarea";
import type { AcpImageRef, AcpSessionDetail } from "@/lib/acp-api";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { acpImageSrc, buildComposerSelectors, filterAcpCommands, MAX_PROMPT_IMAGES, readAcpImage } from "./acp-composer-model";
import { filterHostCommands, matchHostCommand, type AcpHostCommand } from "./acp-host-commands";
import { useAcpCopy } from "./acp-copy";
import { AcpContextUsage } from "./AcpContextUsage";

interface ComposerProps {
  detail: AcpSessionDetail;
  draft: string;
  images: AcpImageRef[];
  /** Session actions the client owns (stop, quit, resume, …). */
  hostCommands: AcpHostCommand[];
  onDraftChange: (value: string) => void;
  onImagesChange: (images: AcpImageRef[]) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onSend: (text: string) => void;
  onCancel: () => void;
  onRemoveQueued: (queueId: string) => void;
  onSetMode: (modeId: string) => void;
  onSetModel: (modelId: string) => void;
  onSetConfig: (configId: string, value: string) => void;
  sending: boolean;
  cancelling: boolean;
}

export function AcpComposer({
  detail,
  draft,
  images,
  hostCommands,
  onDraftChange,
  onImagesChange,
  textareaRef,
  onSend,
  onCancel,
  onRemoveQueued,
  onSetMode,
  onSetModel,
  onSetConfig,
  sending,
  cancelling,
}: ComposerProps) {
  const c = useAcpCopy();
  useAutoGrowTextarea(textareaRef, draft);
  const [commandIndex, setCommandIndex] = useState(0);
  const [composing, setComposing] = useState(false);
  const commandListRef = useRef<HTMLUListElement | null>(null);

  const busy = detail.status === "running" || detail.status === "awaiting_permission";
  const connecting = detail.status === "initializing";
  const inactive = !detail.live && !connecting;
  // The box stays typeable while a chat is stopped: the session actions that
  // make sense then (`/resume`) live in this palette, and a disabled textarea
  // would put them out of reach. Sending is blocked separately.
  const canSend = (draft.trim().length > 0 || images.length > 0) && !inactive && !sending;

  const commandQuery = /^\/(\S*)$/.exec(draft)?.[1];
  // One palette, two kinds of entry: the agent's published commands (sent as
  // text) and the session actions the client owns (run locally). A host action
  // shadows an agent command with the same name — sending `/quit` to the model
  // would be meaningless.
  const paletteEntries = useMemo(() => {
    if (commandQuery === undefined) return [];
    const host = filterHostCommands(hostCommands, commandQuery);
    const hostNames = new Set(host.flatMap((command) => [command.name, ...command.aliases]));
    const agent = filterAcpCommands(detail.commands, commandQuery).filter((command) => !hostNames.has(command.name));
    // Session actions go first: there are a handful of them, they are the ones
    // a bare "/" is usually looking for, and agent command lists can run to
    // hundreds of rows (opencode publishes ~200).
    return [
      ...host.map((command) => ({ kind: "host" as const, key: `host:${command.name}`, command })),
      ...agent.map((command) => ({ kind: "agent" as const, key: `agent:${command.name}`, command })),
    ];
  }, [commandQuery, detail.commands, hostCommands]);
  useEffect(() => setCommandIndex(0), [commandQuery]);
  // The palette lists every command (pi publishes 30+), so keep the keyboard
  // selection inside the scroll viewport.
  useEffect(() => {
    const selected = commandListRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    // jsdom (unit tests) has no layout, hence no scrollIntoView.
    if (typeof selected?.scrollIntoView === "function") selected.scrollIntoView({ block: "nearest" });
  }, [commandIndex, paletteEntries]);

  const attachImages = async (files: readonly File[]) => {
    const room = MAX_PROMPT_IMAGES - images.length;
    if (room <= 0) {
      toast.error(c.fmt("imagesLimit", { count: MAX_PROMPT_IMAGES }));
      return;
    }
    const accepted = images.slice();
    for (const file of files.slice(0, room)) {
      const result = await readAcpImage(file);
      if ("rejected" in result) {
        toast.error(result.rejected === "size" ? c.imageTooLarge : c.imageBadType);
        continue;
      }
      accepted.push(result.image);
    }
    if (accepted.length !== images.length) onImagesChange(accepted);
  };

  const submit = () => {
    const text = draft.trim();
    const hostAction = matchHostCommand(hostCommands, text);
    if (hostAction) {
      onDraftChange("");
      textareaRef.current?.focus();
      hostAction.run();
      return;
    }
    if ((!text && images.length === 0) || inactive || sending) return;
    onSend(text);
  };

  const pickCommand = (name: string) => {
    onDraftChange(`/${name} `);
    textareaRef.current?.focus();
  };

  const pickEntry = (entry: (typeof paletteEntries)[number]) => {
    if (entry.kind === "agent") pickCommand(entry.command.name);
    else {
      onDraftChange("");
      textareaRef.current?.focus();
      entry.command.run();
    }
  };

  const placeholder = inactive
    ? detail.status === "error"
      ? c.composerError
      : c.composerStopped
    : busy
      ? c.composerBusy
      : c.fmt("composerPlaceholder", { agent: detail.agentLabel });

  const selectors = buildComposerSelectors(
    detail,
    { mode: c.modeSelect, model: c.modelSelect },
    { onSetMode, onSetModel, onSetConfig },
  );

  return (
    <div className="relative">
      {paletteEntries.length > 0 ? (
        <div
          role="listbox"
          aria-label={c.commandsTitle}
          className="forgebadger-palette-in absolute inset-x-0 bottom-full z-20 mb-2 overflow-hidden rounded-xl border border-border/80 bg-popover shadow-raised"
        >
          <ul ref={commandListRef} className="max-h-64 overflow-auto py-1">
            {paletteEntries.map((entry, index) => (
              <li key={entry.key}>
                {index === 0 || paletteEntries[index - 1]?.kind !== entry.kind ? (
                  <div
                    className={cn(
                      "px-3 pb-1 text-[10.5px] font-medium uppercase tracking-wider text-muted-foreground/80",
                      index === 0 ? "pt-0.5" : "mt-1 border-t border-border/60 pt-2.5",
                    )}
                  >
                    {entry.kind === "host" ? c.hostCommandsTitle : c.commandsTitle}
                  </div>
                ) : null}
                <button
                  type="button"
                  role="option"
                  aria-selected={index === commandIndex}
                  onMouseEnter={() => setCommandIndex(index)}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    pickEntry(entry);
                  }}
                  className="flex w-full items-baseline gap-2 px-3 py-1.5 text-left text-xs aria-selected:bg-accent"
                >
                  <span className="shrink-0 font-mono font-medium text-foreground">/{entry.command.name}</span>
                  {entry.kind === "host" ? (
                    entry.command.aliases.length > 0 ? (
                      <span className="shrink-0 font-mono text-muted-foreground/70">
                        {entry.command.aliases.map((alias) => `/${alias}`).join(" ")}
                      </span>
                    ) : null
                  ) : entry.command.hint ? (
                    <span className="shrink-0 font-mono text-muted-foreground/70">{entry.command.hint}</span>
                  ) : null}
                  <span className="min-w-0 truncate text-muted-foreground">{entry.command.description}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div
        className={cn(
          "forgebadger-motion-surface rounded-2xl border bg-card shadow-card",
          inactive ? "border-border/60 opacity-80" : "border-border focus-within:border-brand/50 focus-within:ring-4 focus-within:ring-brand/10",
        )}
      >
        {detail.queue.length > 0 ? (
          <div className="flex flex-wrap gap-1.5 border-b border-border/60 px-3 pt-2.5 pb-2">
            {detail.queue.map((item) => (
              <span
                key={item.id}
                className="forgebadger-animate-in inline-flex max-w-full items-center gap-1.5 rounded-full border border-border/70 bg-muted/40 py-0.5 pr-1 pl-2.5 text-[11px] text-muted-foreground"
              >
                <ListPlus className="size-3 shrink-0" aria-hidden="true" />
                <span className="shrink-0 font-medium">{c.queuedLabel}</span>
                <span className="min-w-0 max-w-[260px] truncate text-foreground/80">
                  {item.text || c.fmt("queuedImages", { count: item.images?.length ?? 0 })}
                </span>
                <button
                  type="button"
                  aria-label={c.removeQueued}
                  onClick={() => onRemoveQueued(item.id)}
                  className="flex size-4 items-center justify-center rounded-full hover:bg-muted-foreground/15 hover:text-foreground"
                >
                  <X className="size-3" />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        {images.length > 0 ? (
          <div
            role="group"
            aria-label={c.attachedImages}
            className="flex flex-wrap gap-1.5 border-b border-border/60 px-3 pt-2.5 pb-2"
          >
            {images.map((image, index) => (
              <span key={`${image.mimeType}:${index}`} className="forgebadger-animate-in relative">
                <img
                  src={acpImageSrc(image)}
                  alt={c.fmt("attachedImageAlt", { index: index + 1 })}
                  className="h-16 w-auto max-w-24 rounded-lg border border-border/70 bg-muted/30 object-cover"
                />
                <button
                  type="button"
                  aria-label={c.removeImage}
                  title={c.removeImage}
                  onClick={() => onImagesChange(images.filter((_, at) => at !== index))}
                  className="absolute -top-1.5 -right-1.5 flex size-4.5 items-center justify-center rounded-full border border-border bg-card text-muted-foreground shadow-xs hover:text-destructive"
                >
                  <X className="size-3" />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        <textarea
          ref={textareaRef}
          value={draft}
          rows={1}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(event) => onDraftChange(event.target.value)}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData?.files ?? []).filter((file) => file.type.startsWith("image/"));
            if (files.length === 0) return;
            if (!detail.capabilities.image) {
              // Leave the default in place so any pasted text still lands.
              toast.error(c.fmt("imagesUnsupported", { agent: detail.agentLabel }));
              return;
            }
            event.preventDefault();
            void attachImages(files);
          }}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onKeyDown={(event) => {
            if (composing || event.nativeEvent.isComposing) return;
            if (paletteEntries.length > 0) {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const delta = event.key === "ArrowDown" ? 1 : -1;
                setCommandIndex((i) => (i + delta + paletteEntries.length) % paletteEntries.length);
                return;
              }
              if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
                event.preventDefault();
                const entry = paletteEntries[commandIndex];
                if (entry) pickEntry(entry);
                return;
              }
            }
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              submit();
            }
          }}
          className="block max-h-60 min-h-[52px] w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-sm leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/70 disabled:cursor-not-allowed"
        />
        <div className="flex items-center gap-1.5 px-2.5 pt-1 pb-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]">
          {selectors.map((selector) => (
            <DropdownMenu key={selector.key}>
              <DropdownMenuTrigger
                disabled={!detail.live}
                className="inline-flex h-7 max-w-[160px] shrink-0 items-center gap-1 rounded-lg px-2 text-[11.5px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
                title={selector.label}
              >
                <span className="truncate">{selector.options.find((o) => o.id === selector.current)?.name ?? selector.current}</span>
                <ChevronDown className="size-3 shrink-0 opacity-70" aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-52">
                <DropdownMenuLabel className="text-[11px] text-muted-foreground">{selector.label}</DropdownMenuLabel>
                <DropdownMenuRadioGroup value={selector.current} onValueChange={selector.onPick}>
                  {selector.options.map((option) => (
                    <DropdownMenuRadioItem key={option.id} value={option.id} className="items-start">
                      <span className="flex flex-col">
                        <span className="text-xs">{option.name}</span>
                        {option.description ? (
                          <span className="text-[10.5px] leading-snug text-muted-foreground">{option.description}</span>
                        ) : null}
                      </span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          ))}
          {detail.commands.length > 0 || hostCommands.length > 0 ? (
            <button
              type="button"
              title={c.commandsTitle}
              aria-label={c.commandsTitle}
              onClick={() => {
                onDraftChange("/");
                textareaRef.current?.focus();
              }}
              className="flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <SquareSlash className="size-3.5" />
            </button>
          ) : null}
          </div>
          <AcpContextUsage usage={detail.usage} turns={detail.turnCount} />
          <span className="hidden shrink-0 pr-1 text-[10.5px] text-muted-foreground/70 lg:inline">{c.shortcutHint}</span>
          {busy ? (
            <button
              type="button"
              onClick={onCancel}
              disabled={cancelling}
              title={c.stopHint}
              aria-label={c.stop}
              className="forgebadger-motion-surface inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-border bg-background px-3 text-xs font-medium text-foreground hover:border-destructive/40 hover:text-destructive disabled:opacity-50"
            >
              <Square className="size-3 fill-current" aria-hidden="true" />
              {c.stop}
            </button>
          ) : null}
          <button
            type="button"
            onClick={submit}
            disabled={!canSend}
            aria-label={busy || connecting ? c.queue : c.send}
            title={busy || connecting ? c.queue : c.send}
            className={cn(
              "forgebadger-motion-surface flex size-8 shrink-0 items-center justify-center rounded-full motion-safe:active:scale-95",
              canSend ? "bg-brand text-brand-foreground shadow-xs hover:bg-brand/90" : "bg-muted text-muted-foreground",
            )}
          >
            {busy || connecting ? <ListPlus className="size-4" /> : <ArrowUp className="size-4" />}
          </button>
        </div>
      </div>
    </div>
  );
}

