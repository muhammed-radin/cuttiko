/**
 * HomeScreen: the create flow, top to bottom — heading + subtitle, engine
 * status banners, a "Choose a source" card containing the source tabs
 * (YouTube / disk) and the URL input or drop zone for the active tab, the
 * resolved video card, the clip settings panel card and the primary
 * "Clip it" CTA that validates settings, starts the job via useJobStore.begin
 * and routes to the processing screen. Entrances use tw-animate-css only.
 *
 * Exports: HomeScreen.
 */

'use client';

import { FlaskConical, Loader2, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { useAppStore } from '@/stores/cuttiko/app';
import { useJobStore } from '@/stores/cuttiko/job';
import { useSourceStore } from '@/stores/cuttiko/source';
import { useSettingsStore } from '@/stores/cuttiko/settings';
import { useCapabilitiesStore } from '@/stores/cuttiko/capabilities';
import { Button } from '@/components/ui/button';
import { SourceTabs } from '@/components/cuttiko/home/SourceTabs';
import { UrlInput } from '@/components/cuttiko/home/UrlInput';
import { DropZone } from '@/components/cuttiko/home/DropZone';
import { VideoCard } from '@/components/cuttiko/home/VideoCard';
import { DownloadOptions } from '@/components/cuttiko/home/DownloadOptions';
import { ClipSettingsPanel } from '@/components/cuttiko/home/ClipSettingsPanel';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { Source } from '@/lib/cuttiko/shared/types';

/** Home screen: pick a source, tune clip settings, start the job. */
export function HomeScreen(): React.ReactElement {
  const navigate = useAppStore((s) => s.navigate);
  const source = useSourceStore((s) => s.source);
  const meta = useSourceStore((s) => s.meta);
  const tab = useSourceStore((s) => s.tab);
  const ytQuality = useSourceStore((s) => s.ytQuality);
  const ytAudio = useSourceStore((s) => s.ytAudio);
  const clear = useSourceStore((s) => s.clear);
  const clipSettings = useSettingsStore((s) => s.clipSettings);
  const demoMode = useSettingsStore((s) => s.engines.demoMode);
  const engineStatus = useCapabilitiesStore((s) => s.status);
  const begin = useJobStore((s) => s.begin);
  const starting = useJobStore((s) => s.starting);

  const handleClipIt = async (): Promise<void> => {
    if (!source || !meta) return;
    if (clipSettings.maxDuration <= clipSettings.minDuration) {
      toast.error('Settings are invalid — check min/max durations.');
      return;
    }
    // Final descriptor: quality/audio ride along for YouTube downloads and
    // the inspected metadata rides along for disk videos so the pipeline can
    // skip validation/metadata/download entirely.
    const finalSource: Source =
      source.type === 'youtube'
        ? { type: 'youtube', url: source.url, quality: ytQuality, audio: ytAudio }
        : { type: 'local', uploadId: source.uploadId, fileName: source.fileName, meta };
    await begin(finalSource, clipSettings);
    navigate('processing');
  };

  const ctaDisabled = !source || !meta || starting;

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <section className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">Create AI clips</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          Paste a YouTube link or drop a video — Cuttiko transcribes it locally, finds the best moments and cuts them into
          ready-to-post clips.
        </p>
      </section>

      {demoMode ? (
        <button
          type="button"
          onClick={() => navigate('settings')}
          className="flex w-full items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 p-4 text-left transition-colors hover:bg-warning/15"
        >
          <FlaskConical className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
          <span className="min-w-0 text-sm text-foreground">
            Demo mode is on — jobs will use generated sample content. Tap to change in Settings → Engines.
          </span>
        </button>
      ) : engineStatus && !engineStatus.ready ? (
        <button
          type="button"
          onClick={() => navigate('settings')}
          className="flex w-full items-start gap-3 rounded-xl border bg-card p-4 text-left transition-colors hover:bg-accent/30"
        >
          <span aria-hidden="true" className="mt-2 size-2 shrink-0 rounded-full bg-warning" />
          <span className="min-w-0 text-sm text-muted-foreground">
            Local engines aren&apos;t all ready —
            {!engineStatus.llm ? ' Ollama is offline;' : ''}
            {!engineStatus.transcribe ? ' whisper.cpp not found;' : ''}
            {!engineStatus.media ? ' ffmpeg missing;' : ''} tap to configure in Settings → Engines.
          </span>
        </button>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Choose a source</CardTitle>
          <CardDescription>Start from a YouTube link or a video file on this machine.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <SourceTabs />
          {tab === 'youtube' ? <UrlInput /> : <DropZone />}
          {tab === 'youtube' ? <DownloadOptions /> : null}
        </CardContent>
      </Card>

      {source && meta ? (
        <div className="animate-in fade-in slide-in-from-bottom-2 duration-300">
          <VideoCard meta={meta} sourceType={source.type} onClear={() => clear()} />
        </div>
      ) : null}

      <ClipSettingsPanel />

      <section aria-label="Start the job" className="space-y-2">
        <Button
          type="button"
          size="lg"
          className="h-12 w-full text-base sm:w-auto sm:min-w-48"
          disabled={ctaDisabled}
          onClick={() => void handleClipIt()}
        >
          {starting ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Sparkles aria-hidden="true" />}
          {starting ? 'Starting…' : 'Clip it'}
        </Button>
        {!source || !meta ? (
          <p className="text-center text-xs text-muted-foreground">
            Pick a video above to unlock “Clip it”.
          </p>
        ) : null}
      </section>
    </div>
  );
}
