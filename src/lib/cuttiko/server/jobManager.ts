/**
 * Job orchestrator (PROMPT §6.11). One active job at a time. Owns the full
 * pipeline: validate → metadata → download → extract → transcribe → analyze
 * → cut → finalize, emitting throttled progress events over the socket
 * bridge, persisting job/clip state to the database, and cleaning up temp
 * dirs on cancel/dismissal.
 *
 * Exports: jobManager, getJobManager.
 */

import fs from 'fs';
import path from 'path';
import { db } from '@/lib/db';
import { CuttikoError, toJobError } from '../shared/errors';
import { PHASE_WEIGHTS } from '../shared/constants';
import { ProgressThrottle, emitEvent } from './emitter';
import { logger } from './logger';
import { jobDir, ensureWorkspace, safeRemove } from './paths';
import { ffmpegService } from './ffmpeg';
import { transcribeService } from './transcribe';
import { analyzeTranscript } from './analyze';
import { writeSrtForClip } from './srt';
import { sourceService, type ResolvedSource } from './source';
import { registerMedia, clearJobMedia } from './allowlist';
import { jobLog, jobLogStore } from './joblog';
import { settingsService } from './settings';
import type {
  Clip,
  ClipSettings,
  EngineConfig,
  JobError,
  JobProgress,
  JobSnapshot,
  Phase,
  Source,
  Transcript,
  VideoMeta,
} from '../shared/types';

/** In-memory state for the active job (DB is the source of truth for snapshots). */
interface ActiveJob {
  jobId: string;
  settings: ClipSettings;
  engine: EngineConfig;
  phase: Phase;
  startedAt: number;
  endedAt: number | null;
  cancelled: boolean;
  abort: AbortController;
  throttle: ProgressThrottle;
  logs: string[];
  source: Source;
}

const g = globalThis as unknown as { __cuttikoJob?: ActiveJob | null };
if (g.__cuttikoJob === undefined) g.__cuttikoJob = null;

/**
 * Validate clip settings before accepting a job.
 *
 * @param s Candidate settings.
 * @throws CuttikoError E_INVALID_SETTINGS on violations.
 */
function validateSettings(s: ClipSettings): void {
  if (!Number.isFinite(s.minDuration) || s.minDuration < 5 || s.minDuration > 120) {
    throw new CuttikoError('E_INVALID_SETTINGS', `minDuration=${s.minDuration}`);
  }
  if (!Number.isFinite(s.maxDuration) || s.maxDuration <= s.minDuration || s.maxDuration > 300) {
    throw new CuttikoError('E_INVALID_SETTINGS', `maxDuration=${s.maxDuration} minDuration=${s.minDuration}`);
  }
  if (!Number.isInteger(s.maxClips) || s.maxClips < 1 || s.maxClips > 20) {
    throw new CuttikoError('E_INVALID_SETTINGS', `maxClips=${s.maxClips}`);
  }
}

/**
 * Compute overall percent from phase weights.
 *
 * @param phasesBefore Sum of weights of fully completed phases.
 * @param phase Current phase weight.
 * @param phasePercent 0-100 progress within the current phase.
 * @returns Overall 0-100 percent.
 */
function overallPercent(phasesBefore: number, phase: Phase, phasePercent: number): number {
  const w = PHASE_WEIGHTS[phase] ?? 0;
  const pct = phasesBefore + (w * Math.min(100, Math.max(0, phasePercent))) / 100;
  return Math.min(99.5, Math.max(0, pct));
}

/**
 * Sum weights of all phases strictly before `phase` in execution order.
 *
 * @param phase Current phase.
 * @returns Cumulative weight before it.
 */
function weightBefore(phase: Phase): number {
  const order: Phase[] = ['validate', 'metadata', 'download', 'extract', 'transcribe', 'analyze', 'cut', 'finalize'];
  let sum = 0;
  for (const p of order) {
    if (p === phase) break;
    sum += PHASE_WEIGHTS[p] ?? 0;
  }
  return sum;
}

