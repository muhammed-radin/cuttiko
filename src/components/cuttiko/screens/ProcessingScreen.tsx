/**
 * ProcessingScreen: live view of the running job — heading with the source
 * title, runtime badge + ticking elapsed timer, a progress card with the
 * overall percentage, progress bar and per-phase detail line, the phase
 * stepper (download is displayed as "skipped" when the pipeline moved past
 * it without real progress, e.g. local uploads), a destructive Alert with
 * the error code badge, collapsible debug and diagnostics copy, a cancel
 * confirmation dialog in the header and a collapsible live log. Routes away
 * when the job settles (400ms beat) or immediately when started from idle.
 *
 * Exports: ProcessingScreen.
 */

'use client';

import { useEffect, useMemo, useReducer, useState } from 'react';
import { AlertTriangle, ChevronDown, Play, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { useAppStore } from '@/stores/cuttiko/app';
import { useJobStore } from '@/stores/cuttiko/job';
import { PHASE_ORDER } from '@/lib/cuttiko/shared/types';
import type { Phase } from '@/lib/cuttiko/shared/types';
import { formatTime } from '@/lib/cuttiko/shared/format';
import { PhaseStepper } from '@/components/cuttiko/processing/PhaseStepper';
import { LiveLog } from '@/components/cuttiko/processing/LiveLog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Progress } from '@/components/ui/progress';
import { cn } from '@/lib/utils';

/** Human labels for each pipeline phase. */
const PHASE_LABELS: Record<Phase, string> = {
  validate: 'Validating source',
  metadata: 'Reading metadata',
  download: 'Downloading video',
  extract: 'Extracting audio',
  transcribe: 'Transcribing speech',
  analyze: 'Finding the best moments',
  cut: 'Cutting clips',
  finalize: 'Finalizing',
};

/** Overall percent below which "download" is considered skipped once past. */
const DOWNLOAD_SKIP_PERCENT = 15;

/** Processing screen: job progress, stepper, cancel, error and log. */
export function ProcessingScreen(): React.ReactElement {
  const navigate = useAppStore((s) => s.navigate);
  const status = useJobStore((s) => s.status);
  const phase = useJobStore((s) => s.phase);
  const percent = useJobStore((s) => s.percent);
  const phasePercent = useJobStore((s) => s.phasePercent);
  const detail = useJobStore((s) => s.detail);
  const runtimeLabel = useJobStore((s) => s.runtimeLabel);
  const elapsedMs = useJobStore((s) => s.elapsedMs);
  const meta = useJobStore((s) => s.meta);
  const error = useJobStore((s) => s.error);
  const logs = useJobStore((s) => s.logs);
  const cancel = useJobStore((s) => s.cancel);
  const resume = useJobStore((s) => s.resume);
  const dismiss = useJobStore((s) => s.dismiss);
  const reset = useJobStore((s) => s.reset);
  const clips = useJobStore((s) => s.clips);
  const transcript = useJobStore((s) => s.transcript);
  const jobId = useJobStore((s) => s.jobId);
  const sourceType = useJobStore((s) => s.sourceType);
  const startedAt = useJobStore((s) => s.startedAt);

  const [logOpen, setLogOpen] = useState(false);
  const [debugOpen, setDebugOpen] = useState(false);
  /** Local 1s re-render tick while the job is running. */
  const [, bumpTick] = useReducer((count: number) => count + 1, 0);

  // Nothing to process while idle — go back to the create flow.
  useEffect(() => {
    if (status === 'idle') navigate('home');
  }, [status, navigate]);

  // Settled outcomes route away after a short beat.
  useEffect(() => {
    if (status === 'complete') {
      const t = window.setTimeout(() => navigate('results'), 400);
      return () => window.clearTimeout(t);
    }
    if (status === 'cancelled') {
      const t = window.setTimeout(() => navigate('home'), 400);
      return () => window.clearTimeout(t);
    }
  }, [status, navigate]);

  // Re-render once per second while running; the elapsed label derives from
  // the wall-clock start time (no ref reads during render), falling back to
  // the authoritative store value when the run has settled.
  useEffect(() => {
    if (status !== 'running') return;
    const id = window.setInterval(bumpTick, 1000);
    return () => window.clearInterval(id);
  }, [status]);

  const shownElapsed =
    status === 'running' && startedAt !== null
      ? Math.max(elapsedMs, Date.now() - startedAt)
      : elapsedMs;

  const completedPhases = useMemo(() => {
    const set = new Set<Phase>();
    if (status === 'complete') {
      for (const p of PHASE_ORDER) set.add(p);
      return set;
    }
    if (phase) {
      const idx = PHASE_ORDER.indexOf(phase);
      for (let i = 0; i < idx; i += 1) set.add(PHASE_ORDER[i]);
    }
    return set;
  }, [phase, status]);

  // Display heuristic: when the pipeline moved past download without any real
  // overall progress, the download phase never ran (local uploads skip it).
  const skippedPhases = useMemo<Phase[]>(() => {
    if (!phase) return [];
    const cur = PHASE_ORDER.indexOf(phase);
    if (sourceType === 'local') {
      // Disk videos never validate/download — mark the pre-extract steps as
      // skipped once the pipeline has moved past them.
      const preDownload: Phase[] = ['validate', 'metadata', 'download'];
      return preDownload.filter((p) => PHASE_ORDER.indexOf(p) < cur);
    }
    if (cur > PHASE_ORDER.indexOf('download') && percent < DOWNLOAD_SKIP_PERCENT) {
      return ['download'];
    }
    return [];
  }, [phase, percent, sourceType]);

  const phases = useMemo(
    () =>
      PHASE_ORDER.map((key) => ({
        key,
        label: PHASE_LABELS[key],
        detail: phase === key && detail ? detail : undefined,
      })),
    [phase, detail],
  );

  const handleBackHome = (): void => {
    reset();
    navigate('home');
  };

  const handleCopyDiagnostics = (): void => {
    const payload = JSON.stringify({ error, logs }, null, 2);
    navigator.clipboard
      .writeText(payload)
      .then(() => toast.success('Diagnostics copied'))
      .catch(() => toast.error('Could not copy diagnostics.'));
  };

  const handleConfirmCancel = (): void => {
    void cancel().then(() => navigate('home'));
  };

  const handleContinue = (): void => {
    void resume();
  };

  const handleDiscard = (): void => {
    void dismiss().then(() => navigate('home'));
  };

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <header className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <h1 className="min-w-0 flex-1 truncate text-2xl font-semibold tracking-tight">
            {meta ? `Processing “${meta.title}”` : 'Processing'}
          </h1>
          {status === 'running' ? (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  aria-label="Cancel job"
                  className="shrink-0 border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
                >
                  <X aria-hidden="true" />
                  Cancel job
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Cancel job?</AlertDialogTitle>
                  <AlertDialogDescription>
                    The current run will stop and temporary files are removed.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Keep running</AlertDialogCancel>
                  <AlertDialogAction
                    className="bg-destructive text-white hover:bg-destructive/90"
                    onClick={handleConfirmCancel}
                  >
                    Cancel job
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Badge variant="secondary">{runtimeLabel}</Badge>
          <span className="text-sm tabular-nums text-muted-foreground">Elapsed {formatTime(shownElapsed)}</span>
        </div>
      </header>

      <Card>
        <CardContent className="space-y-3 p-4 sm:p-6">
          <section aria-label="Progress" className="flex flex-col gap-3">
            <div className="flex items-end justify-between gap-3">
              <span className="text-4xl font-semibold tabular-nums">{percent}%</span>
              <span className="pb-1.5 text-xs text-muted-foreground">{phase ? PHASE_LABELS[phase] : ''}</span>
            </div>
            <Progress value={percent} aria-label="Overall progress" />
            <p aria-live="polite" className="min-h-5 text-sm text-muted-foreground">
              {detail}
            </p>
          </section>
        </CardContent>
      </Card>

      <section aria-label="Phases">
        <PhaseStepper
          phases={phases}
          current={phase}
          completed={completedPhases}
          skipped={skippedPhases}
          phasePercent={phasePercent}
        />
      </section>

      {status === 'interrupted' ? (
        <section aria-label="Interrupted job" className="flex flex-col gap-3">
          <Alert>
            <AlertTriangle />
            <AlertTitle className="flex flex-wrap items-center gap-2">
              <Badge className="bg-warning text-warning-foreground">Interrupted</Badge>
              <span>The run stopped at {percent}% ({phase ? PHASE_LABELS[phase] : 'early stages'})</span>
            </AlertTitle>
            <AlertDescription className="w-full gap-2">
              <p>
                Cuttiko (or the computer) was closed mid-run. Safe resume keeps everything already done
                {clips.length > 0 ? ` — ${clips.length} clip${clips.length === 1 ? '' : 's'} already cut` : ''}
                {transcript ? ', transcript saved' : ''} — and continues the rest. This also works after a
                sudden shutdown: relaunch Cuttiko and continue from here.
              </p>
            </AlertDescription>
          </Alert>
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={handleContinue} className="gap-2">
              <Play aria-hidden="true" />
              Continue where it left off
            </Button>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 aria-hidden="true" />
                  Discard and start over
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Discard this run?</AlertDialogTitle>
                  <AlertDialogDescription>
                    All saved progress for this job is removed permanently, including clips already cut.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Keep it</AlertDialogCancel>
                  <AlertDialogAction
                    className="bg-destructive text-white hover:bg-destructive/90"
                    onClick={handleDiscard}
                  >
                    Discard
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </section>
      ) : null}

      {status === 'error' && error ? (
        <section aria-label="Job error" className="flex flex-col gap-3">
          <Alert variant="destructive">
            <AlertTriangle />
            <AlertTitle className="line-clamp-none flex flex-wrap items-center gap-2">
              <Badge variant="destructive">{error.code}</Badge>
              <span>Failed during {PHASE_LABELS[error.phase]}</span>
            </AlertTitle>
            <AlertDescription className="w-full gap-2">
              <p className="break-words">{error.message}</p>
              {error.debug ? (
                <Collapsible open={debugOpen} onOpenChange={setDebugOpen} className="w-full">
                  <CollapsibleTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 w-full justify-between px-2 text-muted-foreground hover:text-foreground"
                    >
                      Debug details
                      <ChevronDown
                        className={cn('size-4 transition-transform', debugOpen && 'rotate-180')}
                        aria-hidden="true"
                      />
                    </Button>
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <pre className="scrollbar-thin mt-1 max-h-40 overflow-auto rounded-lg border bg-background/60 p-3 font-mono text-xs leading-relaxed text-muted-foreground">
                      {error.debug}
                    </pre>
                  </CollapsibleContent>
                </Collapsible>
              ) : null}
            </AlertDescription>
          </Alert>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={handleBackHome}>
              Back to Home
            </Button>
            {error.phase !== 'validate' && jobId ? (
              <Button type="button" variant="outline" onClick={handleContinue} className="gap-2">
                <Play aria-hidden="true" />
                Resume from checkpoint
              </Button>
            ) : null}
            <Button type="button" variant="outline" onClick={handleCopyDiagnostics}>
              Copy diagnostics
            </Button>
          </div>
        </section>
      ) : null}

      <Collapsible open={logOpen} onOpenChange={setLogOpen}>
        <CollapsibleTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            className="h-10 w-full justify-between text-muted-foreground hover:text-foreground"
          >
            {logOpen ? 'Hide log' : 'Show log'}
            <ChevronDown
              className={cn('size-4 transition-transform', logOpen && 'rotate-180')}
              aria-hidden="true"
            />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <LiveLog logs={logs} />
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
