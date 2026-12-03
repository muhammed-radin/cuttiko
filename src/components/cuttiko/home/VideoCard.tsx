/**
 * VideoCard: resolved-source preview shown on the home screen — full-width
 * thumbnail (aspect-video, or a muted Film placeholder via AspectRatio),
 * duration Badge overlaid bottom-right, a ghost icon "Remove video" button
 * overlaid top-right, two-line truncated title, dimensions/size facts, an
 * optional channel Badge and the source-type Badge. Enters with a subtle
 * tw-animate-css fade/slide (no JS animation library).
 *
 * Exports: VideoCard.
 */

'use client';

import { Film, X } from 'lucide-react';
import type { VideoMeta } from '@/lib/cuttiko/shared/types';
import { bytesHuman } from '@/lib/cuttiko/shared/format';
import { AspectRatio } from '@/components/ui/aspect-ratio';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';

/** Display label per resolved source type. */
const SOURCE_LABELS: Record<'youtube' | 'local', string> = {
  youtube: 'YouTube',
  local: 'Local file',
};

/** VideoCard props. */
interface VideoCardProps {
  /** Resolved video metadata. */
  meta: VideoMeta;
  /** Clear the resolved source ("Remove video" button). */
  onClear: () => void;
  /** Resolved source type (badge in the facts row). */
  sourceType?: 'youtube' | 'local';
}

/** Resolved source preview card with remove action. */
export function VideoCard({ meta, onClear, sourceType }: VideoCardProps): React.ReactElement {
  const facts: string[] = [];
  if (meta.width > 0 && meta.height > 0) facts.push(`${meta.width}×${meta.height}`);
  if (meta.sizeBytes && meta.sizeBytes > 0) facts.push(bytesHuman(meta.sizeBytes));

  return (
    <Card className="gap-0 overflow-hidden py-0">
      <div className="relative">
        {meta.thumbnail ? (
          <img
            src={meta.thumbnail}
            alt={`Thumbnail for ${meta.title}`}
            width={640}
            height={360}
            className="aspect-video w-full object-cover"
          />
        ) : (
          <AspectRatio ratio={16 / 9}>
            <div className="flex h-full w-full items-center justify-center bg-muted">
              <Film className="size-6 text-muted-foreground" aria-hidden="true" />
            </div>
          </AspectRatio>
        )}
        <Badge className="absolute right-2 bottom-2 bg-background/80 text-foreground backdrop-blur">
          {meta.durationLabel}
        </Badge>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onClear}
          aria-label="Remove video"
          className="absolute top-2 right-2 size-8 bg-background/80 text-foreground hover:bg-background hover:text-foreground"
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      <div className="space-y-2 p-4">
        <p className="line-clamp-2 text-sm font-medium">{meta.title}</p>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          {sourceType ? <Badge variant="secondary">{SOURCE_LABELS[sourceType]}</Badge> : null}
          {facts.length > 0 ? <span className="tabular-nums">{facts.join(' · ')}</span> : null}
          {meta.channel ? (
            <Badge variant="outline" className="max-w-full font-normal text-muted-foreground">
              {meta.channel}
            </Badge>
          ) : null}
        </div>
      </div>
    </Card>
  );
}
