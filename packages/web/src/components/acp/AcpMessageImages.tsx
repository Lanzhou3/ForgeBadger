"use client";

import type { AcpImageRef } from "@/lib/acp-api";
import { cn } from "@/lib/utils";
import { useAcpCopy } from "./acp-copy";
import { acpImageSrc } from "./acp-composer-model";

/** Images the user attached to a prompt, shown above the message text. */
export function AcpMessageImages({ images, className }: { images: readonly AcpImageRef[]; className?: string }) {
  const c = useAcpCopy();
  return (
    <div className={cn("flex flex-wrap justify-end gap-1.5", className)}>
      {images.map((image, index) => (
        <img
          key={`${image.mimeType}:${index}`}
          src={acpImageSrc(image)}
          alt={c.fmt("attachedImageAlt", { index: index + 1 })}
          className="max-h-40 max-w-[220px] rounded-lg border border-border/60 bg-muted/20 object-contain"
        />
      ))}
    </div>
  );
}