/** JobManager facade. */
export const jobManager = {
  /**
   * Whether a job is currently running.
   *
   * @returns True when a job is active.
   */
  isRunning(): boolean {
    const job = g.__cuttikoJob ?? null;
    return job !== null && job.endedAt === null && !job.cancelled;
  },

  /**
   * Start a new clipping job.
   *
   * @param input.source Source descriptor (youtube url or local uploadId).
   * @param input.settings Clip settings.
   * @returns The created jobId.
   * @throws CuttikoError E_JOB_IN_PROGRESS / E_INVALID_SETTINGS / E_INVALID_PAYLOAD.
   */
  async startJob(input: { source: Source; settings: ClipSettings }): Promise<{ jobId: string }> {
    if (jobManager.isRunning()) throw new CuttikoError('E_JOB_IN_PROGRESS');
    validateSettings(input.settings);
    if (input.source.type === 'youtube' && !/^https?:\/\//.test(input.source.url)) {
      throw new CuttikoError('E_INVALID_PAYLOAD', 'source.url must be an http(s) URL');
    }

    // Engine configuration always comes from server-side persisted settings
    // (the client never supplies engine endpoints).
    const persisted = await settingsService.all();

    ensureWorkspace();
    const jobId = `job_${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`;
    const job: ActiveJob = {
      jobId,
      settings: input.settings,
      engine: persisted.engines,
      phase: 'validate',
      startedAt: Date.now(),
      endedAt: null,
      cancelled: false,
      abort: new AbortController(),
      throttle: new ProgressThrottle(10),
      logs: [],
      source: input.source,
    };
    g.__cuttikoJob = job;

    await db.job.create({
      data: {
        id: jobId,
        sourceType: input.source.type,
        sourceRef: input.source.type === 'youtube' ? input.source.url : input.source.uploadId,
        title: input.source.type === 'local' ? input.source.fileName : input.source.url,
        status: 'running',
        phase: 'validate',
        percent: 0,
        settingsJson: JSON.stringify(input.settings),
        startedAt: new Date(job.startedAt),
        updatedAt: new Date(job.startedAt),
      },
    });

    logger.info('job started', { jobId, source: input.source.type });
    // Pipeline runs in the background; the route returns the jobId immediately.
    void jobManager.runPipeline(job).catch(() => undefined);
    return { jobId };
  },

  /**
   * Emit throttled progress for the active job (DB + socket).
   *
   * @param job Active job.
   * @param phase Current phase.
   * @param phasePercent 0-100 within phase.
   * @param detail Human status line.
   * @param runtimeLabel Runtime badge text (optional).
   */
  async emitProgress(job: ActiveJob, phase: Phase, phasePercent: number, detail: string, runtimeLabel?: string): Promise<void> {
    job.phase = phase;
    const percent = overallPercent(weightBefore(phase), phase, phasePercent);
    const payload: JobProgress = {
      jobId: job.jobId,
      phase,
      percent: Math.round(percent * 10) / 10,
      phasePercent: Math.round(phasePercent * 10) / 10,
      detail,
      ...(runtimeLabel ? { runtimeLabel } : {}),
      elapsedMs: Date.now() - job.startedAt,
    };
    job.throttle.offer(EVENTS_PORT_EVENT.jobProgress, payload);
    await db.job.update({
      where: { id: job.jobId },
      data: { phase, percent, detail, updatedAt: new Date(), ...(runtimeLabel ? { runtimeLabel } : {}) },
    }).catch(() => undefined);
  },

  /**
   * Execute the whole pipeline for a job. Never throws to callers; failures
   * are persisted + emitted as clip:error.
   *
   * @param job Active job record.
   */
  async runPipeline(job: ActiveJob): Promise<void> {
    const signal = job.abort.signal;
    const dir = jobDir(job.jobId);
    let resolved: ResolvedSource | null = null;
    let phase: Phase = 'validate';
    const runtimeLabel = job.engine.demoMode
      ? 'demo mode · all local'
      : 'ffmpeg · whisper.cpp · Ollama (all local)';

    try {
      // ── validate
      await jobManager.emitProgress(job, 'validate', 0, 'Validating request', runtimeLabel);
      if (!signal.aborted) {
        phase = 'metadata';
        await jobManager.emitProgress(job, 'metadata', 10, 'Resolving source', runtimeLabel);
        resolved = await sourceService.resolve(job.source, job.jobId, signal, (p) => {
          void jobManager.emitProgress(job, 'download', p, `Fetching video ${Math.round(p)}%`);
        });
        jobLog(job.jobId, `Source resolved: ${resolved.meta.title} (${resolved.meta.durationLabel})`);
      }

      // ── download progress is emitted via resolve callback; metadata complete
      await jobManager.emitProgress(job, 'metadata', 100, resolved!.meta.title, runtimeLabel);
      await db.job.update({
        where: { id: job.jobId },
        data: { title: resolved!.meta.title, metaJson: JSON.stringify(resolved!.meta), updatedAt: new Date() },
      }).catch(() => undefined);

      // ── extract audio
      phase = 'extract';
      const wavPath = path.join(dir, 'audio.wav');
      await jobManager.emitProgress(job, 'extract', 0, 'Extracting audio track');
      await ffmpegService.extractAudio(resolved!.videoPath, wavPath, resolved!.meta.duration, (p) => {
        void jobManager.emitProgress(job, 'extract', p, `Extracting audio ${Math.round(p)}%`);
      }, signal);
      jobLog(job.jobId, 'Audio extracted (16 kHz mono WAV)');

      // ── transcribe
      phase = 'transcribe';
      await jobManager.emitProgress(job, 'transcribe', 0, 'Transcribing speech');
      const transcript: Transcript = await transcribeService.transcribe({
        wavPath,
        workDir: dir,
        durationSec: resolved!.meta.duration,
        engine: job.engine,
        signal,
        onProgress: (p, detail) => {
          void jobManager.emitProgress(job, 'transcribe', p, detail);
        },
      });
      await fs.promises.writeFile(path.join(dir, 'transcript.json'), JSON.stringify(transcript), 'utf8');
      jobLog(job.jobId, `Transcript ready: ${transcript.segments.length} segments in ${Math.round(transcript.elapsedMs / 1000)}s`);
      await db.job.update({
        where: { id: job.jobId },
        data: { transcriptJson: JSON.stringify(transcript), updatedAt: new Date() },
      }).catch(() => undefined);

      // ── analyze
      phase = 'analyze';
      await jobManager.emitProgress(job, 'analyze', 5, 'AI is selecting highlights');
      const candidates = await analyzeTranscript({
        transcript,
        settings: job.settings,
        videoDuration: resolved!.meta.duration,
        engine: job.engine,
        signal,
        onProgress: (p, detail) => {
          void jobManager.emitProgress(job, 'analyze', p, detail);
        },
      });
      jobLog(job.jobId, `AI selected ${candidates.length} highlight${candidates.length === 1 ? '' : 's'}`);

      // ── cut
      phase = 'cut';
      const clipsDir = path.join(dir, 'clips');
      await fs.promises.mkdir(clipsDir, { recursive: true });
      const clips: Clip[] = [];
      for (let i = 0; i < candidates.length; i += 1) {
        if (signal.aborted) throw new CuttikoError('E_CANCELLED');
        const cand = candidates[i];
        const pct = (i / candidates.length) * 100;
        await jobManager.emitProgress(job, 'cut', pct, `Cutting clip ${i + 1}/${candidates.length}`);

        const clipId = `c_${job.jobId}_${i}`;
        const clipPath = path.join(clipsDir, `clip_${i}.mp4`);
        const srtPath = path.join(clipsDir, `clip_${i}.srt`);
        const thumbPath = path.join(clipsDir, `clip_${i}.jpg`);

        await ffmpegService.cutClip(resolved!.videoPath, clipPath, cand.start, cand.end, signal);
        const srtContent = await writeSrtForClip(transcript.segments, cand.start, cand.end, srtPath);
        let thumbId = '';
        try {
          await ffmpegService.extractThumbnail(resolved!.videoPath, cand.start + 1, thumbPath);
          thumbId = registerMedia(thumbPath, `t_${clipId}`);
        } catch {
          thumbId = '';
        }

        const clip: Clip = {
          id: clipId,
          filePath: clipPath,
          previewUrl: `/api/media/${registerMedia(clipPath, clipId)}`,
          title: cand.title,
          reason: cand.reason,
          start: Math.round(cand.start * 10) / 10,
          end: Math.round(cand.end * 10) / 10,
          duration: Math.round((cand.end - cand.start) * 10) / 10,
          score: Math.round(cand.score * 100) / 100,
          srtPath,
          srtId: registerMedia(srtPath, `s_${clipId}`),
          thumbId,
        };
        clips.push(clip);

        await db.clip.create({
          data: {
            id: clip.id,
            jobId: job.jobId,
            idx: i,
            start: clip.start,
            end: clip.end,
            duration: clip.duration,
            title: clip.title,
            reason: clip.reason,
            score: clip.score,
            filePath: clip.filePath,
            srtPath,
            thumbPath: thumbPath,
            srtContent,
          },
        }).catch(() => undefined);
        jobLog(job.jobId, `Clip ${i + 1} cut: "${clip.title}" (${clip.duration}s)`);
      }

      // ── finalize
      phase = 'finalize';
      await jobManager.emitProgress(job, 'finalize', 50, 'Wrapping up');
      job.endedAt = Date.now();
      await db.job.update({
        where: { id: job.jobId },
        data: { status: 'complete', phase: 'finalize', percent: 100, detail: `Found ${clips.length} clips`, updatedAt: new Date() },
      }).catch(() => undefined);
      job.throttle.flush(EVENTS_PORT_EVENT.jobProgress, {
        jobId: job.jobId,
        phase: 'finalize',
        percent: 100,
        detail: `Found ${clips.length} clips`,
        elapsedMs: Date.now() - job.startedAt,
      } satisfies JobProgress);
      emitEvent(EVENTS_PORT_EVENT.jobComplete, {
        jobId: job.jobId,
        clips,
        meta: resolved!.meta,
        transcript,
      } satisfies import('../shared/types').JobComplete);
      logger.info('job complete', { jobId: job.jobId, clips: clips.length });
    } catch (e) {
      const jobError: JobError = toJobError(e, job.jobId, phase);
      job.endedAt = Date.now();
      const cancelled = jobError.code === 'E_CANCELLED' || signal.aborted;
      await db.job.update({
        where: { id: job.jobId },
        data: {
          status: cancelled ? 'cancelled' : 'error',
          errorJson: JSON.stringify(jobError),
          updatedAt: new Date(),
        },
      }).catch(() => undefined);
      if (cancelled) {
        await safeRemove(dir);
        logger.info('job cancelled', { jobId: job.jobId });
        emitEvent(EVENTS_PORT_EVENT.jobError, { ...jobError, code: 'E_CANCELLED', message: 'Cancelled.' });
      } else {
        // Preserve clips when the failure happened at/after cut for inspection.
        if (phase !== 'cut' && phase !== 'finalize') await safeRemove(dir);
        logger.error('job failed', e, { jobId: job.jobId, phase });
        jobLog(job.jobId, `Failed in ${phase}: ${jobError.message}`);
        emitEvent(EVENTS_PORT_EVENT.jobError, jobError);
      }
    }
  },

  /**
   * Cancel the active job. Aborts the pipeline signal; the pipeline cleans up.
   *
   * @param jobId Job id to cancel (mismatch ignored).
   */
  async cancelJob(jobId: string): Promise<void> {
    const job = g.__cuttikoJob;
    if (!job || job.jobId !== jobId) return;
    job.cancelled = true;
    job.abort.abort(new CuttikoError('E_CANCELLED'));
  },

  /**
   * Abort everything (process shutdown hook).
   */
  async killAll(): Promise<void> {
    const job = g.__cuttikoJob;
    if (!job) return;
    job.cancelled = true;
    job.abort.abort(new CuttikoError('E_CANCELLED'));
    await safeRemove(jobDir(job.jobId));
    await db.job.update({
      where: { id: job.jobId },
      data: { status: 'cancelled', updatedAt: new Date() },
    }).catch(() => undefined);
    g.__cuttikoJob = null;
  },

  /**
   * Dismiss a finished job: remove temp dir, uploaded file and allowlist
   * entries. Called by "New clip" on the Results screen.
   *
   * @param jobId Job id.
   */
  async dismissJob(jobId: string): Promise<void> {
    await safeRemove(jobDir(jobId));
    await db.job.delete({ where: { id: jobId } }).catch(() => undefined);
    clearJobMedia(jobId);
    if (g.__cuttikoJob?.jobId === jobId) g.__cuttikoJob = null;
    logger.info('job dismissed', { jobId });
  },

  /**
   * Build a snapshot for a job (active or historical from DB).
   *
   * @param jobId Job id.
   * @returns Snapshot or null when unknown.
   */
  async snapshot(jobId: string): Promise<JobSnapshot | null> {
    const row = await db.job.findUnique({ where: { id: jobId }, include: { clips: true } });
    if (!row) return null;
    const job = g.__cuttikoJob;
    const meta = row.metaJson ? (JSON.parse(row.metaJson) as VideoMeta) : null;
    const transcript = row.transcriptJson ? (JSON.parse(row.transcriptJson) as Transcript) : null;
    const error = row.errorJson ? (JSON.parse(row.errorJson) as JobError) : null;
    const clips: Clip[] = row.clips
      .slice()
      .sort((a, b) => a.idx - b.idx)
      .map((c) => ({
        id: c.id,
        filePath: c.filePath,
        previewUrl: `/api/media/${c.id}`,
        title: c.title,
        reason: c.reason,
        start: c.start,
        end: c.end,
        duration: c.duration,
        score: c.score,
        srtPath: c.srtPath,
        srtId: `s_${c.id}`,
        thumbId: c.thumbPath ? `t_${c.id}` : '',
      }));
    const ended = job?.endedAt ?? row.updatedAt.getTime();
    return {
      jobId: row.id,
      status: row.status as JobSnapshot['status'],
      phase: row.phase as Phase,
      percent: row.percent,
      phasePercent: null,
      detail: row.detail,
      runtimeLabel: row.runtimeLabel,
      elapsedMs: Math.max(0, ended - row.startedAt.getTime()),
      sourceType: row.sourceType as 'youtube' | 'local',
      title: row.title,
      meta,
      clips,
      transcript,
      error,
      logs: jobLogStore(jobId).slice(-500),
    };
  },

  /**
   * Snapshot for the most recent job overall.
   *
   * @returns Snapshot or null when no jobs exist.
   */
  async latestSnapshot(): Promise<JobSnapshot | null> {
    const row = await db.job.findFirst({ orderBy: { startedAt: 'desc' } });
    if (!row) return null;
    return jobManager.snapshot(row.id);
  },

  /**
   * Re-cut an existing clip to a new start/end (clip:retrim).
   *
   * @param clipId Clip id.
   * @param start New start (s, source-absolute).
   * @param end New end (s, source-absolute).
   * @returns The updated Clip.
   * @throws CuttikoError (E_INVALID_PAYLOAD / E_FFMPEG_FAILED).
   */
  async retrimClip(clipId: string, start: number, end: number): Promise<Clip> {
    const clipRow = await db.clip.findUnique({ where: { id: clipId }, include: { job: true } });
    if (!clipRow) throw new CuttikoError('E_INVALID_PAYLOAD', `unknown clip ${clipId}`);
    if (!(end > start)) throw new CuttikoError('E_INVALID_SETTINGS', `retrim start>=end (${start} >= ${end})`);

    // Source video path: local uploads keep their path derivable from sourceRef.
    const jobRow = clipRow.job;
    if (jobRow.sourceType !== 'local') {
      throw new CuttikoError('E_INVALID_PAYLOAD', 'retrim is only available for local uploads in this build');
    }
    const uploads = fs.existsSync(UPLOADS_HELPER()) ? UPLOADS_HELPER() : '';
    const candidates = fs.readdirSync(uploads).filter((f) => f.startsWith(`${jobRow.sourceRef}.`));
    if (candidates.length === 0) throw new CuttikoError('E_FILE_NOT_FOUND', 'uploaded source file is gone');
    const videoPath = path.join(uploads, candidates[0]);

    await ffmpegService.cutClip(videoPath, clipRow.filePath, start, end);
    const duration = Math.round((end - start) * 10) / 10;
    await db.clip.update({
      where: { id: clipId },
      data: { start: Math.round(start * 10) / 10, end: Math.round(end * 10) / 10, duration },
    });

    logger.info('clip retrimmed', { clipId, start, end });
    return {
      id: clipRow.id,
      filePath: clipRow.filePath,
      previewUrl: `/api/media/${clipRow.id}`,
      title: clipRow.title,
      reason: clipRow.reason,
      start: Math.round(start * 10) / 10,
      end: Math.round(end * 10) / 10,
      duration,
      score: clipRow.score,
      srtPath: clipRow.srtPath,
      srtId: `s_${clipRow.id}`,
      thumbId: clipRow.thumbPath ? `t_${clipRow.id}` : '',
    };
  },
};

/**
 * Uploads dir path accessor (kept as a function to avoid import cycles).
 *
 * @returns Absolute uploads dir path.
 */
function UPLOADS_HELPER(): string {
  return path.join(process.cwd(), '.cuttiko', 'uploads');
}

/** Event-name constants re-exported for this module's readability. */
const EVENTS_PORT_EVENT = {
  jobProgress: 'clip:progress',
  jobComplete: 'clip:complete',
  jobError: 'clip:error',
};

/** Singleton accessor honoring HMR-safe global storage. */
export function getJobManager(): typeof jobManager {
  return jobManager;
}
