/**
 * EngineCard: compact status row for one AI / media capability
 * (transcribe / llm / media / download — used by the Settings "Engines"
 * section and onboarding step 2). Rendering is fully generic over
 * CapabilityInfo so any provider count works.
 *
 * Exports: EngineCard.
 */

'use client';

import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import type { CapabilityInfo } from '@/lib/cuttiko/shared/types';
import { cn } from '@/lib/utils';

interface EngineCardProps {
  /** Capability descriptor from the capabilities store. */
  capability: CapabilityInfo;
}

/**
 * EngineCard: status dot (green when installed, red otherwise), name,
 * mono detail line and a source badge (e.g. "local · whisper.cpp").
 */
export function EngineCard({ capability }: EngineCardProps): React.ReactElement {
  return (
    <Card className="flex-row items-center justify-between gap-3 p-4">
      <div className="flex min-w-0 items-center gap-3">
        <span
          role="img"
          aria-label={capability.installed ? `${capability.name} installed` : `${capability.name} not installed`}
          className={cn('h-2 w-2 shrink-0 rounded-full', capability.installed ? 'bg-success' : 'bg-destructive')}
        />
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{capability.name}</p>
          <p className="truncate font-mono text-xs text-muted-foreground" title={capability.detail}>
            {capability.detail}
          </p>
        </div>
      </div>
      <Badge variant="outline" className="shrink-0 text-xs">
        {capability.source}
      </Badge>
    </Card>
  );
}
