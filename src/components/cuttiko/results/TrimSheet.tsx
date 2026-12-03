/**
 * TrimSheet: side sheet for re-cutting one clip to new start/end bounds using
 * numeric inputs plus two mutually-bounded sliders. Validation requires at
 * least a 0.5s gap before the parent's retrim call runs.
 *
 * Exports: TrimSheet.
 */

'use client';

import * as React from 'react';
import { Loader2, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Slider } from '@/components/ui/slider';
import { clamp, durationLabel, formatClock } from '@/lib/cuttiko/shared/format';
import { useJobStore } from '@/stores/cuttiko/job';
import type { Clip } from '@/lib/cuttiko/shared/types';

interface TrimSheetProps {
  /** Clip being re-trimmed. */
  clip: Clip;
  /** Controlled open state. */
  open: boolean;
  /** Open-state change handler. */
  onOpenChange: (v: boolean) => void;
  /** Persisted retrim — parent calls the API, patches the store and closes. */
  onSave: (start: number, end: number) => Promise<void>;
}

/** Minimum gap between start and end, in seconds. */
const MIN_GAP = 0.5;

/** Round to one decimal (slider/input step). */
function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/**
 * TrimSheet: re-cut one clip with live range feedback and validation.
 */
export function TrimSheet({ clip, open, onOpenChange, onSave }: TrimSheetProps): React.ReactElement {
  const metaDuration = useJobStore((s) => s.meta?.duration ?? null);
  const sourceDuration = metaDuration && metaDuration > 0 ? metaDuration : clip.end;

  const [startText, setStartText] = React.useState(String(round1(clip.start)));
  const [endText, setEndText] = React.useState(String(round1(clip.end)));
  const [saving, setSaving] = React.useState(false);

  // Re-seed the fields every time the sheet opens (or a fresh clip arrives).
  React.useEffect(() => {
    if (!open) return;
    setStartText(String(round1(clip.start)));
    setEndText(String(round1(clip.end)));
    setSaving(false);
  }, [open, clip]);

  const start = Number.parseFloat(startText);
  const end = Number.parseFloat(endText);
  const startValid = Number.isFinite(start) && start >= 0;
  const endValid = Number.isFinite(end) && end <= sourceDuration;
  const gapValid = startValid && endValid && end - start >= MIN_GAP;
  const canSave = startValid && endValid && gapValid && !saving;

  // Bounds for the two sliders — each handle is bounded by the other value.
  const endBound = endValid ? end : clip.end;
  const startBound = startValid ? start : clip.start;
  const startSliderMax = Math.max(0, round1(endBound - 1));
  const endSliderMin = Math.min(round1(startBound + 1), sourceDuration);
  const sliderStart = startValid ? clamp(start, 0, startSliderMax) : clip.start;
  const sliderEnd = endValid ? clamp(end, endSliderMin, sourceDuration) : clip.end;

  const handleSave = async (): Promise<void> => {
    if (!canSave) return;
    setSaving(true);
    try {
      await onSave(round1(clamp(start, 0, sourceDuration)), round1(clamp(end, start + MIN_GAP, sourceDuration)));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Re-trim failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full gap-0 overflow-y-auto p-0 sm:max-w-md">
        <SheetHeader className="gap-1.5 border-b border-border p-4">
          <SheetTitle className="line-clamp-2 pr-6 text-base leading-snug">Trim “{clip.title}”</SheetTitle>
          <SheetDescription>
            Adjust the cut points in the source video. Current length {durationLabel(clip.duration)}.
          </SheetDescription>
        </SheetHeader>

        <div className="flex flex-1 flex-col gap-5 p-4">
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="trim-start-input">Start (seconds)</Label>
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                {formatClock(sliderStart)}
              </span>
            </div>
            <Input
              id="trim-start-input"
              type="number"
              inputMode="decimal"
              step={0.1}
              min={0}
              max={startSliderMax}
              value={startText}
              disabled={saving}
              onChange={(e) => setStartText(e.target.value)}
            />
            <Slider
              aria-label="Start time slider"
              min={0}
              max={startSliderMax}
              step={0.1}
              value={[sliderStart]}
              disabled={saving}
              onValueChange={(v) => setStartText(String(round1(clamp(v[0] ?? 0, 0, startSliderMax))))}
            />
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="trim-end-input">End (seconds)</Label>
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                {formatClock(sliderEnd)}
              </span>
            </div>
            <Input
              id="trim-end-input"
              type="number"
              inputMode="decimal"
              step={0.1}
              min={endSliderMin}
              max={sourceDuration}
              value={endText}
              disabled={saving}
              onChange={(e) => setEndText(e.target.value)}
            />
            <Slider
              aria-label="End time slider"
              min={endSliderMin}
              max={sourceDuration}
              step={0.1}
              value={[sliderEnd]}
              disabled={saving}
              onValueChange={(v) =>
                setEndText(String(round1(clamp(v[0] ?? sourceDuration, endSliderMin, sourceDuration))))
              }
            />
          </div>

          <div
            className="rounded-lg border border-border bg-muted/30 p-3 text-sm text-muted-foreground"
            aria-live="polite"
          >
            Selected range{' '}
            <span className="font-medium text-foreground">
              {formatClock(startBound)}–{formatClock(endBound)}
            </span>{' '}
            · {durationLabel(gapValid ? end - start : clip.duration)}
          </div>

          {!gapValid && (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden />
              <AlertDescription>
                End must be at least 0.5s after start (and within the source video).
              </AlertDescription>
            </Alert>
          )}
        </div>

        <SheetFooter className="flex-row gap-2 border-t border-border p-4 sm:justify-start">
          <Button variant="outline" className="min-h-10 flex-1" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button
            className="min-h-10 flex-1"
            onClick={() => void handleSave()}
            disabled={!canSave}
            aria-label="Save trim"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            {saving ? 'Saving…' : 'Save trim'}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
