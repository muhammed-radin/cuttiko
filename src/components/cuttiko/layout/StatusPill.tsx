/**
 * StatusPill: engine readiness indicator in the title bar (Ollama StatusPill
 * adaptation). Green "AI ready" / amber "checking" or "partial" / red
 * "Engines offline". Click navigates to Settings → Engines.
 *
 * Exports: StatusPill.
 */

'use client';

import { useEffect } from 'react';
import { useCapabilitiesStore } from '@/stores/cuttiko/capabilities';
import { useAppStore } from '@/stores/cuttiko/app';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

/**
 * Engine status pill in the title bar.
 */
export function StatusPill(): React.ReactElement {
  const status = useCapabilitiesStore((s) => s.status);
  const refresh = useCapabilitiesStore((s) => s.refresh);
  const navigate = useAppStore((s) => s.navigate);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), 60_000);
    return () => clearInterval(t);
  }, []);

  const state = !status
    ? { color: 'bg-warning', label: 'Checking engines…' }
    : status.ready
      ? { color: 'bg-success', label: 'AI ready' }
      : status.media
        ? { color: 'bg-warning', label: 'AI partially available' }
        : { color: 'bg-destructive', label: 'Engines offline' };
  const checking = status === null;

  return (
    <Badge
      variant="outline"
      asChild
      className="cursor-pointer gap-2 rounded-full px-3 py-1.5 font-medium hover:bg-accent hover:text-accent-foreground"
    >
      <button
        type="button"
        onClick={() => navigate('settings')}
        aria-label={`Engine status: ${state.label}. Open settings.`}
      >
        <span
          aria-hidden="true"
          className={cn('size-2 rounded-full', state.color, checking && 'animate-pulse')}
        />
        <span className="hidden sm:inline">{state.label}</span>
      </button>
    </Badge>
  );
}
