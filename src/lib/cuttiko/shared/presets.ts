/**
 * Cuttiko presets: clip settings presets, engine capability descriptors and
 * persisted-setting defaults.
 *
 * Exports: CLIP_PRESETS, applyPreset, DEFAULT_CLIP_SETTINGS,
 * DEFAULT_EXPORT_OPTIONS, DEFAULT_ENGINE_CONFIG, DEFAULT_PERSISTED_SETTINGS,
 * QUALITY_LABELS, TRANSCRIPT_CONFIG, ANALYZE_CONFIG.
 */

import type { ClipSettings, EngineConfig, ExportOptions, PersistedSettings } from './types';

/** A named quick preset that overwrites all clip settings at once. */
export interface ClipPreset {
  key: ClipSettings['qualityMode'];
  label: string;
  description: string;
  settings: Omit<ClipSettings, 'qualityMode'>;
}

/** The three quick presets surfaced on the Home screen. */
export const CLIP_PRESETS: readonly ClipPreset[] = [
  {
    key: 'fast',
    label: 'Quick',
    description: 'Coarse transcription chunks, fast pass',
    settings: { maxClips: 5, minDuration: 15, maxDuration: 45 },
  },
  {
    key: 'balanced',
    label: 'Balanced',
    description: 'Good precision, moderate speed',
    settings: { maxClips: 6, minDuration: 15, maxDuration: 60 },
  },
  {
    key: 'hq',
    label: 'HQ',
    description: 'Finest chunking, slower analysis',
    settings: { maxClips: 8, minDuration: 10, maxDuration: 75 },
  },
] as const;

/**
 * Return the preset whose settings exactly match the given clip settings,
 * or null when the user has customized values.
 *
 * @param s Current clip settings.
 * @returns Matching preset key or null.
 */
export function matchPreset(s: ClipSettings): ClipSettings['qualityMode'] | null {
  for (const p of CLIP_PRESETS) {
    if (
      p.settings.maxClips === s.maxClips &&
      p.settings.minDuration === s.minDuration &&
      p.settings.maxDuration === s.maxDuration
    ) {
      return p.key;
    }
  }
  return null;
}

/** Factory defaults for clip settings. */
export const DEFAULT_CLIP_SETTINGS: ClipSettings = {
  maxClips: 6,
  minDuration: 15,
  maxDuration: 60,
  qualityMode: 'balanced',
};

/** Factory defaults for export options. */
export const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
  aspect: 'original',
  captions: 'srt',
  maxHeight: 1080,
  outputDir: '.cuttiko/exports',
};

/** Factory defaults for the LOCAL engine configuration (no cloud involved). */
export const DEFAULT_ENGINE_CONFIG: EngineConfig = {
  ollamaUrl: 'http://127.0.0.1:11434',
  ollamaModel: '',
  whisperBin: '',
  whisperModel: '',
  ffmpegPath: '',
  ytdlpPath: '',
  demoMode: false,
};

/** Factory defaults for the whole persisted-settings schema. */
export const DEFAULT_PERSISTED_SETTINGS: PersistedSettings = {
  clipSettings: DEFAULT_CLIP_SETTINGS,
  exportDefaults: DEFAULT_EXPORT_OPTIONS,
  engines: DEFAULT_ENGINE_CONFIG,
  theme: 'dark',
  reduceMotion: false,
  onboarded: false,
};

/** Display labels for the quality radio group. */
export const QUALITY_LABELS: Record<ClipSettings['qualityMode'], string> = {
  fast: 'Fast',
  balanced: 'Balanced',
  hq: 'HQ',
};

/**
 * Transcription chunking configuration (whisper.cpp runner). `targetChunk`/
 * `maxChunk` bound the per-call audio lengths; `minSilence` is the silence
 * duration ffmpeg must detect to consider a cut point; `maxChunks` caps total
 * whisper invocations per job (roughly the first ~40 minutes of speech).
 */
export const TRANSCRIPT_CONFIG = {
  targetChunkSec: 24,
  maxChunkSec: 40,
  minSilenceSec: 0.35,
  maxChunks: 120,
  sampleRateHz: 16000,
} as const;

/** LLM analysis configuration (temperature per PROMPT §6.10). */
export const ANALYZE_CONFIG = {
  temperature: 0.4,
  maxTranscriptChars: 280000,
} as const;
