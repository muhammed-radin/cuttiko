/**
 * Setup store: granular engine probes + live install-task state for the
 * engine/model installer page ("Install via Cuttiko" / manual setup).
 *
 * Exports: useSetupStore.
 */

import { create } from 'zustand';
import { cuttikoApi } from '@/lib/cuttiko/client/api';
import { useCapabilitiesStore } from './capabilities';
import type { InstallTarget, InstallTaskState, SetupStatus } from '@/lib/cuttiko/shared/installer';

/** Setup state shape. */
interface SetupState {
  /** Granular probes (null while loading). */
  status: SetupStatus | null;
  /** Whether the initial probe is loading. */
  loading: boolean;
  /** Live install task (null = never ran on this session). */
  task: InstallTaskState | null;
  /** Selected whisper model file for the installer. */
  whisperModelFile: string;
  /** Selected Ollama model tag for the installer. */
  ollamaModelTag: string;
  /** Currently open manual-setup dialog target (null = closed). */
  manualTarget: InstallTarget | null;

  /**
   * Probe all engines live.
   */
  refresh: () => Promise<void>;

  /**
   * Start an install; optimistic task state until events arrive.
   *
   * @param target Install target.
   * @param options Model file / tag options.
   */
  startInstall: (
    target: InstallTarget,
    options?: { whisperModelFile?: string; ollamaModelTag?: string },
  ) => Promise<void>;

  /** Cancel the running install. */
  cancelInstall: () => Promise<void>;

  /** Poll the install task once (used on mount to re-attach to a run). */
  pollTask: () => Promise<void>;

  /** Internal: socket-driven task update. */
  _onTask: (task: InstallTaskState) => void;

  /**
   * Open/close the manual-setup dialog.
   *
   * @param target Target or null to close.
   */
  setManualTarget: (target: InstallTarget | null) => void;

  /**
   * Set installer selections.
   *
   * @param patch Selection patch.
   */
  setSelection: (patch: Partial<Pick<SetupState, 'whisperModelFile' | 'ollamaModelTag'>>) => void;
}

export const useSetupStore = create<SetupState>((set, get) => ({
  status: null,
  loading: false,
  task: null,
  whisperModelFile: 'ggml-base.bin',
  ollamaModelTag: 'llama3.2:3b',
  manualTarget: null,

  refresh: async () => {
    set({ loading: true });
    try {
      const status = await cuttikoApi.setupStatus();
      set({ status, loading: false });
    } catch {
      set({ loading: false });
    }
  },

  startInstall: async (target, options = {}) => {
    const merged = {
      ...(target === 'whisper-model' ? { whisperModelFile: get().whisperModelFile } : {}),
      ...(target === 'ollama-model' ? { ollamaModelTag: get().ollamaModelTag } : {}),
      ...options,
    };
    try {
      const { task } = await cuttikoApi.installStart(target, merged);
      set({ task });
    } catch (e) {
      // Surface busy/unsupported errors inline as a failed task card.
      const message = e instanceof Error ? e.message : 'Install failed to start';
      set({
        task: {
          target,
          status: 'error',
          percent: null,
          detail: 'Could not start installation.',
          receivedBytes: 0,
          totalBytes: null,
          updatedAt: new Date().toISOString(),
          error: message,
        },
      });
    }
  },

  cancelInstall: async () => {
    try {
      const { task } = await cuttikoApi.installCancel();
      if (task) set({ task });
    } catch {
      // Best-effort — the socket error event will update state anyway.
    }
  },

  pollTask: async () => {
    try {
      const { task } = await cuttikoApi.installStatus();
      if (task) set({ task });
    } catch {
      // Ignore — endpoint may not exist during HMR.
    }
  },

  _onTask: (task) => {
    set({ task });
    if (task.status === 'done' || task.status === 'error' || task.status === 'cancelled') {
      // Engine availability changed — refresh probes + status pill.
      void get().refresh();
      void useCapabilitiesStore.getState().refresh();
    }
  },

  setManualTarget: (target) => set({ manualTarget: target }),

  setSelection: (patch) => set(patch),
}));
