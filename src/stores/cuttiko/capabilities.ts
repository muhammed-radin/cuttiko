/**
 * Capabilities + engine store: engine status for the StatusPill and the
 * capability cards for the Models section.
 *
 * Exports: useCapabilitiesStore.
 */

import { create } from 'zustand';
import { cuttikoApi } from '@/lib/cuttiko/client/api';
import type { CapabilityInfo, EngineStatus, ModelsListResult } from '@/lib/cuttiko/shared/types';

/** Capabilities state shape. */
interface CapabilitiesState {
  capabilities: CapabilityInfo[];
  status: EngineStatus | null;
  models: ModelsListResult | null;
  loading: boolean;
  checking: boolean;

  /**
   * Refresh capabilities + engine status (cheap).
   */
  refresh: () => Promise<void>;

  /**
   * Deep engine check (live LLM probe).
   *
   * @returns Fresh status.
   */
  check: () => Promise<EngineStatus>;
}

export const useCapabilitiesStore = create<CapabilitiesState>((set) => ({
  capabilities: [],
  status: null,
  models: null,
  loading: false,
  checking: false,

  refresh: async () => {
    set({ loading: true });
    try {
      const data = await cuttikoApi.listCapabilities();
      set({ capabilities: data.capabilities, status: data.status, models: data.models });
    } catch {
      // Leave previous state; StatusPill falls back to offline styling.
    } finally {
      set({ loading: false });
    }
  },

  check: async () => {
    set({ checking: true });
    try {
      const status = await cuttikoApi.checkEngines();
      set({ status });
      // Refresh capability cards to reflect the fresh status.
      void cuttikoApi.listCapabilities().then((data) => set({ capabilities: data.capabilities, status: data.status, models: data.models })).catch(() => undefined);
      return status;
    } finally {
      set({ checking: false });
    }
  },
}));
