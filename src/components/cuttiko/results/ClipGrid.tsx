/**
 * ClipGrid: responsive grid of ClipCards with a subtle entrance animation.
 * One column on mobile, two above `sm`, three above `xl`.
 *
 * Exports: ClipGrid.
 */

'use client';

import * as React from 'react';
import { Clapperboard } from 'lucide-react';

import { Card, CardContent } from '@/components/ui/card';
import { ClipCard } from '@/components/cuttiko/results/ClipCard';
import type { Clip } from '@/lib/cuttiko/shared/types';

interface ClipGridProps {
  /** Finished clips to render. */
  clips: Clip[];
  /** Open the trim sheet for a clip. */
  onTrim: (clip: Clip) => void;
  /** Open the export dialog for a clip. */
  onExport: (clip: Clip) => void;
}

/**
 * ClipGrid: 1 column at base width, 2 above `sm` and 3 above `xl`
 * (mobile-first viewport queries with a consistent gap-4).
 */
export function ClipGrid({ clips, onTrim, onExport }: ClipGridProps): React.ReactElement {
  if (clips.length === 0) {
    return (
      <Card className="items-center py-10 text-center">
        <CardContent className="flex flex-col items-center gap-2">
          <Clapperboard className="h-8 w-8 text-muted-foreground" aria-hidden />
          <p className="text-sm font-medium">No clips yet</p>
          <p className="text-sm text-muted-foreground">
            Finished clips from your last job will appear here.
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div
      className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3"
      role="list"
      aria-label="Generated clips"
    >
      {clips.map((clip, i) => (
        <ClipCard key={clip.id} clip={clip} index={i} onTrim={onTrim} onExport={onExport} />
      ))}
    </div>
  );
}
