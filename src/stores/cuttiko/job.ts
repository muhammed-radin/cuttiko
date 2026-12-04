/**
 * Job store: mirrors the jobManager lifecycle — start/cancel/reset plus
 * socket event ingestion (progress, complete, error, logs).
 *
 * Exports: useJobStore.
 */

import { create } from 'zustand';
import { cuttikoApi } from '@/lib/cuttiko/client/api';
import type {
  Clip,
  JobError,
  JobProgress,
  JobSnapshot,
  Phase,
  Source,
  Transcript,
  VideoMeta,
  ClipSettings,
} from '@/lib/cuttiko/shared/types';

/** Job state shape. */
interface JobState {
  status: 'idle' | 'running' | 'complete' | 'error' | 'cancelled' | 'interrupted';
  jobId: string | null;
  phase: Phase | null;
  /** Where the current job's video came from (drives stepper skip display). */
  sourceType: 'youtube' | 'local' | null;
  percent: number;
  phasePercent: number | null;
  detail: string;
  runtimeLabel: string;
  startedAt: number | null;
  elapsedMs: number;
  meta: VideoMeta | null;
  clips: Clip[];
  transcript: Transcript | null;
  error: JobError | null;
  logs: string[];
  /** True while the start request is in flight. */
  starting: boolean;

  /**
   * Begin a job, then auto-follow progress events.
   *
   * @param source Source descriptor.
   * @param settings Clip settings.
   */
  begin: (source: Source, settings: ClipSettings) => Promise<void>;

  /**
   * Cancel the active job.
   */
  cancel: () => Promise<void>;

  /**
   * Resume an interrupted (or failed) job from its last checkpoint, then
   * auto-follow progress events like a fresh start.
   */
  resume: () => Promise<void>;

  /**
   * Reset to idle (keeps nothing).
   */
  reset: () => void;

  /**
   * Dismiss a finished job server-side and reset.
   */
  dismiss: () => Promise<void>;

  /**
   * Hydrate from a snapshot (boot restore).
   *
   * @param snapshot Job snapshot or null.
   */
  hydrate: (snapshot: JobSnapshot | null) => void;

  /**
   * Re-sync from the server's latest job (SSE reconnect / window focus).
   * Server truth wins over replayed events so dismissed jobs never haunt
   * the UI. Skipped while a job is starting/running in this tab.
   */
  refreshFromServer: () => Promise<void>;

  /**
   * Patch one clip in place (retrim result).
   *
   * @param clip Updated clip.
   */
  patchClip: (clip: Clip) => void;

  /** Socket event sinks (wired by useJobEvents). */
  _onProgress: (p: JobProgress) => void;
  _onComplete: (jobId: string, clips: Clip[], meta: VideoMeta, transcript: Transcript) => void;
  _onError: (e: JobError) => void;
  _onLog: (jobId: string, line: string) => void;
}

const MAX_LOGS = 500;

