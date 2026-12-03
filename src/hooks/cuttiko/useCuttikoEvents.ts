/**
 * Live event wiring: connects the renderer to /api/events/stream (SSE,
 * served by the Next.js server itself — no extra processes) and forwards
 * job/engine/install events into the Zustand stores. EventSource reconnects
 * automatically; after every (re)connect the app refreshes engine + setup
 * state and the server replays recent events, so no manual refresh is ever
 * needed.
 *
 * Exports: useCuttikoEvents.
 */

import { useEffect } from 'react';
import { useJobStore } from '@/stores/cuttiko/job';
import { useCapabilitiesStore } from '@/stores/cuttiko/capabilities';
import { useSetupStore } from '@/stores/cuttiko/setup';
import { useAppStore } from '@/stores/cuttiko/app';
import { EVENT_NAMES } from '@/lib/cuttiko/shared/constants';
import type { InstallTaskState } from '@/lib/cuttiko/shared/installer';
import type { Clip, JobError, JobProgress, Transcript, VideoMeta } from '@/lib/cuttiko/shared/types';

/**
 * Subscribe to all push events for the lifetime of the app. Mount once.
 */
export function useCuttikoEvents(): void {
  useEffect(() => {
    const es = new EventSource('/api/events/stream');

    es.onmessage = (e: MessageEvent<string>) => {
      let parsed: { event?: string; payload?: unknown; replay?: boolean };
      try {
        parsed = JSON.parse(e.data) as typeof parsed;
      } catch {
        return;
      }
      const { event, payload, replay } = parsed;
      if (!event) return;

      switch (event) {
        case EVENT_NAMES.jobProgress:
          // Stream-y events are skipped on replay — the store already has
          // newer state, and the terminal complete/error event follows.
          if (!replay) useJobStore.getState()._onProgress(payload as JobProgress);
          break;

        case EVENT_NAMES.jobComplete: {
          const p = payload as { jobId: string; clips: Clip[]; meta: VideoMeta; transcript: Transcript };
          useJobStore.getState()._onComplete(p.jobId, p.clips, p.meta, p.transcript);
          useAppStore.getState().navigate('results');
          break;
        }

        case EVENT_NAMES.jobError:
          useJobStore.getState()._onError(payload as JobError);
          break;

        case EVENT_NAMES.jobLog: {
          if (replay) break;
          const p = payload as { jobId: string; line: string };
          useJobStore.getState()._onLog(p.jobId, p.line);
          break;
        }

        case EVENT_NAMES.exportProgress:
          // Export progress is surfaced via toasts in the ExportDialog.
          break;

        case EVENT_NAMES.engineStatus:
          void useCapabilitiesStore.getState().refresh();
          break;

        case EVENT_NAMES.installProgress:
          useSetupStore.getState()._onTask(payload as InstallTaskState);
          break;
      }
    };

    es.onopen = () => {
      // Fresh status right after connect/reconnect: engine probes + the
      // server's real job state (replayed events fill gaps instantly, then
      // server truth corrects anything stale — e.g. a dismissed job).
      void useCapabilitiesStore.getState().refresh();
      void useJobStore.getState().refreshFromServer();
    };

    // Engines can change outside the app (e.g. `ollama serve` in a terminal):
    // re-probe when the user returns to the window.
    const onFocus = (): void => {
      void useCapabilitiesStore.getState().refresh();
      void useJobStore.getState().refreshFromServer();
    };
    window.addEventListener('focus', onFocus);

    return () => {
      window.removeEventListener('focus', onFocus);
      es.close();
    };
  }, []);
}
