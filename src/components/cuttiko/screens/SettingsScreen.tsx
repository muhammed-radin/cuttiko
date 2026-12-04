/**
 * SettingsScreen: engines (incl. binary paths + installer link), default clip
 * settings, export defaults, appearance and diagnostics — tabbed sections
 * (shadcn Tabs) with one anchored section card each. Every change persists
 * immediately (no Save button).
 *
 * Exports: SettingsScreen.
 */

'use client';

import * as React from 'react';
import { Copy, Loader2, RefreshCw, Wrench } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EngineCard } from '@/components/cuttiko/EngineCard';
import { bytesHuman } from '@/lib/cuttiko/shared/format';
import { QUALITY_LABELS } from '@/lib/cuttiko/shared/presets';
import { cuttikoApi } from '@/lib/cuttiko/client/api';
import { useAppStore } from '@/stores/cuttiko/app';
import { useCapabilitiesStore } from '@/stores/cuttiko/capabilities';
import { useSettingsStore } from '@/stores/cuttiko/settings';
import { cn } from '@/lib/utils';
import type { ClipSettings, EngineConfig, EngineStatus, ExportOptions, SystemInfo } from '@/lib/cuttiko/shared/types';

/** Settings sections, in render order. */
const SECTIONS = [
  { id: 'engines', label: 'Engines' },
  { id: 'clips', label: 'Clip settings' },
  { id: 'export', label: 'Export defaults' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'diagnostics', label: 'Diagnostics' },
] as const;

type SectionId = (typeof SECTIONS)[number]['id'];

/** Short labels for the mobile-friendly tab strip. */
const TAB_LABELS: Record<SectionId, string> = {
  engines: 'Engines',
  clips: 'Clips',
  export: 'Export',
  appearance: 'Appearance',
  diagnostics: 'Diagnostics',
};

const THEMES: ReadonlyArray<'dark' | 'light' | 'system'> = ['dark', 'light', 'system'];
const ASPECTS: readonly ExportOptions['aspect'][] = ['original', 'vertical'];
const CAPTION_MODES: readonly ExportOptions['captions'][] = ['none', 'srt', 'burned', 'both'];
const HEIGHTS: readonly ExportOptions['maxHeight'][] = [480, 720, 1080, 2160];
const QUALITIES: readonly ClipSettings['qualityMode'][] = ['fast', 'balanced', 'hq'];

const CAPTION_LABELS: Record<ExportOptions['captions'], string> = {
  none: 'None',
  srt: 'SRT file',
  burned: 'Burned-in',
  both: 'Both (SRT + burned)',
};

const THEME_LABELS: Record<'dark' | 'light' | 'system', string> = {
  dark: 'Dark',
  light: 'Light',
  system: 'System',
};

/** Slider setting row: label + live font-mono value + slider. */
function SliderRow(props: {
  id: string;
  label: string;
  value: number;
  suffix?: string;
  min: number;
  max: number;
  onValueChange: (v: number) => void;
}): React.ReactElement {
  const { id, label, value, suffix, min, max, onValueChange } = props;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={id}>{label}</Label>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {value}
          {suffix ?? ''}
        </span>
      </div>
      <Slider
        id={id}
        aria-label={label}
        min={min}
        max={max}
        step={1}
        value={[value]}
        onValueChange={(v) => onValueChange(v[0] ?? value)}
      />
    </div>
  );
}

/** Bordered radio option with a 44px touch target. */
function RadioOption({ value, label }: { value: string; label: string }): React.ReactElement {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-border px-3 py-2 transition-colors has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/5">
      <RadioGroupItem value={value} />
      <span className="text-sm">{label}</span>
    </label>
  );
}

