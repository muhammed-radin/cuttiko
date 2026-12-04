/**
 * ClipSettingsPanel: home-screen clip configuration card — preset radio
 * cards (Quick / Balanced / HQ from CLIP_PRESETS), max-clips slider, min/max
 * duration sliders with a live range summary, quality-mode radio group and
 * local engine status chips. Every edit writes through useSettingsStore
 * (optimistic local update + persist); engine health is read from
 * useCapabilitiesStore (engines run on this machine — no model-select here).
 *
 * Exports: ClipSettingsPanel.
 */

'use client';

import { useEffect } from 'react';
import { useCapabilitiesStore } from '@/stores/cuttiko/capabilities';
import { useSettingsStore } from '@/stores/cuttiko/settings';
import { CLIP_PRESETS, matchPreset } from '@/lib/cuttiko/shared/presets';
import type { ClipSettings } from '@/lib/cuttiko/shared/types';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Separator } from '@/components/ui/separator';
import { Slider } from '@/components/ui/slider';
import { cn } from '@/lib/utils';

/** Quality radio options (label + short hint). */
const QUALITY_OPTIONS: readonly { value: ClipSettings['qualityMode']; label: string; hint: string }[] = [
  { value: 'fast', label: 'Fast', hint: 'coarser chunks, quickest' },
  { value: 'balanced', label: 'Balanced', hint: 'recommended' },
  { value: 'hq', label: 'HQ', hint: 'finest chunks, most thorough' },
] as const;

/** Engine chips: EngineStatus field → display label / runtime location. */
const ENGINE_CHIPS: readonly {
  key: 'transcribe' | 'llm' | 'media' | 'download';
  label: string;
  where: string;
}[] = [
  { key: 'transcribe', label: 'Transcription', where: 'local · whisper.cpp' },
  { key: 'llm', label: 'Analysis LLM', where: 'local · Ollama' },
  { key: 'media', label: 'ffmpeg', where: 'local' },
  { key: 'download', label: 'yt-dlp', where: 'local' },
] as const;

/** Clip settings card: presets, sliders, quality mode, engine chips. */
export function ClipSettingsPanel(): React.ReactElement {
  const clipSettings = useSettingsStore((s) => s.clipSettings);
  const updateClipSettings = useSettingsStore((s) => s.updateClipSettings);
  const status = useCapabilitiesStore((s) => s.status);
  const statusLoading = useCapabilitiesStore((s) => s.loading);
  const refresh = useCapabilitiesStore((s) => s.refresh);

  // The StatusPill polls periodically, but keep the panel self-sufficient if
  // it mounts before the first poll lands.
  useEffect(() => {
    if (status === null && !statusLoading) void refresh();
  }, [status, statusLoading, refresh]);

  const activePreset = matchPreset(clipSettings);

  return (
    <section aria-label="Clip settings">
      <Card>
        <CardHeader>
          <CardTitle>Clip settings</CardTitle>
          <CardDescription>Presets tune everything at once — or dial in count, length and quality below.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <div role="group" aria-label="Presets" className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {CLIP_PRESETS.map((preset) => {
              const active = activePreset === preset.key;
              return (
                <button
                  key={preset.key}
                  type="button"
                  title={preset.description}
                  aria-pressed={active}
                  onClick={() => void updateClipSettings({ ...preset.settings, qualityMode: preset.key })}
                  className={cn(
                    'flex min-h-11 min-w-0 flex-col justify-center gap-1 rounded-lg border p-3 text-left transition-colors',
                    active ? 'border-primary bg-accent/40' : 'border-border bg-secondary/30 hover:bg-accent/20',
                  )}
                >
                  <span className="text-sm font-medium leading-none">{preset.label}</span>
                  <span className="text-xs leading-snug text-muted-foreground">{preset.description}</span>
                </button>
              );
            })}
          </div>

          <Separator />

          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <Label htmlFor="clip-max-clips">Max clips</Label>
              <span className="font-mono text-xs tabular-nums text-muted-foreground">{clipSettings.maxClips}</span>
            </div>
            <Slider
              id="clip-max-clips"
              min={1}
              max={20}
              step={1}
              value={[clipSettings.maxClips]}
              onValueChange={(v) => void updateClipSettings({ maxClips: v[0] })}
              aria-label="Max clips"
            />
          </div>

          <Separator />

          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <Label htmlFor="clip-min-duration">Min duration</Label>
              <span className="font-mono text-xs tabular-nums text-muted-foreground">{clipSettings.minDuration}s</span>
            </div>
            <Slider
              id="clip-min-duration"
              min={5}
              max={120}
              step={1}
              value={[clipSettings.minDuration]}
              onValueChange={(v) => void updateClipSettings({ minDuration: v[0] })}
              aria-label="Minimum clip duration in seconds"
            />
            <div className="mt-1 flex items-center justify-between">
              <Label htmlFor="clip-max-duration">Max duration</Label>
              <span className="font-mono text-xs tabular-nums text-muted-foreground">{clipSettings.maxDuration}s</span>
            </div>
            <Slider
              id="clip-max-duration"
              min={clipSettings.minDuration + 5}
              max={300}
              step={1}
              value={[clipSettings.maxDuration]}
              onValueChange={(v) => void updateClipSettings({ maxDuration: v[0] })}
              aria-label="Maximum clip duration in seconds"
            />
            <p aria-live="polite" className="text-xs text-muted-foreground">
              Clips run {clipSettings.minDuration}s – {clipSettings.maxDuration}s
            </p>
          </div>

          <Separator />

          <div className="flex flex-col gap-3">
            <span id="clip-quality-label" className="text-sm font-medium">
              Quality mode
            </span>
            <RadioGroup
              aria-labelledby="clip-quality-label"
              value={clipSettings.qualityMode}
              onValueChange={(v) => void updateClipSettings({ qualityMode: v as ClipSettings['qualityMode'] })}
              className="grid grid-cols-1 gap-2 sm:grid-cols-3"
            >
              {QUALITY_OPTIONS.map((opt) => {
                const checked = clipSettings.qualityMode === opt.value;
                return (
                  <div
                    key={opt.value}
                    className={cn(
                      'flex items-start gap-3 rounded-lg border p-3 transition-colors',
                      checked ? 'border-primary/60 bg-accent/40' : 'border-border bg-secondary/30 hover:bg-accent/20',
                    )}
                  >
                    <RadioGroupItem value={opt.value} id={`quality-${opt.value}`} className="mt-0.5" />
                    <div className="flex flex-col gap-1">
                      <Label htmlFor={`quality-${opt.value}`} className="text-sm font-medium leading-none">
                        {opt.label}
                      </Label>
                      <span className="text-xs text-muted-foreground">{opt.hint}</span>
                    </div>
                  </div>
                );
              })}
            </RadioGroup>
          </div>

          <Separator />

          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium">Engines</span>
            <div className="flex flex-wrap gap-2">
              {ENGINE_CHIPS.map((chip) => {
                const ok = status ? status[chip.key] : false;
                return (
                  <span
                    key={chip.key}
                    className="inline-flex items-center gap-1.5 rounded-full border bg-secondary/40 px-3 py-1 text-xs text-muted-foreground"
                  >
                    <span
                      role="img"
                      aria-label={ok ? `${chip.label} available` : `${chip.label} unavailable`}
                      className={cn('size-2 shrink-0 rounded-full', ok ? 'bg-success' : 'bg-warning')}
                    />
                    <span>{chip.label}</span>
                    <span className="text-foreground/60">· {chip.where}</span>
                  </span>
                );
              })}
            </div>
          </div>
        </CardContent>
      </Card>
    </section>
  );
}
