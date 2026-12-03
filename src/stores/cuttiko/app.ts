/**
 * App-level store: current screen (web router), theme, motion prefs, sidebar.
 *
 * Exports: useAppStore, Screen type.
 */

import { create } from 'zustand';
import { cuttikoApi } from '@/lib/cuttiko/client/api';
import type { PersistedSettings } from '@/lib/cuttiko/shared/types';

/** All screens (web adaptation of the HashRouter routes). */
export type Screen = 'onboarding' | 'home' | 'processing' | 'results' | 'settings' | 'setup';

/** App state shape. */
interface AppState {
  /** Active screen. */
  screen: Screen;
  /** Theme preference. */
  theme: PersistedSettings['theme'];
  /** User prefers reduced motion. */
  reduceMotion: boolean;
  /** Sidebar collapsed state. */
  sidebarCollapsed: boolean;
  /** Onboarding completed. */
  onboarded: boolean;
  /** Whether boot hydration finished. */
  ready: boolean;

  /**
   * Navigate to a screen.
   *
   * @param screen Target screen.
   */
  navigate: (screen: Screen) => void;

  /**
   * Toggle sidebar collapse.
   */
  toggleSidebar: () => void;

  /**
   * Boot: hydrate settings + latest job, then pick the initial screen.
   *
   * @param onLatestJob Callback receiving the latest job snapshot (or null).
   */
  bootstrap: (onLatestJob: (snapshot: import('@/lib/cuttiko/shared/types').JobSnapshot | null) => void) => Promise<void>;

  /**
   * Set theme + reduceMotion locally (settings store persists).
   *
   * @param patch Partial appearance patch.
   */
  setAppearance: (patch: Partial<Pick<AppState, 'theme' | 'reduceMotion' | 'onboarded'>>) => void;
}

export const useAppStore = create<AppState>((set) => ({
  screen: 'home',
  theme: 'dark',
  reduceMotion: false,
  sidebarCollapsed: false,
  onboarded: false,
  ready: false,

  navigate: (screen) => set({ screen }),

  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),

  bootstrap: async (onLatestJob) => {
    try {
      const [settings, latest] = await Promise.all([
        cuttikoApi.getSettings(),
        cuttikoApi.getLatestJob().catch(() => null),
      ]);
      set({
        theme: settings.theme,
        reduceMotion: settings.reduceMotion,
        onboarded: settings.onboarded,
        screen: !settings.onboarded ? 'onboarding' : 'home',
        ready: true,
      });
      onLatestJob(latest);
    } catch {
      set({ ready: true, screen: 'onboarding' });
      onLatestJob(null);
    }
  },

  setAppearance: (patch) => set(patch),
}));
