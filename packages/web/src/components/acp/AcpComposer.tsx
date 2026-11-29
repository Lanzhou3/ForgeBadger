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
import type { AcpSelectOption, AcpSessionDetail } from "@/lib/acp-api";
import { cn } from "@/lib/utils";
import { useAcpCopy } from "./acp-copy";

interface ComposerProps {
  detail: AcpSessionDetail;
  draft: string;
  onDraftChange: (value: string) => void;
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
  onDraftChange,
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

  const busy = detail.status === "running" || detail.status === "awaiting_permission";
  const connecting = detail.status === "initializing";
  const inactive = !detail.live && !connecting;
  const canSend = draft.trim().length > 0 && !inactive && !sending;

  const commandQuery = /^\/(\S*)$/.exec(draft)?.[1];
  const commands = useMemo(() => {
    if (commandQuery === undefined) return [];
    const q = commandQuery.toLowerCase();
    return detail.commands.filter((command) => command.name.toLowerCase().startsWith(q)).slice(0, 8);
  }, [commandQuery, detail.commands]);
  useEffect(() => setCommandIndex(0), [commandQuery]);

  const submit = () => {
    const text = draft.trim();
    if (!text || inactive || sending) return;
    onSend(text);
  };

  const pickCommand = (name: string) => {
    onDraftChange(`/${name} `);
    textareaRef.current?.focus();
  };

  const placeholder = inactive
    ? detail.status === "error"
      ? c.composerError
      : c.composerStopped
    : busy
      ? c.composerBusy
      : c.fmt("composerPlaceholder", { agent: detail.agentLabel });

  const selectors: Array<{ key: string; label: string; current: string; options: AcpSelectOption[]; onPick: (id: string) => void }> = [];
  if (detail.modes) {
    selectors.push({ key: "mode", label: c.modeSelect, current: detail.modes.currentId, options: detail.modes.available, onPick: onSetMode });
  }
  if (detail.models) {
    selectors.push({ key: "model", label: c.modelSelect, current: detail.models.currentId, options: detail.models.available, onPick: onSetModel });
  }
  for (const option of detail.configOptions) {
    // Mode/model config options duplicate the dedicated pickers above.
    if ((option.category === "mode" && detail.modes) || (option.category === "model" && detail.models)) continue;
    selectors.push({
      key: `config:${option.id}`,
      label: option.name,
      current: option.currentValue,
      options: option.options,
      onPick: (value) => onSetConfig(option.id, value),
    });
  }

  return (
    <div className="relative">
      {commands.length > 0 ? (
        <div
          role="listbox"
          aria-label={c.commandsTitle}
          className="forgebadger-palette-in absolute inset-x-0 bottom-full z-20 mb-2 overflow-hidden rounded-xl border border-border/80 bg-popover shadow-raised"
        >
          <div className="border-b border-border/60 px-3 py-1.5 text-[10.5px] font-medium uppercase tracking-wider text-muted-foreground">
            {c.commandsTitle}
          </div>
          <ul className="max-h-64 overflow-auto py-1">
            {commands.map((command, index) => (
              <li key={command.name}>
                <button
                  type="button"
                  role="option"
                  aria-selected={index === commandIndex}
                  onMouseEnter={() => setCommandIndex(index)}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    pickCommand(command.name);
                  }}
                  className="flex w-full items-baseline gap-2 px-3 py-1.5 text-left text-xs aria-selected:bg-accent"
                >
                  <span className="shrink-0 font-mono font-medium text-foreground">/{command.name}</span>
                  {command.hint ? <span className="shrink-0 font-mono text-muted-foreground/70">{command.hint}</span> : null}
                  <span className="min-w-0 truncate text-muted-foreground">{command.description}</span>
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
                <span className="min-w-0 max-w-[260px] truncate text-foreground/80">{item.text}</span>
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
        <textarea
          ref={textareaRef}
          value={draft}
          rows={1}
          disabled={inactive}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(event) => onDraftChange(event.target.value)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onKeyDown={(event) => {
            if (composing || event.nativeEvent.isComposing) return;
            if (commands.length > 0) {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const delta = event.key === "ArrowDown" ? 1 : -1;
                setCommandIndex((i) => (i + delta + commands.length) % commands.length);
                return;
              }
              if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
                event.preventDefault();
                pickCommand(commands[commandIndex]!.name);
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
          {detail.commands.length > 0 && !inactive ? (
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