export const useJobStore = create<JobState>((set, get) => ({
  status: 'idle',
  jobId: null,
  phase: null,
  sourceType: null,
  percent: 0,
  phasePercent: null,
  detail: '',
  runtimeLabel: '',
  startedAt: null,
  elapsedMs: 0,
  meta: null,
  clips: [],
  transcript: null,
  error: null,
  logs: [],
  starting: false,

  begin: async (source, settings) => {
    set({
      status: 'running',
      starting: true,
      jobId: null,
      phase: 'validate',
      sourceType: source.type,
      percent: 0,
      phasePercent: null,
      detail: 'Starting…',
      runtimeLabel: 'ffmpeg · whisper.cpp · Ollama (all local)',
      startedAt: Date.now(),
      elapsedMs: 0,
      meta: null,
      clips: [],
      transcript: null,
      error: null,
      logs: [],
    });
    try {
      const { jobId } = await cuttikoApi.startClip(source, settings);
      set({ jobId, starting: false });
    } catch (e) {
      const err = e as { code?: string; message?: string };
      set({
        status: 'error',
        starting: false,
        error: {
          jobId: '',
          phase: 'validate',
          code: (err.code ?? 'E_UNKNOWN') as JobError['code'],
          message: err.message ?? 'Failed to start the job.',
        },
      });
    }
  },

  cancel: async () => {
    const jobId = get().jobId;
    if (!jobId) return;
    await cuttikoApi.cancelJob(jobId).catch(() => undefined);
    set({ status: 'cancelled', detail: 'Cancelled' });
  },

  resume: async () => {
    const jobId = get().jobId;
    if (!jobId) return;
    set({
      status: 'running',
      phase: 'validate',
      percent: 0,
      phasePercent: null,
      detail: 'Resuming — checking saved progress…',
      error: null,
      startedAt: Date.now(),
      elapsedMs: 0,
    });
    try {
      await cuttikoApi.resumeJob(jobId);
      // Progress events take over from here.
    } catch (e) {
      const err = e as { code?: string; message?: string };
      set({
        status: 'error',
        error: {
          jobId,
          phase: get().phase ?? 'validate',
          code: (err.code ?? 'E_UNKNOWN') as JobError['code'],
          message: err.message ?? 'Resume failed — start a new clip instead.',
        },
      });
    }
  },

  reset: () =>
    set({
      status: 'idle',
      jobId: null,
      phase: null,
      sourceType: null,
      percent: 0,
      phasePercent: null,
      detail: '',
      runtimeLabel: '',
      startedAt: null,
      elapsedMs: 0,
      meta: null,
      clips: [],
      transcript: null,
      error: null,
      logs: [],
      starting: false,
    }),

  dismiss: async () => {
    const jobId = get().jobId;
    if (jobId) await cuttikoApi.dismissJob(jobId).catch(() => undefined);
    get().reset();
  },

  hydrate: (snapshot) => {
    if (!snapshot) return;
    set({
      status: snapshot.status === 'running' ? 'running' : snapshot.status,
      jobId: snapshot.jobId,
      phase: snapshot.phase,
      sourceType: snapshot.sourceType,
      percent: snapshot.percent,
      phasePercent: snapshot.phasePercent,
      detail: snapshot.detail,
      runtimeLabel: snapshot.runtimeLabel,
      // A running snapshot keeps ticking: reconstruct its wall-clock base.
      startedAt: snapshot.status === 'running' ? Date.now() - snapshot.elapsedMs : null,
      elapsedMs: snapshot.elapsedMs,
      meta: snapshot.meta,
      clips: snapshot.clips,
      transcript: snapshot.transcript,
      error: snapshot.error,
      logs: snapshot.logs,
    });
  },

  refreshFromServer: async () => {
    const s = get();
    // A live job is starting/running in this tab — the event stream will
    // keep it updated; do not clobber it with a snapshot fetch.
    if (s.starting || (s.status === 'running' && s.jobId)) return;
    try {
      const snapshot = await cuttikoApi.getLatestJob();
      if (snapshot) {
        get().hydrate(snapshot);
      } else if (get().status !== 'running') {
        get().reset();
      }
    } catch {
      // Keep local state on fetch failure.
    }
  },

  patchClip: (clip) =>
    set((s) => ({ clips: s.clips.map((c) => (c.id === clip.id ? clip : c)) })),

  _onProgress: (p) =>
    set((s) => ({
      jobId: p.jobId,
      phase: p.phase,
      percent: p.percent,
      phasePercent: p.phasePercent ?? null,
      detail: p.detail,
      ...(p.runtimeLabel ? { runtimeLabel: p.runtimeLabel } : {}),
      elapsedMs: p.elapsedMs,
      status: s.status === 'idle' || s.status === 'cancelled' || s.status === 'error' || s.status === 'interrupted'
        ? 'running'
        : s.status,
    })),

  _onComplete: (jobId, clips, meta, transcript) =>
    set({
      status: 'complete',
      jobId,
      clips,
      meta,
      transcript,
      percent: 100,
      detail: `Found ${clips.length} clips`,
      error: null,
    }),

  _onError: (e) => set({ status: 'error', error: e }),

  _onLog: (jobId, line) =>
    set((s) => {
      if (s.jobId && jobId !== s.jobId) return {};
      const logs = [...s.logs, line];
      if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
      return { logs };
    }),
}));
