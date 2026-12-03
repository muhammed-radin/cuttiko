/**
 * ClipCard: one produced clip inside the results grid — clickable thumbnail
 * with duration/timecode overlay, confidence badge, LLM reason, timing meta
 * and Preview/Trim/Export/SRT actions (preview opens the ClipPreview dialog).
 *
 * Exports: ClipCard.
 */

'use client';

import * as React from 'react';
import { Download, Eye, FileText, Play, Scissors } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ClipPreview } from '@/components/cuttiko/results/ClipPreview';
import { durationLabel, formatClock } from '@/lib/cuttiko/shared/format';
import { useAppStore } from '@/stores/cuttiko/app';
import { cn } from '@/lib/utils';
import type { Clip } from '@/lib/cuttiko/shared/types';

interface ClipCardProps {
  /** The clip to render. */
  clip: Clip;
  /** Position in the grid (used for data attributes / a11y labels). */
  index: number;
  /** Open the trim sheet for this clip. */
  onTrim: (clip: Clip) => void;
  /** Open the export dialog for this clip. */
  onExport: (clip: Clip) => void;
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
 * ClipCard: a hover-lifting card summarizing one clip, with subtle entrance.
 */
export function ClipCard({ clip, index, onTrim, onExport }: ClipCardProps): React.ReactElement {
  const reduceMotion = useAppStore((s) => s.reduceMotion);
  const [previewOpen, setPreviewOpen] = React.useState(false);
  const thumbUrl = clip.thumbId ? `/api/media/${clip.thumbId}` : null;

  return (
    <Card
      role="listitem"
      data-clip-index={index}
      className="group animate-in fade-in gap-0 overflow-hidden py-0 slide-in-from-bottom-2 duration-300"
    >
      {/* Thumbnail (falls back to a muted placeholder when no frame exists). */}
      <button
        type="button"
        onClick={() => setPreviewOpen(true)}
        aria-label={`Preview ${clip.title}`}
        className="relative block w-full cursor-pointer overflow-hidden border-b border-border bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        {thumbUrl ? (
          <img
            src={thumbUrl}
            alt=""
            loading="lazy"
            className={cn(
              'aspect-video w-full object-cover',
              !reduceMotion && 'transition-transform duration-200 group-hover:scale-[1.02]',
            )}
          />
        ) : (
          <span className="flex aspect-video w-full items-center justify-center gap-2 text-sm text-muted-foreground">
            <Play className="h-6 w-6" aria-hidden /> Preview clip
          </span>
        )}
        <span className="absolute right-2 bottom-2 flex items-center gap-1.5">
          <span className="rounded border border-border bg-background/80 px-1.5 py-0.5 font-mono text-xs tabular-nums text-foreground backdrop-blur">
            {formatClock(clip.start)}–{formatClock(clip.end)}
          </span>
          <Badge
            variant="outline"
            className="gap-1 border-border bg-background/80 text-foreground backdrop-blur"
          >
            <Play className="h-3 w-3" aria-hidden /> {durationLabel(clip.duration)}
          </Badge>
        </span>
      </button>

      <div className="flex flex-col gap-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <h3 className="line-clamp-2 min-w-0 flex-1 text-sm font-medium leading-snug">{clip.title}</h3>
          <Badge
            className={cn('shrink-0 border-transparent', scoreBadgeClass(clip.score))}
            aria-label={`Match confidence ${Math.round(clip.score * 100)}%`}
          >
            {Math.round(clip.score * 100)}%
          </Badge>
        </div>

        <p className="line-clamp-2 text-xs text-muted-foreground">{clip.reason}</p>

        <p className="font-mono text-xs tabular-nums text-muted-foreground" aria-label="Clip timing">
          Source range {formatClock(clip.start)}–{formatClock(clip.end)}
        </p>

        <div className="flex flex-wrap gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="h-9 flex-1"
            onClick={() => setPreviewOpen(true)}
            aria-label={`Preview ${clip.title}`}
          >
            <Eye className="h-4 w-4" aria-hidden /> Preview
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-9 flex-1"
            onClick={() => onTrim(clip)}
            aria-label={`Trim ${clip.title}`}
          >
            <Scissors className="h-4 w-4" aria-hidden /> Trim
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-9 flex-1"
            onClick={() => onExport(clip)}
            aria-label={`Export ${clip.title}`}
          >
            <Download className="h-4 w-4" aria-hidden /> Export
          </Button>
          <Button variant="ghost" size="sm" className="h-9 flex-1" asChild>
            <a
              href={`/api/media/${clip.srtId}?download=1`}
              download
              rel="noopener"
              aria-label={`Download SRT subtitles for ${clip.title}`}
            >
              <FileText className="h-4 w-4" aria-hidden /> SRT
            </a>
          </Button>
        </div>
      </div>

      <ClipPreview clip={clip} open={previewOpen} onOpenChange={setPreviewOpen} />
    </Card>
  );
}
