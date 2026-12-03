/**
 * Persisted settings service (electron-store equivalent, backed by the
 * Prisma `Setting` table). Values are validated on read; invalid values are
 * reset to defaults with a warning.
 *
 * Exports: settingsService.
 */

import { db } from '@/lib/db';
import { logger } from './logger';
import {
  DEFAULT_PERSISTED_SETTINGS,
} from '../shared/presets';
import type { AppSettings, ClipSettings, EngineConfig, ExportOptions, PersistedSettings } from '../shared/types';

const KEY = 'persisted';

/**
 * Serialize settings writes: concurrent PATCHes must not read-modify-write
 * over each other (e.g. onboarding firing engines + onboarded at once).
 */
let writeChain: Promise<unknown> = Promise.resolve();

/**
 * Narrow an unknown value into a fully-typed `PersistedSettings`, filling
 * missing/invalid fields from defaults.
 *
 * @param raw Parsed JSON from the store.
 * @returns Validated settings object.
 */
function coerce(raw: unknown): PersistedSettings {
  const out: PersistedSettings = structuredClone(DEFAULT_PERSISTED_SETTINGS);
  if (typeof raw !== 'object' || raw === null) return out;
  const r = raw as Partial<PersistedSettings>;

  if (r.theme === 'dark' || r.theme === 'light' || r.theme === 'system') out.theme = r.theme;
  if (typeof r.reduceMotion === 'boolean') out.reduceMotion = r.reduceMotion;
  if (typeof r.onboarded === 'boolean') out.onboarded = r.onboarded;

  if (typeof r.engines === 'object' && r.engines !== null) {
    const e = r.engines as Partial<EngineConfig>;
    if (typeof e.ollamaUrl === 'string' && /^https?:\/\//.test(e.ollamaUrl.trim()) && e.ollamaUrl.trim().length <= 200) {
      out.engines.ollamaUrl = e.ollamaUrl.trim().replace(/\/+$/, '');
    }
    if (typeof e.ollamaModel === 'string' && e.ollamaModel.length <= 120) out.engines.ollamaModel = e.ollamaModel.trim();
    if (typeof e.whisperBin === 'string' && e.whisperBin.length <= 500) out.engines.whisperBin = e.whisperBin.trim();
    if (typeof e.whisperModel === 'string' && e.whisperModel.length <= 500) out.engines.whisperModel = e.whisperModel.trim();
    if (typeof e.ffmpegPath === 'string' && e.ffmpegPath.length <= 500) out.engines.ffmpegPath = e.ffmpegPath.trim();
    if (typeof e.ytdlpPath === 'string' && e.ytdlpPath.length <= 500) out.engines.ytdlpPath = e.ytdlpPath.trim();
    if (typeof e.demoMode === 'boolean') out.engines.demoMode = e.demoMode;
  }

  if (typeof r.clipSettings === 'object' && r.clipSettings !== null) {
    const c = r.clipSettings as Partial<ClipSettings>;
    if (typeof c.maxClips === 'number' && c.maxClips >= 1 && c.maxClips <= 20) out.clipSettings.maxClips = Math.round(c.maxClips);
    if (typeof c.minDuration === 'number' && c.minDuration >= 5 && c.minDuration <= 120) out.clipSettings.minDuration = c.minDuration;
    if (typeof c.maxDuration === 'number' && c.maxDuration >= 10 && c.maxDuration <= 300) out.clipSettings.maxDuration = c.maxDuration;
    if (c.qualityMode === 'fast' || c.qualityMode === 'balanced' || c.qualityMode === 'hq') out.clipSettings.qualityMode = c.qualityMode;
    if (out.clipSettings.maxDuration <= out.clipSettings.minDuration) {
      out.clipSettings.maxDuration = Math.min(300, out.clipSettings.minDuration + 15);
      logger.warn('settings: invalid maxDuration <= minDuration, reset', { clipSettings: { ...out.clipSettings } });
    }
  }

  if (typeof r.exportDefaults === 'object' && r.exportDefaults !== null) {
    const e = r.exportDefaults as Partial<ExportOptions>;
    if (e.aspect === 'original' || e.aspect === 'vertical') out.exportDefaults.aspect = e.aspect;
    if (e.captions === 'none' || e.captions === 'srt' || e.captions === 'burned' || e.captions === 'both') out.exportDefaults.captions = e.captions;
    if (e.maxHeight === 480 || e.maxHeight === 720 || e.maxHeight === 1080 || e.maxHeight === 2160) out.exportDefaults.maxHeight = e.maxHeight;
    if (typeof e.outputDir === 'string' && e.outputDir.length > 0) out.exportDefaults.outputDir = e.outputDir;
  }

  return out;
}

/** Settings service facade. */
export const settingsService = {
  /**
   * Load persisted settings, coercing to defaults when missing/corrupt.
   *
   * @returns Validated persisted settings.
   * @throws Never — falls back to defaults on any storage error.
   */
  async all(): Promise<PersistedSettings> {
    try {
      const row = await db.setting.findUnique({ where: { key: KEY } });
      if (!row) return structuredClone(DEFAULT_PERSISTED_SETTINGS);
      return coerce(JSON.parse(row.value));
    } catch (e) {
      logger.warn('settings: read failed, using defaults', { error: String(e) });
      return structuredClone(DEFAULT_PERSISTED_SETTINGS);
    }
  },

  /**
   * Persist a partial settings patch (deep-merged with current values).
   *
   * @param patch Partial settings object.
   * @returns The new persisted settings.
   */
  async update(patch: Partial<AppSettings>): Promise<PersistedSettings> {
    // Queue behind any in-flight write so read-merge-write is atomic.
    const run = writeChain.then(async () => {
      const current = await settingsService.all();
      const merged: PersistedSettings = {
        ...current,
        ...(patch.theme !== undefined ? { theme: patch.theme } : {}),
        ...(patch.reduceMotion !== undefined ? { reduceMotion: patch.reduceMotion } : {}),
        ...(patch.onboarded !== undefined ? { onboarded: patch.onboarded } : {}),
        ...(patch.engines !== undefined
          ? { engines: { ...current.engines, ...patch.engines } }
          : {}),
        ...(patch.clipSettings !== undefined
          ? { clipSettings: { ...current.clipSettings, ...patch.clipSettings } }
          : {}),
        ...(patch.exportDefaults !== undefined
          ? { exportDefaults: { ...current.exportDefaults, ...patch.exportDefaults } }
          : {}),
      };
      const validated = coerce(merged);
      await db.setting.upsert({
        where: { key: KEY },
        update: { value: JSON.stringify(validated) },
        create: { key: KEY, value: JSON.stringify(validated) },
      });
      return validated;
    });
    writeChain = run.catch(() => undefined);
    return run;
  },
};
