/**
 * DownloadOptions: YouTube download quality & audio selectors shown on the
 * home screen (before the job starts, i.e. before yt-dlp downloads). Two
 * compact selects — video quality (height cap with graceful fallbacks) and
 * audio track container — persisted in the source store, passed to the job
 * via the youtube Source descriptor and mapped onto the yt-dlp format chain.
 *
 * Exports: DownloadOptions.
 */

'use client';

import { SlidersHorizontal } from 'lucide-react';
import { useSourceStore } from '@/stores/cuttiko/source';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

/** Quality tiers — 'best' = no height cap, others cap video height. */
const QUALITY_ITEMS: readonly { value: string; label: string }[] = [
  { value: 'best', label: 'Best available' },
  { value: '2160', label: '2160p (4K)' },
  { value: '1440', label: '1440p (2K)' },
  { value: '1080', label: '1080p (Full HD)' },
  { value: '720', label: '720p (HD)' },
  { value: '480', label: '480p (SD)' },
  { value: '360', label: '360p (low data)' },
];

/** Audio container options — 'best' pairs with whatever yt-dlp picks. */
const AUDIO_ITEMS: readonly { value: string; label: string }[] = [
  { value: 'best', label: 'Best (auto)' },
  { value: 'm4a', label: 'M4A / AAC' },
  { value: 'opus', label: 'Opus (smaller)' },
];

/** Quality & audio selectors for the upcoming YouTube download. */
export function DownloadOptions(): React.ReactElement {
  const ytQuality = useSourceStore((s) => s.ytQuality);
  const ytAudio = useSourceStore((s) => s.ytAudio);
  const setYtQuality = useSourceStore((s) => s.setYtQuality);
  const setYtAudio = useSourceStore((s) => s.setYtAudio);

  return (
    <section
      aria-label="Download quality and audio options"
      className="rounded-lg border border-border bg-muted/30 p-4"
    >
      <div className="mb-3 flex items-center gap-2 text-sm font-medium">
        <SlidersHorizontal className="size-4 text-muted-foreground" aria-hidden="true" />
        Download options
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="yt-quality">Video quality</Label>
          <Select value={ytQuality} onValueChange={(v) => setYtQuality(v as typeof ytQuality)}>
            <SelectTrigger id="yt-quality" aria-label="Video quality" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {QUALITY_ITEMS.map((q) => (
                <SelectItem key={q.value} value={q.value}>
                  {q.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">Higher tiers download slower — streams fall back automatically when unavailable.</p>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="yt-audio">Audio track</Label>
          <Select value={ytAudio} onValueChange={(v) => setYtAudio(v as typeof ytAudio)}>
            <SelectTrigger id="yt-audio" aria-label="Audio track" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {AUDIO_ITEMS.map((a) => (
                <SelectItem key={a.value} value={a.value}>
                  {a.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">Speech is always transcribed from the downloaded track.</p>
        </div>
      </div>
    </section>
  );
}
