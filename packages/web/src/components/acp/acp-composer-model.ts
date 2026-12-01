import type { AcpCommand, AcpImageRef, AcpSelectOption, AcpSessionDetail } from "@/lib/acp-api";

/** Image types every ACP agent that advertises `promptCapabilities.image` accepts. */
export const ACP_IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export const MAX_PROMPT_IMAGES = 4;
/** Matches the Gateway's per-image cap (2 MB decoded, ~2.9M base64 chars). */
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

export type AcpMessageImage = Pick<AcpImageRef, "mimeType" | "data">;

export function acpImageSrc(image: AcpMessageImage): string {
  return `data:${image.mimeType};base64,${image.data}`;
}

export type ImageReadResult = { image: AcpMessageImage } | { rejected: "type" | "size" };

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Reads a pasted/dropped file into the bare-base64 shape ACP image blocks use. */
export async function readAcpImage(file: File): Promise<ImageReadResult> {
  if (!(ACP_IMAGE_MIME_TYPES as readonly string[]).includes(file.type)) return { rejected: "type" };
  if (file.size > MAX_IMAGE_BYTES) return { rejected: "size" };
  const bytes = new Uint8Array(await file.arrayBuffer());
  return { image: { mimeType: file.type, data: toBase64(bytes) } };
}

export interface ComposerSelector {
  key: string;
  label: string;
  current: string;
  options: AcpSelectOption[];
  onPick: (id: string) => void;
}

function sameOptions(a: readonly AcpSelectOption[], b: readonly AcpSelectOption[]): boolean {
  return a.length === b.length && a.every((option) => b.some((other) => other.id === option.id));
}

/**
 * Pickers shown inside the composer. ACP lets an agent publish one choice set
 * twice — once as `modes`/`models`, once as a `configOptions` entry. pi-acp
 * does exactly that for thinking levels (thinking levels as `modes` plus a
 * `thought_level` config option), which used to render two identical
 * dropdowns. A config option whose values a dedicated picker already offers is
 * therefore dropped.
 */
export function buildComposerSelectors(
  detail: Pick<AcpSessionDetail, "modes" | "models" | "configOptions">,
  labels: { mode: string; model: string },
  actions: { onSetMode: (id: string) => void; onSetModel: (id: string) => void; onSetConfig: (id: string, value: string) => void },
): ComposerSelector[] {
  const selectors: ComposerSelector[] = [];
  if (detail.modes) {
    selectors.push({
      key: "mode",
      label: labels.mode,
      current: detail.modes.currentId,
      options: detail.modes.available,
      onPick: actions.onSetMode,
    });
  }
  if (detail.models) {
    selectors.push({
      key: "model",
      label: labels.model,
      current: detail.models.currentId,
      options: detail.models.available,
      onPick: actions.onSetModel,
    });
  }
  const shown = () => selectors.map((selector) => selector.options);
  for (const option of detail.configOptions) {
    if (option.category === "mode" && detail.modes) continue;
    if (option.category === "model" && detail.models) continue;
    if (shown().some((options) => sameOptions(options, option.options))) continue;
    selectors.push({
      key: `config:${option.id}`,
      label: option.name,
      current: option.currentValue,
      options: option.options,
      onPick: (value) => actions.onSetConfig(option.id, value),
    });
  }
  return selectors;
}

/** Every command matching the typed query; the palette scrolls instead of truncating. */
export function filterAcpCommands(commands: readonly AcpCommand[], query: string): AcpCommand[] {
  const needle = query.toLowerCase();
  return commands.filter((command) => command.name.toLowerCase().startsWith(needle));
}
