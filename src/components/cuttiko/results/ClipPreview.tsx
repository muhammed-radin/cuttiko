/**
 * ClipPreview: preview dialog for a rendered clip — full video player with
 * the LLM title, reason and confidence score beneath it.
 *
 * Exports: ClipPreview.
 */

'use client';

import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { durationLabel, formatClock } from '@/lib/cuttiko/shared/format';
import type { Clip } from '@/lib/cuttiko/shared/types';

interface ClipPreviewProps {
  /** Clip to preview (video source, poster frame, title, reason, score). */
  clip: Clip;
  /** Controlled open state. */
  open: boolean;
  /** Open-state change handler. */
  onOpenChange: (v: boolean) => void;
}

/**
 * Map an LLM confidence score to the semantic badge palette.
 *
 * @param score Confidence in [0, 1].
 * @returns Tailwind classes for the Badge.
 */
function scoreBadgeClass(score: number): string {
  if (score >= 0.8) return 'bg-success/15 text-success';
  if (score >= 0.6) return 'bg-warning/15 text-warning';
  return 'bg-destructive/15 text-destructive';
}

/**
 * ClipPreview: Dialog wrapping the clip `<video>` player plus its metadata.
 */
export function ClipPreview({ clip, open, onOpenChange }: ClipPreviewProps): React.ReactElement {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-4 p-4 sm:max-w-3xl sm:p-6">
        <DialogHeader>
          <DialogTitle className="line-clamp-2 pr-6 text-base leading-snug">{clip.title}</DialogTitle>
          <DialogDescription className="line-clamp-2">{clip.reason}</DialogDescription>
        </DialogHeader>

        <video
          src={clip.previewUrl}
          controls
          preload="metadata"
          playsInline
          poster={clip.thumbId ? `/api/media/${clip.thumbId}` : undefined}
          className="aspect-video w-full rounded-md border border-border bg-black"
          aria-label={`Preview: ${clip.title}`}
        />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <Badge
            className={cn('border-transparent', scoreBadgeClass(clip.score))}
            aria-label={`Match confidence ${Math.round(clip.score * 100)}%`}
          >
            {Math.round(clip.score * 100)}% match
          </Badge>
          <p
            className="font-mono text-xs tabular-nums text-muted-foreground"
            aria-label="Clip timing"
          >
            {durationLabel(clip.duration)} · {formatClock(clip.start)}–{formatClock(clip.end)}
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
