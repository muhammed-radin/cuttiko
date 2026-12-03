/**
 * ExportDialog: pick aspect / captions / quality and export a single clip or
 * all clips of the finished job. Rendering happens locally (ffmpeg on this
 * machine); the resulting files are downloaded through the browser with
 * spaced-out anchor clicks. Progress is surfaced via toast.promise.
 *
 * Exports: ExportDialog.
 */

'use client';

import * as React from 'react';
import { Loader2, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { cuttikoApi } from '@/lib/cuttiko/client/api';
import { useJobStore } from '@/stores/cuttiko/job';
import { useSettingsStore } from '@/stores/cuttiko/settings';
import type { ExportOptions, ExportResult } from '@/lib/cuttiko/shared/types';

const ASPECTS: readonly ExportOptions['aspect'][] = ['original', 'vertical'];
const CAPTION_MODES: readonly ExportOptions['captions'][] = ['none', 'srt', 'burned', 'both'];
const HEIGHTS: readonly ExportOptions['maxHeight'][] = [480, 720, 1080, 2160];

const ASPECT_LABELS: Record<ExportOptions['aspect'], string> = {
  original: 'Original (fast)',
  vertical: '9:16 vertical (re-encode)',
};

const CAPTION_LABELS: Record<ExportOptions['captions'], string> = {
  none: 'None',
  srt: 'SRT file',
  burned: 'Burned-in',
  both: 'Both (SRT + burned)',
};

interface ExportDialogProps {
  /** Controlled open state. */
  open: boolean;
  /** Open-state change handler. */
  onOpenChange: (v: boolean) => void;
  /** Export a single clip or every clip of the job. */
  target: 'one' | 'all';
  /** Clip id when target is 'one'. */
  clipId?: string;
}

/**
 * Trigger one hidden-anchor browser download for a media URL.
 *
 * @param url Media URL (the download flag is appended here).
 */
function clickDownload(url: string): void {
  const a = document.createElement('a');
  a.href = url.includes('?') ? `${url}&download=1` : `${url}?download=1`;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/**
 * Download every exported artifact, spacing clicks so browsers do not block
 * the burst (multi-download protection).
 *
 * @param results Export results to download.
 * @param includeSrt Whether sidecar SRT files should be fetched too.
 */
function downloadAll(results: readonly ExportResult[], includeSrt: boolean): void {
  const urls: string[] = [];
  for (const r of results) {
    urls.push(r.downloadUrl);
    if (includeSrt && r.srtId) urls.push(`/api/media/${r.srtId}`);
  }
  urls.forEach((url, i) => {
    window.setTimeout(() => clickDownload(url), i * 400);
  });
}

/**
 * ExportDialog: options form seeded from the persisted export defaults
 * (changes write straight back), plus the export action + download toast.
 */
export function ExportDialog({ open, onOpenChange, target, clipId }: ExportDialogProps): React.ReactElement {
  const exportDefaults = useSettingsStore((s) => s.exportDefaults);
  const updateExportDefaults = useSettingsStore((s) => s.updateExportDefaults);
  const jobId = useJobStore((s) => s.jobId);
  const clipCount = useJobStore((s) => s.clips.length);

  const [aspect, setAspect] = React.useState<ExportOptions['aspect']>(exportDefaults.aspect);
  const [captions, setCaptions] = React.useState<ExportOptions['captions']>(exportDefaults.captions);
  const [maxHeight, setMaxHeight] = React.useState<ExportOptions['maxHeight']>(exportDefaults.maxHeight);
  const [exporting, setExporting] = React.useState(false);

  // Seed the form from the persisted defaults each time the dialog opens.
  React.useEffect(() => {
    if (!open) return;
    setAspect(exportDefaults.aspect);
    setCaptions(exportDefaults.captions);
    setMaxHeight(exportDefaults.maxHeight);
    setExporting(false);
  }, [open]); // defaults are snapshotted at open-time on purpose

  const reencode = aspect === 'vertical' || captions === 'burned' || captions === 'both';

  const handleExport = (): void => {
    if (exporting) return;

    const options: ExportOptions = { aspect, captions, maxHeight, outputDir: exportDefaults.outputDir };
    let promise: Promise<ExportResult | ExportResult[]>;
    if (target === 'all') {
      if (!jobId) {
        toast.error('No finished job to export.');
        return;
      }
      promise = cuttikoApi.exportAll(jobId, options);
    } else {
      if (!clipId) {
        toast.error('No clip selected for export.');
        return;
      }
      promise = cuttikoApi.exportOne(clipId, options);
    }

    setExporting(true);
    const includeSrt = captions === 'srt' || captions === 'both';
    toast.promise(promise, {
      loading: target === 'all' ? 'Exporting all clips…' : 'Exporting clip…',
      success: (data) => {
        const results = Array.isArray(data) ? data : [data];
        setExporting(false);
        onOpenChange(false);
        return {
          message: 'Export ready',
          description: `${results.length} file${results.length === 1 ? '' : 's'} rendered locally.`,
          action: {
            label: 'Download',
            onClick: () => downloadAll(results, includeSrt),
          },
        };
      },
      error: (e: unknown) => {
        setExporting(false);
        return e instanceof Error ? e.message : 'Export failed';
      },
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] gap-0 overflow-y-auto p-4 sm:max-w-lg sm:p-6 scrollbar-thin">
        <DialogHeader className="gap-1.5">
          <DialogTitle className="text-lg font-semibold tracking-tight">
            {target === 'all' ? 'Export all clips' : 'Export clip'}
          </DialogTitle>
          <DialogDescription>
            Choose how the video is rendered. Exports render on this machine
            {target === 'all' ? ` — all ${clipCount} ${clipCount === 1 ? 'clip' : 'clips'}` : ''}, then download
            here.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4 py-4">
          <div className="flex flex-col gap-2">
            <Label id="export-aspect-label">Aspect</Label>
            <RadioGroup
              aria-labelledby="export-aspect-label"
              value={aspect}
              onValueChange={(v) => {
                const next = ASPECTS.find((a) => a === v);
                if (!next) return;
                setAspect(next);
                void updateExportDefaults({ aspect: next });
              }}
              className="grid grid-cols-1 gap-3 sm:grid-cols-2"
            >
              {ASPECTS.map((a) => (
                <label
                  key={a}
                  className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-border px-3 py-2 transition-colors has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/5"
                >
                  <RadioGroupItem value={a} />
                  <span className="text-sm">{ASPECT_LABELS[a]}</span>
                </label>
              ))}
            </RadioGroup>
          </div>

          <Separator />

          <div className="flex flex-col gap-2">
            <Label id="export-captions-label">Captions</Label>
            <RadioGroup
              aria-labelledby="export-captions-label"
              value={captions}
              onValueChange={(v) => {
                const next = CAPTION_MODES.find((c) => c === v);
                if (!next) return;
                setCaptions(next);
                void updateExportDefaults({ captions: next });
              }}
              className="grid grid-cols-1 gap-3 sm:grid-cols-2"
            >
              {CAPTION_MODES.map((c) => (
                <label
                  key={c}
                  className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-border px-3 py-2 transition-colors has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/5"
                >
                  <RadioGroupItem value={c} />
                  <span className="text-sm">{CAPTION_LABELS[c]}</span>
                </label>
              ))}
            </RadioGroup>
          </div>

          <Separator />

          <div className="flex flex-col gap-2">
            <Label htmlFor="export-quality">Quality</Label>
            <Select
              value={String(maxHeight)}
              onValueChange={(v) => {
                const next = HEIGHTS.find((h) => String(h) === v);
                if (!next) return;
                setMaxHeight(next);
                void updateExportDefaults({ maxHeight: next });
              }}
            >
              <SelectTrigger id="export-quality" aria-label="Maximum resolution" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {HEIGHTS.map((h) => (
                  <SelectItem key={h} value={String(h)}>
                    {h}p
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <Separator />

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="export-output-dir">Output folder (local)</Label>
            <Input
              id="export-output-dir"
              value={exportDefaults.outputDir}
              readOnly
              className="font-mono text-xs"
              aria-readonly="true"
            />
            <p className="text-xs text-muted-foreground">
              Files are written to this local folder; the download is delivered through your browser.
            </p>
          </div>

          {reencode && (
            <Alert role="status" className="border-warning/40 bg-warning/10 text-warning">
              <TriangleAlert aria-hidden />
              <AlertTitle>Re-encode required</AlertTitle>
              <AlertDescription className="text-warning/90">
                Vertical aspect or burned-in captions re-render the video with ffmpeg — exports take a bit longer.
              </AlertDescription>
            </Alert>
          )}
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={exporting}>
            Cancel
          </Button>
          <Button onClick={handleExport} disabled={exporting} aria-label="Export">
            {exporting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            Export
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
