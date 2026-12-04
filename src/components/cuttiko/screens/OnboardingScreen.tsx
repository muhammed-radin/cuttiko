/**
 * OnboardingScreen: four-step welcome flow — brand intro, environment detect
 * (ffmpeg / yt-dlp / disk), LOCAL engine check (whisper.cpp + Ollama) with
 * install guidance and a demo-mode escape hatch, and a "ready" burst that
 * flips the persisted `onboarded` flag.
 *
 * Exports: OnboardingScreen.
 */

'use client';

import * as React from 'react';
import Image from 'next/image';
import {
  Captions,
  Check,
  Crop,
  Loader2,
  RefreshCw,
  TriangleAlert,
  Wand2,
  Wrench,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { EngineCard } from '@/components/cuttiko/EngineCard';
import { bytesHuman } from '@/lib/cuttiko/shared/format';
import { cuttikoApi } from '@/lib/cuttiko/client/api';
import { useAppStore } from '@/stores/cuttiko/app';
import { useCapabilitiesStore } from '@/stores/cuttiko/capabilities';
import { useSettingsStore } from '@/stores/cuttiko/settings';
import { cn } from '@/lib/utils';
import type { EngineStatus, SystemInfo } from '@/lib/cuttiko/shared/types';

/** Free-disk threshold for the Detect step, in bytes. */
const MIN_DISK_FREE = 2 * 1024 * 1024 * 1024;

/** Welcome-step feature bullets. */
const FEATURES: ReadonlyArray<{ icon: LucideIcon; label: string }> = [
  { icon: Wand2, label: 'Local AI picks the highlight moments (Ollama)' },
  { icon: Captions, label: 'Auto SRT + burned captions' },
  { icon: Crop, label: '9:16 vertical export' },
];

/** State of one environment probe row. */
type CheckState = 'pending' | 'ok' | 'warn' | 'fail';

/** Status indicator for a Detect-step row. */
function CheckIcon({ state }: { state: CheckState }): React.ReactElement {
  if (state === 'pending') {
    return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-label="Checking" />;
  }
  if (state === 'ok') {
    return (
      <span className="inline-flex" aria-hidden>
        <Check className="h-5 w-5 text-success" aria-label="Ready" />
      </span>
    );
  }
  if (state === 'warn') {
    return <TriangleAlert className="h-5 w-5 text-warning" aria-label="Warning" />;
  }
  return <X className="h-5 w-5 text-destructive" aria-label="Unavailable" />;
}

/** One environment probe row in the Detect step. */
function CheckRow({ label, state, detail }: { label: string; state: CheckState; detail: string }): React.ReactElement {
  return (
    <li>
      <Card className="flex-row items-center gap-3 p-4">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center">
          <CheckIcon state={state} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{label}</p>
          <p className="break-all text-xs text-muted-foreground">{detail}</p>
        </div>
      </Card>
    </li>
  );
}

/**
 * OnboardingScreen: guided first-run experience across four steps.
 */
export function OnboardingScreen(): React.ReactElement {
  const navigate = useAppStore((s) => s.navigate);
  const setAppearance = useAppStore((s) => s.setAppearance);
  const updateAppearance = useSettingsStore((s) => s.updateAppearance);
  const updateEngines = useSettingsStore((s) => s.updateEngines);
  const engineStatus = useCapabilitiesStore((s) => s.status);
  const capabilities = useCapabilitiesStore((s) => s.capabilities);
  const checking = useCapabilitiesStore((s) => s.checking);
  const refreshCapabilities = useCapabilitiesStore((s) => s.refresh);
  const checkEngines = useCapabilitiesStore((s) => s.check);

  const [step, setStep] = React.useState(0);
  const [sysInfo, setSysInfo] = React.useState<SystemInfo | null>(null);
  const [probing, setProbing] = React.useState(true);
  const [probeError, setProbeError] = React.useState(false);
  const [explicitCheck, setExplicitCheck] = React.useState<EngineStatus | null>(null);

  const runProbes = React.useCallback(async (): Promise<void> => {
    setProbing(true);
    setProbeError(false);
    try {
      const info = await cuttikoApi.systemInfo();
      setSysInfo(info);
      await refreshCapabilities();
    } catch {
      setProbeError(true);
    } finally {
      setProbing(false);
    }
  }, [refreshCapabilities]);

  React.useEffect(() => {
    void runProbes();
  }, [runProbes]);

  const ffmpegOk = sysInfo !== null && sysInfo.ffmpegVersion.trim() !== '';
  const ytdlpOk = sysInfo?.ytdlpPath != null && sysInfo.ytdlpPath.length > 0;
  const diskFree = sysInfo?.diskFree ?? 0;
  const diskOk = diskFree > MIN_DISK_FREE;
  const lastCheck = explicitCheck ?? engineStatus;
  const enginesReady = lastCheck?.ready === true;

  const handleRunCheck = async (): Promise<void> => {
    try {
      const st = await checkEngines();
      setExplicitCheck(st);
      if (st.ready) toast.success('All local engines ready');
      else toast.error('Some local engines are still missing');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Engine check failed');
    }
  };

  const finishOnboarding = (mode: 'engines' | 'demo'): void => {
    // Persist sequentially — concurrent writes would race on the merged row.
    const persist = async (): Promise<void> => {
      if (mode === 'demo') await updateEngines({ demoMode: true });
      await updateAppearance({ onboarded: true });
    };
    void persist();
    setAppearance({ onboarded: true });
    navigate('home');
  };

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-8 py-10 animate-in fade-in slide-in-from-bottom-2 duration-300 sm:py-16">
      {/* ── Step progress ─────────────────────────────────────── */}
      <div className="flex flex-col items-center gap-2">
        <div className="flex items-center gap-1.5" aria-hidden="true">
          {Array.from({ length: 4 }, (_, i) => (
            <span
              key={i}
              className={cn(
                'h-1.5 rounded-full transition-colors duration-200',
                i === step ? 'w-6 bg-primary' : 'w-1.5 bg-muted-foreground/30',
              )}
            />
          ))}
        </div>
        <p className="text-xs text-muted-foreground">Step {step + 1} of 4</p>
      </div>

      <div key={step} className="flex flex-col gap-8">
        {/* ── Step 0 · Welcome ──────────────────────────────────── */}
        {step === 0 && (
          <div className="flex flex-col items-center gap-6 text-center">
            <Image
              src="/cuttiko.png"
              alt="Cuttiko logo"
              width={48}
              height={48}
              priority
              className="h-12 w-12 rounded-xl"
            />
            <div className="flex flex-col gap-2">
              <h1 className="font-display text-2xl tracking-wide sm:text-3xl">Meet Cuttiko</h1>
              <p className="text-sm text-muted-foreground sm:text-base">
                Turn long videos into ready-to-post clips — 100% on your machine. whisper.cpp
                transcribes, your local Ollama picks the highlights, ffmpeg cuts. No cloud, no accounts.
              </p>
            </div>
            <ul className="flex w-full flex-col gap-3 text-left">
              {FEATURES.map((f) => (
                <li key={f.label}>
                  <Card className="flex-row items-center gap-3 p-4">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
                      <f.icon className="h-4 w-4" aria-hidden />
                    </span>
                    <span className="min-w-0 text-sm font-medium">{f.label}</span>
                  </Card>
                </li>
              ))}
            </ul>
            <Button size="lg" className="w-full sm:w-auto sm:px-8" onClick={() => setStep(1)}>
              Get started
            </Button>
          </div>
        )}

        {/* ── Step 1 · Detect ───────────────────────────────────── */}
        {step === 1 && (
          <div className="flex flex-col gap-6">
            <div>
              <h2 className="text-xl font-semibold tracking-tight">Checking your setup</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Verifying the local media tools before your first run.
              </p>
            </div>

            <ul className="flex flex-col gap-3">
              <CheckRow
                label="FFmpeg media engine"
                state={probing ? 'pending' : ffmpegOk ? 'ok' : 'fail'}
                detail={
                  probing
                    ? 'Probing binaries…'
                    : probeError
                      ? 'Could not reach the server.'
                      : ffmpegOk
                        ? (sysInfo?.ffmpegVersion ?? '')
                        : 'ffmpeg not found — install it (ffmpeg.org) and retry.'
                }
              />
              <CheckRow
                label="yt-dlp downloader"
                state={probing ? 'pending' : ytdlpOk ? 'ok' : 'warn'}
                detail={
                  probing
                    ? 'Checking for yt-dlp…'
                    : probeError
                      ? 'Could not reach the server.'
                      : ytdlpOk
                        ? `Found at ${sysInfo?.ytdlpPath}`
                        : 'Missing — YouTube URLs are disabled, but local files still work.'
                }
              />
              <CheckRow
                label="Disk space"
                state={probing ? 'pending' : probeError ? 'fail' : diskOk ? 'ok' : 'warn'}
                detail={
                  probing
                    ? 'Checking free space…'
                    : probeError
                      ? 'Could not reach the server.'
                      : diskOk
                        ? `${bytesHuman(diskFree)} free`
                        : `Low disk space — ${bytesHuman(diskFree)} free`
                }
              />
            </ul>

            {probeError && !probing && (
              <Alert variant="destructive">
                <TriangleAlert aria-hidden />
                <AlertTitle>Environment probes failed</AlertTitle>
                <AlertDescription>Check that the Cuttiko server is running, then retry.</AlertDescription>
              </Alert>
            )}

            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
              <Button variant="outline" onClick={() => void runProbes()} disabled={probing}>
                <RefreshCw className={cn('h-4 w-4', probing && 'animate-spin')} aria-hidden /> Retry
              </Button>
              <Button size="lg" onClick={() => setStep(2)} disabled={probing || !ffmpegOk}>
                Continue
              </Button>
              {!probing && !ffmpegOk && (
                <span className="text-xs text-muted-foreground">
                  Clipping needs ffmpeg — it must be available to continue.
                </span>
              )}
            </div>
          </div>
        )}

        {/* ── Step 2 · Local engines ────────────────────────────── */}
        {step === 2 && (
          <div className="flex flex-col gap-6">
            <div>
              <h2 className="text-xl font-semibold tracking-tight">Local AI engines</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Speech-to-text runs on <span className="font-medium text-foreground">whisper.cpp</span> and
                highlight picking on <span className="font-medium text-foreground">your local Ollama</span>{' '}
                server. Missing something? The engine installer can set it up for you — via Cuttiko or manually.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {capabilities.map((c) => (
                <EngineCard key={c.provider} capability={c} />
              ))}
              {capabilities.length === 0 && (
                <>
                  <Skeleton className="h-[84px] rounded-xl" aria-hidden />
                  <Skeleton className="h-[84px] rounded-xl" aria-hidden />
                </>
              )}
            </div>
            {capabilities.length === 0 && (
              <p className="text-sm text-muted-foreground" role="status">
                Capabilities are still loading — run a check to probe the engines.
              </p>
            )}

            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
              <Button variant="outline" onClick={() => void handleRunCheck()} disabled={checking}>
                {checking ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                ) : (
                  <RefreshCw className="h-4 w-4" aria-hidden />
                )}
                Run check
              </Button>
              <Button size="lg" onClick={() => navigate('setup')}>
                <Wrench className="h-4 w-4" aria-hidden />
                Open engine installer
              </Button>
              <Button size="lg" onClick={() => setStep(3)} disabled={!enginesReady}>
                Continue
              </Button>
              <Button variant="secondary" size="lg" onClick={() => finishOnboarding('demo')}>
                Try demo mode
              </Button>
            </div>
            <p
              className={cn(
                'text-xs',
                !lastCheck && 'text-muted-foreground',
                lastCheck && enginesReady && 'text-success',
                lastCheck && !enginesReady && 'text-destructive',
              )}
              role="status"
            >
              {!lastCheck
                ? 'Run a check to verify the local engines, or continue in demo mode.'
                : enginesReady
                  ? 'All local engines are ready.'
                  : 'Some engines are missing — open the engine installer to set them up via Cuttiko or manually.'}
            </p>
          </div>
        )}

        {/* ── Step 3 · Ready ────────────────────────────────────── */}
        {step === 3 && (
          <div className="flex flex-col items-center gap-6 text-center">
            <Image
              src="/cuttiko.png"
              alt="Cuttiko logo"
              width={48}
              height={48}
              className="h-12 w-12 rounded-xl"
            />
            <h2 className="font-display text-2xl tracking-wide">You&apos;re all set</h2>
            <p className="max-w-md text-sm text-muted-foreground sm:text-base">
              {enginesReady
                ? 'Cuttiko will run everything locally: whisper.cpp transcribes, your Ollama picks highlights, ffmpeg cuts.'
                : 'Cuttiko is ready in demo mode — the full flow uses generated sample content until the local engines are installed.'}
            </p>
            <Button size="lg" className="w-full sm:w-auto sm:px-8" onClick={() => finishOnboarding('engines')}>
              Start clipping
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