/** One anchored settings section card (CardHeader + CardContent on tokens). */
function Section({
  id,
  title,
  description,
  children,
}: {
  id: SectionId;
  title: string;
  description?: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <Card id={id} className="scroll-mt-24 gap-4 rounded-xl border bg-card p-4 sm:p-6">
      <CardHeader className="gap-1.5 px-0">
        <CardTitle className="text-base">{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent className="px-0">{children}</CardContent>
    </Card>
  );
}

/**
 * SettingsScreen: five self-persisting preference sections in tabs.
 */
export function SettingsScreen(): React.ReactElement {
  const theme = useAppStore((s) => s.theme);
  const reduceMotion = useAppStore((s) => s.reduceMotion);
  const setAppearance = useAppStore((s) => s.setAppearance);
  const navigate = useAppStore((s) => s.navigate);
  const clipSettings = useSettingsStore((s) => s.clipSettings);
  const exportDefaults = useSettingsStore((s) => s.exportDefaults);
  const engines = useSettingsStore((s) => s.engines);
  const updateClipSettings = useSettingsStore((s) => s.updateClipSettings);
  const updateExportDefaults = useSettingsStore((s) => s.updateExportDefaults);
  const updateEngines = useSettingsStore((s) => s.updateEngines);
  const updateAppearance = useSettingsStore((s) => s.updateAppearance);
  const capabilities = useCapabilitiesStore((s) => s.capabilities);
  const engineStatus = useCapabilitiesStore((s) => s.status);
  const models = useCapabilitiesStore((s) => s.models);
  const checking = useCapabilitiesStore((s) => s.checking);
  const refreshCapabilities = useCapabilitiesStore((s) => s.refresh);
  const checkEngines = useCapabilitiesStore((s) => s.check);

  const [activeSection, setActiveSection] = React.useState<SectionId>('engines');
  const [sysInfo, setSysInfo] = React.useState<SystemInfo | null>(null);
  const [sysError, setSysError] = React.useState<string | null>(null);
  const [sysLoading, setSysLoading] = React.useState(true);
  const [ollamaUrlDraft, setOllamaUrlDraft] = React.useState(engines.ollamaUrl);
  const [whisperBinDraft, setWhisperBinDraft] = React.useState(engines.whisperBin);
  const [whisperModelDraft, setWhisperModelDraft] = React.useState(engines.whisperModel);
  const [ffmpegPathDraft, setFfmpegPathDraft] = React.useState(engines.ffmpegPath);
  const [ytdlpPathDraft, setYtdlpPathDraft] = React.useState(engines.ytdlpPath);

  // Keep drafts in sync when the persisted values change externally.
  React.useEffect(() => {
    setOllamaUrlDraft(engines.ollamaUrl);
  }, [engines.ollamaUrl]);
  React.useEffect(() => {
    setWhisperBinDraft(engines.whisperBin);
  }, [engines.whisperBin]);
  React.useEffect(() => {
    setWhisperModelDraft(engines.whisperModel);
  }, [engines.whisperModel]);
  React.useEffect(() => {
    setFfmpegPathDraft(engines.ffmpegPath);
  }, [engines.ffmpegPath]);
  React.useEffect(() => {
    setYtdlpPathDraft(engines.ytdlpPath);
  }, [engines.ytdlpPath]);

  // Section highlight — sections mount/unmount with the active tab, so the
  // observer re-binds whenever the DOM around the section ids changes.
  React.useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const found = SECTIONS.find((s) => s.id === entry.target.id);
          if (entry.isIntersecting && found) setActiveSection(found.id);
        }
      },
      { rootMargin: '-15% 0px -65% 0px', threshold: 0 },
    );
    for (const s of SECTIONS) {
      const el = document.getElementById(s.id);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [activeSection]);

  const loadSysInfo = React.useCallback(async (): Promise<void> => {
    setSysLoading(true);
    setSysError(null);
    try {
      const info = await cuttikoApi.systemInfo();
      setSysInfo(info);
    } catch (e) {
      setSysError(e instanceof Error ? e.message : 'Failed to load system info.');
    } finally {
      setSysLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadSysInfo();
    void refreshCapabilities();
  }, [loadSysInfo, refreshCapabilities]);

  const handleDeepCheck = async (): Promise<void> => {
    try {
      const st: EngineStatus = await checkEngines();
      if (st.ready) toast.success('All local engines ready');
      else if (st.demoMode) toast.info('Demo mode is on — the full flow runs without engines');
      else toast.error('Some local engines are unavailable — see details below');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Engine check failed');
    }
  };

  /** Commit an engines patch, then re-probe engine status. */
  const commitEngines = async (
    patch: Partial<Pick<EngineConfig, 'ollamaUrl' | 'whisperBin' | 'whisperModel' | 'ffmpegPath' | 'ytdlpPath'>>,
  ): Promise<void> => {
    await updateEngines(patch);
    void refreshCapabilities();
  };

  const handleCopyDiagnostics = async (): Promise<void> => {
    if (!sysInfo) return;
    const payload = JSON.stringify({ system: sysInfo, engines: engineStatus }, null, 2);
    try {
      await navigator.clipboard.writeText(payload);
      toast.success('Diagnostics copied to clipboard');
    } catch {
      toast.error('Could not access the clipboard');
    }
  };

  const lastChecked = React.useMemo(() => {
    if (!engineStatus?.checkedAt) return null;
    const d = new Date(engineStatus.checkedAt);
    return Number.isNaN(d.getTime()) ? null : d.toLocaleTimeString();
  }, [engineStatus]);

  const diagRows: ReadonlyArray<readonly [string, string]> = sysInfo
    ? [
        ['App version', sysInfo.appVersion || '—'],
        ['ffmpeg version', sysInfo.ffmpegVersion || 'not installed'],
        ['ffprobe version', sysInfo.ffprobeVersion || 'not installed'],
        ['Node.js', sysInfo.nodeVersion || '—'],
        ['RAM', bytesHuman(sysInfo.ram)],
        ['Disk free', bytesHuman(sysInfo.diskFree)],
        ['yt-dlp', sysInfo.ytdlpPath || 'not installed'],
        ['whisper.cpp binary', sysInfo.whisperBin || 'not found'],
        ['whisper model', sysInfo.whisperModel || 'not found'],
        ['Ollama', sysInfo.ollamaVersion ? `running (v${sysInfo.ollamaVersion})` : 'not reachable'],
        ['ffmpeg override', engines.ffmpegPath.trim() || 'auto-detect'],
        ['yt-dlp override', engines.ytdlpPath.trim() || 'auto-detect'],
      ]
    : [];

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 pb-10 animate-in fade-in slide-in-from-bottom-2 duration-300">
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>

      <Tabs value={activeSection} onValueChange={(v) => setActiveSection(v as SectionId)}>
        <TabsList className="scrollbar-thin flex w-full overflow-x-auto sm:grid sm:grid-flow-col sm:auto-cols-fr">
          {SECTIONS.map((s) => (
            <TabsTrigger
              key={s.id}
              value={s.id}
              className="min-w-fit shrink-0 px-2.5 text-xs sm:px-2 sm:text-sm"
            >
              {TAB_LABELS[s.id]}
            </TabsTrigger>
          ))}
        </TabsList>

        {/* ── Engines ─────────────────────────────────────────────── */}
        <TabsContent value="engines" className="mt-4">
          <Section
            id="engines"
            title="Engines"
            description="Everything runs locally on this machine: whisper.cpp transcribes speech, a local Ollama server picks the highlights, and ffmpeg does the cutting. Nothing leaves your computer."
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {capabilities.map((c) => (
                <EngineCard key={c.provider} capability={c} />
              ))}
              {capabilities.length === 0 && (
                <div className="grid grid-cols-1 gap-3 sm:col-span-3 sm:grid-cols-3" role="status" aria-label="Loading engine capabilities">
                  <Skeleton className="h-[84px] rounded-xl" />
                  <Skeleton className="h-[84px] rounded-xl" />
                  <Skeleton className="h-[84px] rounded-xl" />
                </div>
              )}
            </div>
            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
              <Button onClick={() => void handleDeepCheck()} disabled={checking} aria-label="Run deep engine check">
                {checking ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                ) : (
                  <RefreshCw className="h-4 w-4" aria-hidden />
                )}
                Run deep check
              </Button>
              <Button variant="outline" onClick={() => navigate('setup')} aria-label="Open engine installer">
                <Wrench className="h-4 w-4" aria-hidden /> Open engine installer
              </Button>
              <span className="text-xs text-muted-foreground">
                {lastChecked ? `Last checked ${lastChecked}` : 'Not checked yet'}
              </span>
            </div>

            {/* ── Local engine configuration ── */}
            <div className="mt-6 rounded-lg border border-border p-4">
              <h3 className="mb-1 text-sm font-semibold">Local engine configuration</h3>
              <p className="mb-4 text-xs text-muted-foreground">
                Defaults work out of the box when Ollama runs on port 11434 and whisper-cli is on your PATH.
              </p>

              <div className="flex flex-col gap-4">
                {/* Ollama URL */}
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="engines-ollama-url">Ollama server URL</Label>
                  <div className="flex gap-2">
                    <Input
                      id="engines-ollama-url"
                      value={ollamaUrlDraft}
                      onChange={(e) => setOllamaUrlDraft(e.target.value)}
                      onBlur={() => {
                        if (ollamaUrlDraft.trim() !== engines.ollamaUrl) {
                          void commitEngines({ ollamaUrl: ollamaUrlDraft.trim() });
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                      }}
                      placeholder="http://127.0.0.1:11434"
                      className="font-mono text-xs"
                      spellCheck={false}
                    />
                    <Button
                      variant="outline"
                      size="icon"
                      aria-label="Re-check Ollama models"
                      onClick={() => void refreshCapabilities()}
                    >
                      <RefreshCw className={cn('h-4 w-4', checking && 'animate-spin')} aria-hidden />
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Start Ollama with <code className="rounded bg-muted px-1 py-0.5">ollama serve</code>, then pull a model: <code className="rounded bg-muted px-1 py-0.5">ollama pull llama3.2</code>
                  </p>
                </div>

                {/* Ollama model */}
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="engines-ollama-model">Analysis model</Label>
                  <Select
                    value={engines.ollamaModel === '' ? 'auto' : engines.ollamaModel}
                    onValueChange={(v) => {
                      void updateEngines({ ollamaModel: v === 'auto' ? '' : v }).then(() => refreshCapabilities());
                    }}
                    disabled={!(models?.ollama.models.length ?? 0)}
                  >
                    <SelectTrigger id="engines-ollama-model" aria-label="Ollama analysis model" className="w-full sm:w-48">
                      <SelectValue placeholder={models?.ollama.models.length ? 'Pick a model' : 'No models found'} />
                    </SelectTrigger>
                    <SelectContent className="max-h-64 overflow-y-auto">
                      <SelectItem value="auto">Auto (first installed)</SelectItem>
                      {(models?.ollama.models ?? []).map((m) => (
                        <SelectItem key={m.name} value={m.name}>
                          {m.name}
                          {m.sizeBytes > 0 ? ` · ${bytesHuman(m.sizeBytes)}` : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {models?.ollama.error ? (
                    <p className="text-xs text-destructive">Ollama: {models.ollama.error}</p>
                  ) : null}
                </div>

                {/* Whisper binary */}
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="engines-whisper-bin">whisper.cpp binary path</Label>
                  <Input
                    id="engines-whisper-bin"
                    value={whisperBinDraft}
                    onChange={(e) => setWhisperBinDraft(e.target.value)}
                    onBlur={() => {
                      if (whisperBinDraft.trim() !== engines.whisperBin) {
                        void commitEngines({ whisperBin: whisperBinDraft.trim() });
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    }}
                    placeholder="Auto-detect (whisper-cli on PATH)"
                    className="font-mono text-xs"
                    spellCheck={false}
                  />
                  {models?.whisper.bin ? (
                    <p className="text-xs text-success">Detected: {models.whisper.bin}</p>
                  ) : null}
                </div>

                {/* Whisper model */}
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="engines-whisper-model">Whisper ggml model path</Label>
                  <Input
                    id="engines-whisper-model"
                    value={whisperModelDraft}
                    onChange={(e) => setWhisperModelDraft(e.target.value)}
                    onBlur={() => {
                      if (whisperModelDraft.trim() !== engines.whisperModel) {
                        void commitEngines({ whisperModel: whisperModelDraft.trim() });
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    }}
                    placeholder="Auto-detect (.cuttiko/models/*.bin)"
                    className="font-mono text-xs"
                    spellCheck={false}
                  />
                  {models?.whisper.models.length ? (
                    <p className="text-xs text-muted-foreground">
                      Found in .cuttiko/models: {models.whisper.models.map((m) => m.split('/').pop()).join(', ')}
                    </p>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      Download a model (e.g. ggml-base.bin) from the whisper.cpp releases into <code className="rounded bg-muted px-1 py-0.5">.cuttiko/models/</code>
                    </p>
                  )}
                </div>

                {/* ffmpeg binary */}
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="engines-ffmpeg-path">ffmpeg binary path</Label>
                  <Input
                    id="engines-ffmpeg-path"
                    value={ffmpegPathDraft}
                    onChange={(e) => setFfmpegPathDraft(e.target.value)}
                    onBlur={() => {
                      if (ffmpegPathDraft.trim() !== engines.ffmpegPath) {
                        void commitEngines({ ffmpegPath: ffmpegPathDraft.trim() });
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    }}
                    placeholder="Auto-detect (ffmpeg on PATH)"
                    className="font-mono text-xs"
                    spellCheck={false}
                  />
                  <p className="text-xs text-muted-foreground">Leave empty to use the ffmpeg found on your PATH.</p>
                </div>

                {/* yt-dlp binary */}
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="engines-ytdlp-path">yt-dlp binary path</Label>
                  <Input
                    id="engines-ytdlp-path"
                    value={ytdlpPathDraft}
                    onChange={(e) => setYtdlpPathDraft(e.target.value)}
                    onBlur={() => {
                      if (ytdlpPathDraft.trim() !== engines.ytdlpPath) {
                        void commitEngines({ ytdlpPath: ytdlpPathDraft.trim() });
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    }}
                    placeholder="Auto-detect (yt-dlp on PATH)"
                    className="font-mono text-xs"
                    spellCheck={false}
                  />
                  <p className="text-xs text-muted-foreground">
                    Only needed for YouTube URLs — local files work without it.
                  </p>
                </div>

                {/* Demo mode */}
                <div className="flex flex-col gap-2 rounded-lg border border-border p-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                  <div className="min-w-0">
                    <Label htmlFor="engines-demo-mode">Demo mode</Label>
                    <p className="text-xs text-muted-foreground">
                      Run the full pipeline with generated sample content — no Ollama or whisper needed. Useful to preview the app.
                    </p>
                  </div>
                  <Switch
                    id="engines-demo-mode"
                    checked={engines.demoMode}
                    aria-label="Demo mode"
                    onCheckedChange={(v) => {
                      void updateEngines({ demoMode: v }).then(() => refreshCapabilities());
                      if (v) toast.info('Demo mode on — jobs will use generated sample data');
                    }}
                  />
                </div>
              </div>
            </div>
          </Section>
        </TabsContent>

        {/* ── Default clip settings ───────────────────────────────── */}
        <TabsContent value="clips" className="mt-4">
          <Section
            id="clips"
            title="Default clip settings"
            description="Applied to every new job — how many clips to find and how long they can run."
          >
            <div className="flex flex-col gap-6">
              <SliderRow
                id="settings-max-clips"
                label="Max clips"
                value={clipSettings.maxClips}
                min={1}
                max={20}
                onValueChange={(v) => void updateClipSettings({ maxClips: v })}
              />
              <SliderRow
                id="settings-min-duration"
                label="Min clip length (seconds)"
                value={clipSettings.minDuration}
                suffix="s"
                min={5}
                max={120}
                onValueChange={(v) => void updateClipSettings({ minDuration: v })}
              />
              <SliderRow
                id="settings-max-duration"
                label="Max clip length (seconds)"
                value={clipSettings.maxDuration}
                suffix="s"
                min={clipSettings.minDuration + 5}
                max={300}
                onValueChange={(v) => void updateClipSettings({ maxDuration: v })}
              />
              <div className="flex flex-col gap-2">
                <Label id="settings-quality-label">Quality tier</Label>
                <RadioGroup
                  aria-labelledby="settings-quality-label"
                  value={clipSettings.qualityMode}
                  onValueChange={(v) => {
                    const next = QUALITIES.find((q) => q === v);
                    if (next) void updateClipSettings({ qualityMode: next });
                  }}
                  className="grid grid-cols-1 gap-3 sm:grid-cols-3"
                >
                  {QUALITIES.map((q) => (
                    <RadioOption key={q} value={q} label={QUALITY_LABELS[q]} />
                  ))}
                </RadioGroup>
              </div>
            </div>
          </Section>
        </TabsContent>

        {/* ── Export defaults ─────────────────────────────────────── */}
        <TabsContent value="export" className="mt-4">
          <Section
            id="export"
            title="Export defaults"
            description="Pre-filled every time the export dialog opens. Changes persist instantly."
          >
            <div className="flex flex-col gap-6">
              <div className="flex flex-col gap-2">
                <Label id="settings-aspect-label">Aspect</Label>
                <RadioGroup
                  aria-labelledby="settings-aspect-label"
                  value={exportDefaults.aspect}
                  onValueChange={(v) => {
                    const next = ASPECTS.find((a) => a === v);
                    if (next) void updateExportDefaults({ aspect: next });
                  }}
                  className="grid grid-cols-1 gap-3 sm:grid-cols-2"
                >
                  {ASPECTS.map((a) => (
                    <RadioOption
                      key={a}
                      value={a}
                      label={a === 'original' ? 'Original (fast)' : '9:16 vertical (re-encode)'}
                    />
                  ))}
                </RadioGroup>
              </div>

              <div className="flex flex-col gap-2">
                <Label id="settings-captions-label">Captions</Label>
                <RadioGroup
                  aria-labelledby="settings-captions-label"
                  value={exportDefaults.captions}
                  onValueChange={(v) => {
                    const next = CAPTION_MODES.find((c) => c === v);
                    if (next) void updateExportDefaults({ captions: next });
                  }}
                  className="grid grid-cols-1 gap-3 sm:grid-cols-2"
                >
                  {CAPTION_MODES.map((c) => (
                    <RadioOption key={c} value={c} label={CAPTION_LABELS[c]} />
                  ))}
                </RadioGroup>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <Label htmlFor="settings-max-height">Quality</Label>
                <Select
                  value={String(exportDefaults.maxHeight)}
                  onValueChange={(v) => {
                    const next = HEIGHTS.find((h) => String(h) === v);
                    if (next) void updateExportDefaults({ maxHeight: next });
                  }}
                >
                  <SelectTrigger id="settings-max-height" aria-label="Maximum resolution" className="w-full sm:w-48">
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

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="settings-output-dir">Output folder (local)</Label>
                <Input
                  id="settings-output-dir"
                  value={exportDefaults.outputDir}
                  readOnly
                  className="font-mono text-xs"
                  aria-readonly="true"
                />
                <p className="text-xs text-muted-foreground">
                  Exports are rendered into this folder on your machine and downloaded through the browser.
                </p>
              </div>
            </div>
          </Section>
        </TabsContent>

        {/* ── Appearance ──────────────────────────────────────────── */}
        <TabsContent value="appearance" className="mt-4">
          <Section
            id="appearance"
            title="Appearance"
            description="Theme and motion preferences for the whole app."
          >
            <div className="flex flex-col gap-6">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <div>
                  <Label htmlFor="settings-theme">Theme</Label>
                  <p className="text-xs text-muted-foreground">Dark, light or follow the system setting.</p>
                </div>
                <Select
                  value={theme}
                  onValueChange={(v) => {
                    const next = THEMES.find((t) => t === v);
                    if (!next) return;
                    setAppearance({ theme: next });
                    void updateAppearance({ theme: next });
                  }}
                >
                  <SelectTrigger id="settings-theme" aria-label="Theme" className="w-full sm:w-48">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {THEMES.map((t) => (
                      <SelectItem key={t} value={t}>
                        {THEME_LABELS[t]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex flex-col gap-2 rounded-lg border border-border p-4 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <div className="min-w-0">
                  <Label htmlFor="settings-reduce-motion">Reduce motion</Label>
                  <p className="text-xs text-muted-foreground">Skip lifts, bursts and smooth scrolling.</p>
                </div>
                <Switch
                  id="settings-reduce-motion"
                  checked={reduceMotion}
                  aria-label="Reduce motion"
                  onCheckedChange={(v) => {
                    setAppearance({ reduceMotion: v });
                    void updateAppearance({ reduceMotion: v });
                  }}
                />
              </div>
            </div>
          </Section>
        </TabsContent>

        {/* ── Diagnostics ─────────────────────────────────────────── */}
        <TabsContent value="diagnostics" className="mt-4">
          <Section
            id="diagnostics"
            title="Diagnostics"
            description="Environment snapshot for bug reports — copy it alongside any issue."
          >
            {sysLoading && (
              <div className="flex flex-col gap-3" role="status" aria-label="Loading system info">
                {Array.from({ length: 5 }, (_, i) => (
                  <Skeleton key={i} className="h-5 w-full" />
                ))}
              </div>
            )}

            {!sysLoading && sysError && (
              <p className="text-sm text-destructive" role="alert">
                {sysError}
              </p>
            )}

            {!sysLoading && !sysError && sysInfo && (
              <>
                <dl className="divide-y divide-border rounded-lg border border-border">
                  {diagRows.map(([label, value]) => (
                    <div key={label} className="flex items-center justify-between gap-4 px-4 py-2.5">
                      <dt className="text-sm text-muted-foreground">{label}</dt>
                      <dd className="min-w-0 truncate text-right text-sm font-medium">{value}</dd>
                    </div>
                  ))}
                </dl>
                <p className="mt-4 text-xs text-muted-foreground">Cuttiko v{sysInfo.appVersion}</p>
              </>
            )}

            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
              <Button
                variant="outline"
                onClick={() => void handleCopyDiagnostics()}
                disabled={!sysInfo}
                aria-label="Copy diagnostics"
              >
                <Copy className="h-4 w-4" aria-hidden /> Copy diagnostics
              </Button>
              <Button
                variant="secondary"
                onClick={() => void loadSysInfo()}
                disabled={sysLoading}
                aria-label="Refresh diagnostics"
              >
                <RefreshCw className={cn('h-4 w-4', sysLoading && 'animate-spin')} aria-hidden /> Refresh
              </Button>
            </div>
          </Section>
        </TabsContent>
      </Tabs>
    </div>
  );
}
