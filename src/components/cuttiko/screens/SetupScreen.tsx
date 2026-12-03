/**
 * SetupScreen: the engine & model installer page.
 *
 * For every pipeline engine (FFmpeg, yt-dlp, whisper.cpp, whisper model,
 * Ollama server, Ollama model) the user gets exactly the promised flow:
 * found → "Continue" moves to the next step; missing → "Install via
 * Cuttiko" (in-app download with live progress) or "Manual setup"
 * (instructions + path field, re-probed instantly).
 *
 * All engines stay LOCAL. Downloads come from official upstream releases
 * and land inside .cuttiko/bin + .cuttiko/models.
 *
 * Exports: SetupScreen.
 */

'use client';

import * as React from 'react';
import {
  ArrowRight,
  CheckCircle2,
  CircleAlert,
  Cpu,
  Download,
  ExternalLink,
  FileAudio,
  Loader2,
  MessageSquare,
  Play,
  RefreshCw,
  Server,
  Square,
  Terminal,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { toast } from 'sonner';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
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
import { Progress } from '@/components/ui/progress';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { bytesHuman } from '@/lib/cuttiko/shared/format';
import {
  INSTALL_TARGETS,
  OLLAMA_MODEL_CHOICES,
  WHISPER_MODEL_CHOICES,
} from '@/lib/cuttiko/shared/installer';
import type { InstallTarget, SetupStatus } from '@/lib/cuttiko/shared/installer';
import { useAppStore } from '@/stores/cuttiko/app';
import { useSettingsStore } from '@/stores/cuttiko/settings';
import { useSetupStore } from '@/stores/cuttiko/setup';
import { cn } from '@/lib/utils';

/** Icon per install step. */
const STEP_ICONS: Record<InstallTarget, LucideIcon> = {
  ffmpeg: Wrench,
  ytdlp: Download,
  'whisper-bin': FileAudio,
  'whisper-model': Cpu,
  'ollama-server': Server,
  'ollama-model': MessageSquare,
};

/** Derived display state of one setup step. */
interface StepState {
  found: boolean;
  optional: boolean;
  badge: string;
  badgeTone: 'ok' | 'missing' | 'warn' | 'busy';
  detail: string;
}

/**
 * Derive one step's display state from the granular setup probes.
 *
 * @param target Install target.
 * @param status Live probe payload.
 * @returns Display state.
 */
function deriveStep(target: InstallTarget, status: SetupStatus): StepState {
  switch (target) {
    case 'ffmpeg': {
      const ok = status.ffmpeg.found && status.ffprobe.found;
      return {
        found: ok,
        optional: false,
        badge: ok ? 'Found' : 'Missing',
        badgeTone: ok ? 'ok' : 'missing',
        detail: ok ? `${status.ffmpeg.detail} · ${status.ffprobe.detail}` : 'ffmpeg or ffprobe is not installed',
      };
    }
    case 'ytdlp':
      return {
        found: status.ytdlp.found,
        optional: true,
        badge: status.ytdlp.found ? 'Found' : 'Missing',
        badgeTone: status.ytdlp.found ? 'ok' : 'warn',
        detail: status.ytdlp.found ? status.ytdlp.detail : 'Needed only for YouTube sources — local files work without it',
      };
    case 'whisper-bin':
      return {
        found: status.whisperBin.found,
        optional: false,
        badge: status.whisperBin.found ? 'Found' : 'Missing',
        badgeTone: status.whisperBin.found ? 'ok' : 'missing',
        detail: status.whisperBin.found ? status.whisperBin.detail : 'The local speech-to-text engine',
      };
    case 'whisper-model':
      return {
        found: status.whisperModel.found,
        optional: false,
        badge: status.whisperModel.found ? 'Found' : 'Missing',
        badgeTone: status.whisperModel.found ? 'ok' : 'missing',
        detail: status.whisperModel.found ? status.whisperModel.detail : 'No ggml model downloaded yet',
      };
    case 'ollama-server':
      return {
        found: status.ollama.reachable,
        optional: false,
        badge: status.ollama.reachable ? 'Running' : status.ollama.binaryPresent ? 'Installed — not running' : 'Missing',
        badgeTone: status.ollama.reachable ? 'ok' : status.ollama.binaryPresent ? 'warn' : 'missing',
        detail: status.ollama.reachable ? status.ollama.detail : `No Ollama server answering at ${status.ollama.url}`,
      };
    case 'ollama-model': {
      const has = status.ollama.reachable && status.ollama.models.length > 0;
      return {
        found: has,
        optional: false,
        badge: has ? 'Found' : 'Missing',
        badgeTone: has ? 'ok' : 'missing',
        detail: has
          ? `${status.ollama.models.length} model${status.ollama.models.length === 1 ? '' : 's'}: ${status.ollama.models.slice(0, 3).map((m) => m.name).join(', ')}`
          : 'No chat model pulled yet',
      };
    }
  }
}

/**
 * Whether the resolved probe was auto-managed by Cuttiko (downloaded /
 * started by the in-app installer).
 */
function probeManaged(target: InstallTarget, status: SetupStatus): boolean {
  switch (target) {
    case 'ffmpeg':
      return Boolean(status.ffmpeg.managed || status.ffprobe.managed);
    case 'ytdlp':
      return Boolean(status.ytdlp.managed);
    case 'whisper-bin':
      return Boolean(status.whisperBin.managed);
    case 'whisper-model':
      return Boolean(status.whisperModel.managed);
    case 'ollama-server':
    case 'ollama-model':
      return Boolean(status.ollama.managed);
  }
}

/** Manual setup content per target. */
const MANUAL_DOCS: Record<InstallTarget, { title: string; lines: string[]; link?: { label: string; href: string } }> = {
  ffmpeg: {
    title: 'Install FFmpeg manually',
    lines: [
      'macOS: brew install ffmpeg',
      'Debian/Ubuntu: sudo apt install ffmpeg',
      'Windows: download a static build and unzip it anywhere',
    ],
    link: { label: 'ffmpeg.org/download', href: 'https://ffmpeg.org/download.html' },
  },
  ytdlp: {
    title: 'Install yt-dlp manually',
    lines: [
      'macOS: brew install yt-dlp',
      'Debian/Ubuntu or any Python machine: pip install yt-dlp',
      'Windows: download yt-dlp.exe from the releases page',
    ],
    link: { label: 'github.com/yt-dlp/yt-dlp/releases', href: 'https://github.com/yt-dlp/yt-dlp/releases' },
  },
  'whisper-bin': {
    title: 'Install whisper.cpp manually',
    lines: [
      'git clone https://github.com/ggml-org/whisper.cpp',
      'cd whisper.cpp && cmake -B build && cmake --build build --target whisper-cli -j',
      'macOS: brew install whisper-cpp',
    ],
    link: { label: 'github.com/ggml-org/whisper.cpp', href: 'https://github.com/ggml-org/whisper.cpp' },
  },
  'whisper-model': {
    title: 'Add a ggml model manually',
    lines: [
      'Download any ggml model from the official whisper.cpp repo',
      'Place it in .cuttiko/models/ (or pick the exact file below)',
      'Example: curl -L -o .cuttiko/models/ggml-base.bin "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin?download=true"',
    ],
    link: { label: 'huggingface.co/ggerganov/whisper.cpp', href: 'https://huggingface.co/ggerganov/whisper.cpp' },
  },
  'ollama-server': {
    title: 'Install Ollama manually',
    lines: [
      'Download the official installer for your OS from ollama.com/download',
      'Windows/macOS: run the installer — it starts the server automatically',
      'Linux: curl -fsSL https://ollama.com/install.sh | sh  (then `ollama serve`)',
    ],
    link: { label: 'ollama.com/download', href: 'https://ollama.com/download' },
  },
  'ollama-model': {
    title: 'Pull a model manually',
    lines: [
      'With Ollama running, open a terminal and run:',
      'ollama pull llama3.2:3b',
      'Cuttiko will auto-detect any model you pull.',
    ],
    link: { label: 'ollama.com/library', href: 'https://ollama.com/library' },
  },
};

/** Status badge for one step: outline chip with a semantic status icon. */
function StatusBadge({ state }: { state: StepState }): React.ReactElement {
  const icon =
    state.badgeTone === 'ok' ? (
      <CheckCircle2 className="h-3.5 w-3.5 text-success" aria-hidden />
    ) : state.badgeTone === 'warn' ? (
      <CircleAlert className="h-3.5 w-3.5 text-warning" aria-hidden />
    ) : state.badgeTone === 'busy' ? (
      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
    ) : (
      <XCircle className="h-3.5 w-3.5 text-destructive" aria-hidden />
    );
  return (
    <Badge variant="outline" className="shrink-0 gap-1.5 font-medium">
      {icon}
      {state.badge}
    </Badge>
  );
}

/**
 * SetupScreen: step-by-step engine & model installer.
 */
export function SetupScreen(): React.ReactElement {
  const navigate = useAppStore((s) => s.navigate);
  const updateEngines = useSettingsStore((s) => s.updateEngines);

  const status = useSetupStore((s) => s.status);
  const loading = useSetupStore((s) => s.loading);
  const task = useSetupStore((s) => s.task);
  const whisperModelFile = useSetupStore((s) => s.whisperModelFile);
  const ollamaModelTag = useSetupStore((s) => s.ollamaModelTag);
  const manualTarget = useSetupStore((s) => s.manualTarget);
  const refresh = useSetupStore((s) => s.refresh);
  const startInstall = useSetupStore((s) => s.startInstall);
  const cancelInstall = useSetupStore((s) => s.cancelInstall);
  const pollTask = useSetupStore((s) => s.pollTask);
  const setManualTarget = useSetupStore((s) => s.setManualTarget);
  const setSelection = useSetupStore((s) => s.setSelection);

  const [activeStep, setActiveStep] = React.useState(0);

  // Initial probe + re-attach to a running install after reload.
  React.useEffect(() => {
    void refresh();
    void pollTask();
  }, [refresh, pollTask]);

  // Track the first missing step once probes land (guide the user).
  React.useEffect(() => {
    if (!status) return;
    const firstMissing = INSTALL_TARGETS.findIndex((t) => {
      const st = deriveStep(t.target, status);
      return !st.found;
    });
    if (firstMissing >= 0) setActiveStep(firstMissing);
  }, [status?.checkedAt]);

  const running = task?.status === 'running';
  const allRequired =
    status !== null &&
    INSTALL_TARGETS.every((t) => {
      if (t.target === 'ytdlp') return true; // optional
      return deriveStep(t.target, status).found;
    });

  const requiredReady = status
    ? INSTALL_TARGETS.filter((t) => t.target !== 'ytdlp' && deriveStep(t.target, status).found).length
    : 0;
  const requiredTotal = INSTALL_TARGETS.length - 1;

  const handleInstall = async (target: InstallTarget): Promise<void> => {
    await startInstall(target);
    toast.info(`Installing ${INSTALL_TARGETS.find((t) => t.target === target)?.name ?? target}…`);
  };

  const handleTaskDoneNavigation = React.useCallback(
    (target: InstallTarget): void => {
      const idx = INSTALL_TARGETS.findIndex((t) => t.target === target);
      if (idx === activeStep && idx < INSTALL_TARGETS.length - 1) setActiveStep(idx + 1);
    },
    [activeStep],
  );

  // Auto-advance when an install finishes successfully on the active step.
  const lastDoneRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (task?.status === 'done' && lastDoneRef.current !== task.updatedAt) {
      lastDoneRef.current = task.updatedAt;
      toast.success('Installed', { description: task.detail });
      handleTaskDoneNavigation(task.target);
    }
  }, [task, handleTaskDoneNavigation]);

  // Toast immediately when an install fails (visible even when scrolled away).
  const lastErrorToastRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (task?.status === 'error' && lastErrorToastRef.current !== task.updatedAt) {
      lastErrorToastRef.current = task.updatedAt;
      toast.error('Install failed', { description: (task.error ?? task.detail).slice(0, 220) });
    }
    if (task?.status === 'cancelled' && lastErrorToastRef.current !== task.updatedAt) {
      lastErrorToastRef.current = task.updatedAt;
      toast.info('Install cancelled');
    }
  }, [task]);

  const enableDemo = async (): Promise<void> => {
    await updateEngines({ demoMode: true });
    toast.success('Demo mode enabled', { description: 'The full pipeline runs with generated sample content — no engines needed.' });
    navigate('home');
  };

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 pb-10 animate-in fade-in slide-in-from-bottom-2 duration-300">
      {/* ── Header ─────────────────────────────────────────────── */}
      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold tracking-tight">Engines &amp; models</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Found it? Continue to the next step. Missing? Install via Cuttiko — or set it up manually.
            </p>
          </div>
          <Button
            variant="outline"
            onClick={() => void refresh()}
            disabled={loading || running}
            aria-label="Re-check all engines"
          >
            <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} aria-hidden />
            Re-check all
          </Button>
        </div>
      </header>

      {/* ── Readiness summary ──────────────────────────────────── */}
      {status && (
        <Card className="gap-3 p-4" role="status">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium">
              {requiredReady} of {requiredTotal} ready
            </p>
            <span className="text-xs text-muted-foreground">yt-dlp is optional and not counted</span>
          </div>
          <Progress
            value={Math.round((requiredReady / requiredTotal) * 100)}
            className="h-2"
            aria-label="Required engines ready"
          />
        </Card>
      )}
      {status && allRequired && (
        <Alert>
          <CheckCircle2 className="text-success" aria-hidden />
          <AlertTitle>All engines ready</AlertTitle>
          <AlertDescription className="flex flex-col gap-3">
            <span>Cuttiko will run 100% on this machine — transcription, analysis and cutting all stay local.</span>
            <span>
              <Button onClick={() => navigate('home')}>Start clipping</Button>
            </span>
          </AlertDescription>
        </Alert>
      )}

      {/* ── Steps ──────────────────────────────────────────────── */}
      <ol className="relative flex flex-col gap-4" aria-label="Setup steps">
        <span aria-hidden className="absolute left-3.5 top-6 bottom-6 w-px bg-border" />
        {INSTALL_TARGETS.map((meta, idx) => {
          if (!status) {
            return (
              <li key={meta.id}>
                <Skeleton className="h-24 w-full rounded-xl" aria-label={`Loading ${meta.name}`} />
              </li>
            );
          }
          const state = deriveStep(meta.target, status);
          const isActive = idx === activeStep;
          const stepTask = task?.target === meta.target ? task : null;
          const installing = stepTask?.status === 'running';
          const Icon = STEP_ICONS[meta.target];

          return (
            <li key={meta.id} className="relative flex items-start gap-4" aria-current={isActive ? 'step' : undefined}>
              <span
                aria-hidden
                className={cn(
                  'grid h-7 w-7 shrink-0 place-items-center rounded-full border text-xs font-medium transition-colors',
                  state.found
                    ? 'border-transparent bg-primary text-primary-foreground'
                    : isActive
                      ? 'border-primary text-foreground'
                      : 'border-transparent bg-muted text-muted-foreground',
                )}
              >
                {idx + 1}
              </span>
              <Card className={cn('min-w-0 flex-1 gap-3 p-4 sm:p-5', isActive && 'border-primary/40')}>
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <h3 className="text-sm font-medium">{meta.name}</h3>
                    <StatusBadge state={state} />
                    {!meta.required && !state.found && (
                      <Badge variant="outline" className="text-muted-foreground">Optional</Badge>
                    )}
                    {state.found && probeManaged(meta.target, status) && (
                      <Badge variant="secondary">Managed by Cuttiko</Badge>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">{meta.role}</p>
                  <p className="truncate font-mono text-xs text-muted-foreground" title={state.detail}>
                    {state.detail}
                  </p>
                </div>

                {/* Install progress */}
                {stepTask && stepTask.status === 'running' && (
                  <div className="flex flex-col gap-2 border-t border-border pt-3">
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden />
                      <span className="min-w-0 flex-1">{stepTask.detail}</span>
                    </div>
                    <div className="flex items-center gap-3">
                      <Progress
                        value={stepTask.percent ?? null}
                        className="h-2 flex-1"
                        aria-label={`${meta.name} install progress`}
                      />
                      <Button variant="outline" size="sm" className="shrink-0" onClick={() => void cancelInstall()}>
                        <X className="h-4 w-4" aria-hidden />
                        Cancel
                      </Button>
                    </div>
                    {stepTask.receivedBytes > 0 && (
                      <p className="font-mono text-xs tabular-nums text-muted-foreground">
                        {bytesHuman(stepTask.receivedBytes)}
                        {stepTask.totalBytes ? ` / ${bytesHuman(stepTask.totalBytes)}` : ''}
                      </p>
                    )}
                  </div>
                )}

                {/* Install failed */}
                {stepTask && stepTask.status === 'error' && (
                  <Alert variant="destructive">
                    <CircleAlert aria-hidden />
                    <AlertTitle>Install failed</AlertTitle>
                    <AlertDescription className="flex flex-col gap-2">
                      <span className="whitespace-pre-line break-words">{stepTask.error ?? stepTask.detail}</span>
                      <span className="flex flex-wrap gap-2">
                        <Button size="sm" variant="outline" onClick={() => void handleInstall(meta.target)}>
                          Try again
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setManualTarget(meta.target)}>
                          Manual install
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => void refresh()}>
                          <RefreshCw className="h-4 w-4" aria-hidden />
                          Re-check
                        </Button>
                      </span>
                    </AlertDescription>
                  </Alert>
                )}

                {/* Install cancelled */}
                {stepTask && stepTask.status === 'cancelled' && (
                  <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
                    <CircleAlert className="h-4 w-4 shrink-0 text-warning" aria-hidden />
                    <span className="min-w-0 whitespace-pre-line break-words">{stepTask.error ?? stepTask.detail}</span>
                  </p>
                )}

                {/* Installed via Cuttiko */}
                {stepTask && stepTask.status === 'done' && (
                  <div className="flex flex-col gap-1 border-t border-border pt-3">
                    <Badge variant="outline" className="w-fit gap-1.5">
                      <CheckCircle2 className="h-3.5 w-3.5 text-success" aria-hidden />
                      Installed via Cuttiko
                    </Badge>
                    {stepTask.resultPath && (
                      <p className="break-all font-mono text-xs text-muted-foreground">{stepTask.resultPath}</p>
                    )}
                  </div>
                )}

                {/* Actions */}
                {!installing && (
                  <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                    {!state.found && (
                      <>
                        <Button
                          size="lg"
                          onClick={() => void handleInstall(meta.target)}
                          disabled={running || !meta.installable}
                        >
                          <Download className="h-4 w-4" aria-hidden />
                          Install via Cuttiko
                        </Button>
                        <Button size="lg" variant="outline" onClick={() => setManualTarget(meta.target)}>
                          <Terminal className="h-4 w-4" aria-hidden />
                          Manual install
                        </Button>
                      </>
                    )}

                    {/* Model selection for installable models */}
                    {meta.target === 'whisper-model' && !state.found && (
                      <Select value={whisperModelFile} onValueChange={(v) => setSelection({ whisperModelFile: v })}>
                        <SelectTrigger size="sm" className="w-full sm:w-44" aria-label="Whisper model">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {WHISPER_MODEL_CHOICES.map((m) => (
                            <SelectItem key={m.file} value={m.file}>
                              {m.label} · {m.sizeLabel}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                    {meta.target === 'ollama-model' && !state.found && (
                      <Select value={ollamaModelTag} onValueChange={(v) => setSelection({ ollamaModelTag: v })}>
                        <SelectTrigger size="sm" className="w-full sm:w-60" aria-label="Ollama model">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {OLLAMA_MODEL_CHOICES.map((m) => (
                            <SelectItem key={m.tag} value={m.tag}>
                              {m.label} · {m.sizeLabel} — {m.hint}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}

                    {/* Ollama server lifecycle extras */}
                    {meta.target === 'ollama-server' && !state.found && status.ollama.binaryPresent && (
                      <Button
                        size="lg"
                        variant="secondary"
                        onClick={async () => {
                          try {
                            const res = await import('@/lib/cuttiko/client/api').then((m) => m.cuttikoApi.ollamaManage('start'));
                            toast.success(res.running ? 'Ollama server started' : 'Server did not start — check the terminal');
                            await refresh();
                          } catch (e) {
                            toast.error(e instanceof Error ? e.message : 'Could not start Ollama');
                          }
                        }}
                      >
                        <Play className="h-4 w-4" aria-hidden />
                        Start server
                      </Button>
                    )}
                    {meta.target === 'ollama-server' && state.found && status.ollama.managedRunning && (
                      <Button
                        size="lg"
                        variant="ghost"
                        onClick={async () => {
                          try {
                            await import('@/lib/cuttiko/client/api').then((m) => m.cuttikoApi.ollamaManage('stop'));
                            toast.success('Ollama server stopped');
                            await refresh();
                          } catch (e) {
                            toast.error(e instanceof Error ? e.message : 'Could not stop Ollama');
                          }
                        }}
                      >
                        <Square className="h-4 w-4" aria-hidden />
                        Stop server
                      </Button>
                    )}

                    {state.found && (
                      <>
                        <Button variant="secondary" onClick={() => setManualTarget(meta.target)}>
                          Change path
                        </Button>
                        {idx < INSTALL_TARGETS.length - 1 ? (
                          <Button onClick={() => setActiveStep(idx + 1)}>
                            Continue
                            <ArrowRight className="h-4 w-4" aria-hidden />
                          </Button>
                        ) : (
                          <Button variant="secondary" onClick={() => navigate('home')}>
                            Done — open Cuttiko
                            <ArrowRight className="h-4 w-4" aria-hidden />
                          </Button>
                        )}
                      </>
                    )}

                    {meta.target === 'ytdlp' && !state.found && (
                      <Button variant="ghost" size="sm" onClick={() => setActiveStep(idx + 1)}>
                        Skip for now
                      </Button>
                    )}
                  </div>
                )}
              </Card>
            </li>
          );
        })}
      </ol>

      {/* ── Footer actions ─────────────────────────────────────── */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
          <Button variant="outline" size="lg" onClick={() => navigate('home')}>
            Back to Home
          </Button>
          {!allRequired && (
            <Button variant="secondary" size="lg" onClick={() => void enableDemo()}>
              Continue in demo mode
            </Button>
          )}
          <span className="text-xs text-muted-foreground">
            {status
              ? `${requiredReady}/${requiredTotal} required engines ready`
              : 'Probing…'}
          </span>
        </div>
        <p className="font-mono text-xs text-muted-foreground">
          Downloads land in .cuttiko/bin and .cuttiko/models — official upstream sources only.
        </p>
      </div>

      {/* ── Manual setup dialog ────────────────────────────────── */}
      <ManualSetupDialog />
    </div>
  );
}

/**
 * ManualSetupDialog: instructions + path/URL field per target; saving
 * re-probes instantly so "manual" setup feels first-class.
 */
function ManualSetupDialog(): React.ReactElement {
  const manualTarget = useSetupStore((s) => s.manualTarget);
  const setManualTarget = useSetupStore((s) => s.setManualTarget);
  const refresh = useSetupStore((s) => s.refresh);
  const loading = useSetupStore((s) => s.loading);
  const ollamaModelTag = useSetupStore((s) => s.ollamaModelTag);
  const setSelection = useSetupStore((s) => s.setSelection);
  const engines = useSettingsStore((s) => s.engines);
  const updateEngines = useSettingsStore((s) => s.updateEngines);

  const [draft, setDraft] = React.useState('');
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (!manualTarget) return;
    const map: Partial<Record<InstallTarget, string>> = {
      ffmpeg: engines.ffmpegPath,
      ytdlp: engines.ytdlpPath,
      'whisper-bin': engines.whisperBin,
      'whisper-model': engines.whisperModel,
      'ollama-server': engines.ollamaUrl,
      'ollama-model': engines.ollamaModel,
    };
    setDraft(map[manualTarget] ?? '');
  }, [manualTarget, engines]);

  if (!manualTarget) return <></>;

  const docs = MANUAL_DOCS[manualTarget];
  const isPath = manualTarget !== 'ollama-server' && manualTarget !== 'ollama-model';

  const save = async (): Promise<void> => {
    setSaving(true);
    try {
      switch (manualTarget) {
        case 'ffmpeg':
          await updateEngines({ ffmpegPath: draft.trim() });
          break;
        case 'ytdlp':
          await updateEngines({ ytdlpPath: draft.trim() });
          break;
        case 'whisper-bin':
          await updateEngines({ whisperBin: draft.trim() });
          break;
        case 'whisper-model':
          await updateEngines({ whisperModel: draft.trim() });
          break;
        case 'ollama-server':
          await updateEngines({ ollamaUrl: draft.trim() || 'http://127.0.0.1:11434' });
          break;
        case 'ollama-model':
          await updateEngines({ ollamaModel: ollamaModelTag });
          break;
      }
      await refresh();
      toast.success('Saved — engines re-checked');
      setManualTarget(null);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && setManualTarget(null)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{docs.title}</DialogTitle>
          <DialogDescription>
            Automatic install is not always available — any engine installed yourself works exactly the same. Cuttiko
            re-checks the moment you save.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="rounded-lg border border-border bg-muted p-3">
            <ol className="list-decimal space-y-2 pl-4">
              {docs.lines.map((line) => (
                <li key={line} className="break-all font-mono text-xs text-muted-foreground">
                  {line}
                </li>
              ))}
            </ol>
            {docs.link && (
              <a
                href={docs.link.href}
                target="_blank"
                rel="noreferrer"
                className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                {docs.link.label}
              </a>
            )}
          </div>

          {manualTarget === 'ffmpeg' && (
            <PathField id="ffmpeg-path" label="ffmpeg binary (absolute path — leave empty for auto)" value={draft} onChange={setDraft} placeholder="/usr/bin/ffmpeg or C:\tools\ffmpeg.exe" />
          )}
          {manualTarget === 'ytdlp' && (
            <PathField id="ytdlp-path" label="yt-dlp binary (absolute path — leave empty for auto)" value={draft} onChange={setDraft} placeholder="/usr/local/bin/yt-dlp" />
          )}
          {manualTarget === 'whisper-bin' && (
            <PathField id="whisper-bin-path" label="whisper-cli binary (absolute path — leave empty for auto)" value={draft} onChange={setDraft} placeholder="/usr/local/bin/whisper-cli" />
          )}
          {manualTarget === 'whisper-model' && (
            <PathField id="whisper-model-path" label="ggml model file (absolute path — leave empty for auto)" value={draft} onChange={setDraft} placeholder="/path/to/ggml-base.bin" />
          )}
          {manualTarget === 'ollama-server' && (
            <PathField id="ollama-url" label="Ollama server URL" value={draft} onChange={setDraft} placeholder="http://127.0.0.1:11434" />
          )}
          {manualTarget === 'ollama-model' && (
            <div className="flex flex-col gap-2">
              <Label htmlFor="ollama-model-select">Model to use for analysis</Label>
              <Select value={ollamaModelTag} onValueChange={(v) => setSelection({ ollamaModelTag: v })}>
                <SelectTrigger id="ollama-model-select" aria-label="Ollama model">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {OLLAMA_MODEL_CHOICES.map((m) => (
                    <SelectItem key={m.tag} value={m.tag}>
                      {m.label} · {m.sizeLabel}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                The model must be pulled first (see the command above). Empty selection means auto-pick the first installed model.
              </p>
            </div>
          )}
        </div>

        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={() => setManualTarget(null)}>
            Close
          </Button>
          <Button variant="outline" onClick={() => void refresh()} disabled={loading}>
            <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} aria-hidden />
            Re-check
          </Button>
          <Button onClick={() => void save()} disabled={saving}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
            {isPath ? 'Save & re-check' : 'Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A labeled path/URL input row. */
function PathField(props: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
}): React.ReactElement {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={props.id}>{props.label}</Label>
      <Input
        id={props.id}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        placeholder={props.placeholder}
        className="font-mono text-xs"
        spellCheck={false}
        autoComplete="off"
      />
    </div>
  );
}
