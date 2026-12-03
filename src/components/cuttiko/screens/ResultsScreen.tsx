/**
 * ResultsScreen: finished-job view — summary header (title, clip-count and
 * duration meta, bulk export), the responsive ClipGrid, trim/export wiring,
 * and an optional transcript viewer in a Card with a ScrollArea.
 * Mounts only for a completed job; otherwise bounces back to Home.
 *
 * Exports: ResultsScreen.
 */

'use client';

import * as React from 'react';
import { ArrowLeft, ChevronDown, Clock, Clapperboard, PackageCheck } from 'lucide-react';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Skeleton } from '@/components/ui/skeleton';
import { ClipGrid } from '@/components/cuttiko/results/ClipGrid';
import { ExportDialog } from '@/components/cuttiko/ExportDialog';
import { TrimSheet } from '@/components/cuttiko/results/TrimSheet';
import { formatClock } from '@/lib/cuttiko/shared/format';
import { cuttikoApi } from '@/lib/cuttiko/client/api';
import { useAppStore } from '@/stores/cuttiko/app';
import { useJobStore } from '@/stores/cuttiko/job';
import type { Clip } from '@/lib/cuttiko/shared/types';

/** How many transcript segments the inline viewer shows. */
const TRANSCRIPT_SEGMENT_LIMIT = 40;

/**
 * ResultsScreen: browse, re-trim and export every clip of the last job.
 */
export function ResultsScreen(): React.ReactElement {
  const status = useJobStore((s) => s.status);
  const clips = useJobStore((s) => s.clips);
  const meta = useJobStore((s) => s.meta);
  const transcript = useJobStore((s) => s.transcript);
  const dismiss = useJobStore((s) => s.dismiss);
  const patchClip = useJobStore((s) => s.patchClip);
  const navigate = useAppStore((s) => s.navigate);

  const [trimClip, setTrimClip] = React.useState<Clip | null>(null);
  const [trimOpen, setTrimOpen] = React.useState(false);
  const [exportTarget, setExportTarget] = React.useState<'one' | 'all'>('one');
  const [exportClip, setExportClip] = React.useState<Clip | null>(null);
  const [exportOpen, setExportOpen] = React.useState(false);

  // Mount guard: results only exist for a completed job with clips.
  React.useEffect(() => {
    if (status !== 'complete' || clips.length === 0) navigate('home');
  }, [status, clips.length, navigate]);

  if (status !== 'complete' || clips.length === 0 || !meta) {
    // Brief skeleton flash before the mount guard bounces back to Home.
    return (
      <div className="mx-auto flex max-w-6xl flex-col gap-6" role="status" aria-label="Loading results">
        <div className="flex flex-col gap-3">
          <Skeleton className="h-7 w-3/4 sm:w-1/2" />
          <Skeleton className="h-5 w-1/3" />
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
              <Skeleton className="aspect-video w-full rounded-lg" />
              <Skeleton className="h-5 w-3/4" />
              <Skeleton className="h-4 w-full" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  const handleNewClip = (): void => {
    void dismiss();
    navigate('home');
  };

  const handleTrimSave = async (start: number, end: number): Promise<void> => {
    if (!trimClip) return;
    const res = await cuttikoApi.retrim(trimClip.id, start, end);
    patchClip(res.clip);
    toast.success('Clip re-trimmed');
    setTrimOpen(false);
  };

  const segments = transcript ? transcript.segments.slice(0, TRANSCRIPT_SEGMENT_LIMIT) : [];

  return (
    <div className="mx-auto max-w-6xl animate-in fade-in slide-in-from-bottom-2 space-y-6 duration-300">
      {/* ── Summary header ──────────────────────────────────────── */}
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="min-w-0 space-y-1">
          <h1 className="line-clamp-2 text-2xl font-semibold tracking-tight">{meta.title}</h1>
          <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <Clapperboard className="h-3.5 w-3.5" aria-hidden />
              {clips.length} {clips.length === 1 ? 'clip' : 'clips'}
            </span>
            <span className="flex items-center gap-1.5 font-mono tabular-nums">
              <Clock className="h-3.5 w-3.5" aria-hidden />
              {meta.durationLabel}
            </span>
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-3">
          <Button
            onClick={() => {
              setExportTarget('all');
              setExportOpen(true);
            }}
            aria-label="Export all clips"
          >
            <PackageCheck className="h-4 w-4" aria-hidden /> Export all
          </Button>
          <Button variant="outline" onClick={handleNewClip} aria-label="Start a new clip job">
            <ArrowLeft className="h-4 w-4" aria-hidden /> New clip
          </Button>
        </div>
      </header>

      {/* ── Clip grid ───────────────────────────────────────────── */}
      <ClipGrid
        clips={clips}
        onTrim={(c) => {
          setTrimClip(c);
          setTrimOpen(true);
        }}
        onExport={(c) => {
          setExportTarget('one');
          setExportClip(c);
          setExportOpen(true);
        }}
      />

      {/* ── Transcript viewer ───────────────────────────────────── */}
      {segments.length > 0 && (
        <Collapsible className="group">
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="min-h-9 text-muted-foreground"
              aria-label="Toggle transcript"
            >
              View transcript
              <ChevronDown
                className="h-4 w-4 transition-transform group-data-[state=open]:rotate-180"
                aria-hidden
              />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <Card className="mt-3 gap-4 p-4 sm:p-6">
              <CardHeader className="px-0">
                <CardTitle className="text-base">Transcript</CardTitle>
                <CardDescription>
                  Whisper.cpp output — showing the first {TRANSCRIPT_SEGMENT_LIMIT} segments.
                </CardDescription>
                {transcript?.language ? (
                  <CardAction>
                    <Badge variant="outline" className="uppercase">
                      {transcript.language}
                    </Badge>
                  </CardAction>
                ) : null}
              </CardHeader>
              <CardContent className="px-0">
                <ScrollArea className="max-h-96 rounded-lg border border-border bg-muted/30">
                  <ul className="flex flex-col gap-1.5 p-4">
                    {segments.map((s, i) => (
                      <li key={`${s.start}-${i}`} className="flex gap-3 text-sm">
                        <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                          [{formatClock(s.start)}]
                        </span>
                        <span className="min-w-0 flex-1 text-foreground/90">{s.text}</span>
                      </li>
                    ))}
                  </ul>
                </ScrollArea>
              </CardContent>
            </Card>
          </CollapsibleContent>
        </Collapsible>
      )}

      {/* ── Trim / export wiring ────────────────────────────────── */}
      {trimClip && (
        <TrimSheet clip={trimClip} open={trimOpen} onOpenChange={setTrimOpen} onSave={handleTrimSave} />
      )}

      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        target={exportTarget}
        clipId={exportTarget === 'one' ? exportClip?.id : undefined}
      />
    </div>
  );
}
