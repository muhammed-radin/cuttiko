/**
 * Settings store: clip settings + export defaults + appearance, persisted
 * immediately on every change (optimistic local update, then server sync).
 *
 * Exports: useSettingsStore.
 */

import { create } from 'zustand';
import { cuttikoApi } from '@/lib/cuttiko/client/api';
import { DEFAULT_CLIP_SETTINGS, DEFAULT_ENGINE_CONFIG, DEFAULT_EXPORT_OPTIONS } from '@/lib/cuttiko/shared/presets';
import type { ClipSettings, EngineConfig, ExportOptions, PersistedSettings } from '@/lib/cuttiko/shared/types';

/** Settings state shape. */
interface SettingsState {
  clipSettings: ClipSettings;
  exportDefaults: ExportOptions;
  engines: EngineConfig;
  loaded: boolean;

  /**
   * Hydrate from the server (boot).
   */
  load: () => Promise<void>;

  /**
   * Update clip settings (persisted immediately). Enforces maxDuration >
   * minDuration.
   *
   * @param patch Partial clip settings.
   */
  updateClipSettings: (patch: Partial<ClipSettings>) => Promise<void>;

  /**
   * Update export defaults (persisted immediately).
   *
   * @param patch Partial export options.
   */
  updateExportDefaults: (patch: Partial<ExportOptions>) => Promise<void>;

  /**
   * Update local engine configuration (persisted immediately).
   *
   * @param patch Partial engine config.
   */
  updateEngines: (patch: Partial<EngineConfig>) => Promise<void>;

  /**
   * Update appearance prefs (persisted immediately; app store syncs).
   *
   * @param patch Partial persisted settings (theme / reduceMotion / onboarded).
   */
  updateAppearance: (patch: Partial<Pick<PersistedSettings, 'theme' | 'reduceMotion' | 'onboarded'>>) => Promise<void>;
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  clipSettings: { ...DEFAULT_CLIP_SETTINGS },
  exportDefaults: { ...DEFAULT_EXPORT_OPTIONS },
  engines: { ...DEFAULT_ENGINE_CONFIG },
  loaded: false,

  load: async () => {
    try {
      const settings = await cuttikoApi.getSettings();
      set({
        clipSettings: settings.clipSettings,
        exportDefaults: settings.exportDefaults,
        engines: settings.engines,
        loaded: true,
      });
    } catch {
      set({ loaded: true });
    }
  },

  updateClipSettings: async (patch) => {
    const current = get().clipSettings;
    const next: ClipSettings = { ...current, ...patch };
    // Enforce invariants: min >= 5, max >= min + 5.
    if (next.minDuration < 5) next.minDuration = 5;
    if (next.minDuration > 120) next.minDuration = 120;
    if (next.maxDuration < next.minDuration + 5) next.maxDuration = next.minDuration + 5;
    if (next.maxDuration > 300) next.maxDuration = 300;
    set({ clipSettings: next });
    await cuttikoApi.updateSettings({ clipSettings: next }).catch(() => undefined);
  },

  updateExportDefaults: async (patch) => {
    const next = { ...get().exportDefaults, ...patch };
    set({ exportDefaults: next });
    await cuttikoApi.updateSettings({ exportDefaults: next }).catch(() => undefined);
  },

  updateEngines: async (patch) => {
    const next = { ...get().engines, ...patch };
    set({ engines: next });
    await cuttikoApi.updateSettings({ engines: next }).catch(() => undefined);
  },

  updateAppearance: async (patch) => {
    await cuttikoApi.updateSettings(patch).catch(() => undefined);
  },
}));
