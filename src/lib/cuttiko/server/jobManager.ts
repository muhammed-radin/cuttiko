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
import { PHASE_WEIGHTS, UPLOADS_DIR, ALLOWED_VIDEO_EXTENSIONS } from '../shared/constants';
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
  RawClipSegment,
  Source,
  Transcript,
  VideoMeta,
} from '../shared/types';

/**
 * Restored artifacts for a resumed job. Every field that is present lets the
 * pipeline skip the corresponding phase safely (checkpoint semantics); absent
 * fields re-run that phase.
 */
interface ResumeContext {
  meta: VideoMeta;
  /** Video file still available on disk (job dir for YT, uploads for local). */
  videoPath: string;
  /** Extracted audio.wav when it survived the interruption. */
  audioPath: string | null;
  transcript: Transcript | null;
  /** Highlight candidates persisted before/at the cut phase. */
  candidates: RawClipSegment[] | null;
  /** Clip indexes whose MP4 already exists on disk. */
  completedIdx: Set<number>;
  /** Existing Clip DB rows keyed by idx (restore-without-recut source). */
  rows: Map<
    number,
    {
      id: string;
      srtPath: string;
      srtContent: string;
      thumbPath: string | null;
      title: string;
      reason: string;
      score: number;
      start: number;
      end: number;
    }
  >;
}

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
  /** Checkpoint data when this run continues an interrupted job. */
  resume?: ResumeContext | null;
}

const g = globalThis as unknown as { __cuttikoJob?: ActiveJob | null };
if (g.__cuttikoJob === undefined) g.__cuttikoJob = null;

/**
 * Mark jobs left `running` by a dead process as `interrupted`. A crash,
 * power loss or server kill leaves the DB row running forever; snapshot /
 * start / resume calls reconcile it so the UI can offer a safe resume.
 *
 * Runs on every call — it only touches rows whose status is 'running' and
 * that are not the current in-memory active job, which by definition are
 * orphans of a dead process. Cheap: one indexed query, no writes normally.
 */
async function sweepInterrupted(): Promise<void> {
  try {
    const stale = await db.job.findMany({ where: { status: 'running' } });
    for (const row of stale) {
      if (g.__cuttikoJob?.jobId === row.id) continue;
      const interrupted: JobError = {
        jobId: row.id,
        phase: row.phase as Phase,
        code: 'E_JOB_INTERRUPTED',
        message: 'The app or computer was stopped before this run finished.',
      };
      await db.job
        .update({
          where: { id: row.id },
          data: {
            status: 'interrupted',
            detail: 'Interrupted — ready to resume',
            errorJson: JSON.stringify(interrupted),
            updatedAt: new Date(),
          },
        })
        .catch(() => undefined);
      logger.warn('job marked interrupted after restart', { jobId: row.id });
    }
  } catch {
    // DB may not be ready during early boot; the next call retries.
  }
}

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
    await sweepInterrupted();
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
  async runPipeline(job: ActiveJob, resume?: ResumeContext | null): Promise<void> {
    const signal = job.abort.signal;
    const dir = jobDir(job.jobId);
    let resolved: ResolvedSource | null = null;
    let phase: Phase = 'validate';
    const runtimeLabel = job.engine.demoMode
      ? 'demo mode · all local'
      : 'ffmpeg · whisper.cpp · Ollama (all local)';

    try {
      // ── validate
      const isLocal = job.source.type === 'local';
      await jobManager.emitProgress(
        job,
        'validate',
        0,
        resume ? 'Resuming — validating saved state' : 'Validating request',
        runtimeLabel,
      );
      if (!signal.aborted) {
        phase = 'metadata';
        if (resume) {
          resolved = {
            videoPath: resume.videoPath,
            meta: resume.meta,
            cleanup: async () => undefined,
          };
          jobLog(job.jobId, 'Resume: source video already on disk — download skipped');
        } else {
          if (isLocal) {
            // Disk video: already uploaded + inspected — validate/metadata/
            // download are display-skipped in the stepper and cost nothing.
            jobLog(job.jobId, 'Disk video: validation, metadata and download steps are skipped — the file is already on this machine');
            await jobManager.emitProgress(job, 'metadata', 10, 'Reading saved metadata', runtimeLabel);
          } else {
            await jobManager.emitProgress(job, 'metadata', 10, 'Resolving source', runtimeLabel);
          }
          resolved = await sourceService.resolve(job.source, job.jobId, signal, (p) => {
            void jobManager.emitProgress(job, 'download', p, `Fetching video ${Math.round(p)}%`);
          });
          jobLog(job.jobId, `Source resolved: ${resolved.meta.title} (${resolved.meta.durationLabel})`);
        }
      }

      // ── download progress is emitted via resolve callback; metadata complete
      await jobManager.emitProgress(job, 'metadata', 100, resolved!.meta.title, runtimeLabel);
      await db.job.update({
        where: { id: job.jobId },
        data: { title: resolved!.meta.title, metaJson: JSON.stringify(resolved!.meta), updatedAt: new Date() },
      }).catch(() => undefined);

      // ── extract audio (restored from the checkpoint when it survived)
      phase = 'extract';
      const wavPath = path.join(dir, 'audio.wav');
      const wavReady = Boolean(resume?.audioPath && fs.existsSync(resume.audioPath));
      if (wavReady) {
        jobLog(job.jobId, 'Resume: audio track restored from checkpoint');
        await jobManager.emitProgress(job, 'extract', 100, 'Audio track restored');
      } else {
        await jobManager.emitProgress(job, 'extract', 0, 'Extracting audio track');
        await ffmpegService.extractAudio(resolved!.videoPath, wavPath, resolved!.meta.duration, (p) => {
          void jobManager.emitProgress(job, 'extract', p, `Extracting audio ${Math.round(p)}%`);
        }, signal);
        jobLog(job.jobId, 'Audio extracted (16 kHz mono WAV)');
      }

      // ── transcribe (skipped when the transcript survived the interruption)
      phase = 'transcribe';
      const transcript: Transcript = resume?.transcript
        ? resume.transcript
        : await (async () => {
            await jobManager.emitProgress(job, 'transcribe', 0, 'Transcribing speech');
            const t = await transcribeService.transcribe({
              wavPath,
              workDir: dir,
              durationSec: resolved!.meta.duration,
              engine: job.engine,
              signal,
              onProgress: (p, detail) => {
                void jobManager.emitProgress(job, 'transcribe', p, detail);
              },
            });
            await fs.promises.writeFile(path.join(dir, 'transcript.json'), JSON.stringify(t), 'utf8');
            jobLog(job.jobId, `Transcript ready: ${t.segments.length} segments in ${Math.round(t.elapsedMs / 1000)}s`);
            await db.job.update({
              where: { id: job.jobId },
              data: { transcriptJson: JSON.stringify(t), updatedAt: new Date() },
            }).catch(() => undefined);
            return t;
          })();
      if (resume?.transcript) jobLog(job.jobId, 'Resume: transcript restored from checkpoint');

      // ── analyze (skipped when the highlight candidates were already saved)
      phase = 'analyze';
      const candidates: RawClipSegment[] = resume?.candidates
        ? resume.candidates
        : await (async () => {
            await jobManager.emitProgress(job, 'analyze', 5, 'AI is selecting highlights');
            const picked = await analyzeTranscript({
              transcript,
              settings: job.settings,
              videoDuration: resolved!.meta.duration,
              engine: job.engine,
              signal,
              onProgress: (p, detail) => {
                void jobManager.emitProgress(job, 'analyze', p, detail);
              },
            });
            await db.job.update({
              where: { id: job.jobId },
              data: { candidatesJson: JSON.stringify(picked), updatedAt: new Date() },
            }).catch(() => undefined);
            return picked;
          })();
      if (resume?.candidates) {
        jobLog(job.jobId, `Resume: ${candidates.length} saved highlight(s) restored — no re-analysis needed`);
      } else {
        jobLog(job.jobId, `AI selected ${candidates.length} highlight${candidates.length === 1 ? '' : 's'}`);
      }

      // ── cut (finished clips are restored, not re-cut)
      phase = 'cut';
      const clipsDir = path.join(dir, 'clips');
      await fs.promises.mkdir(clipsDir, { recursive: true });
      const clips: Clip[] = [];
      for (let i = 0; i < candidates.length; i += 1) {
        if (signal.aborted) throw new CuttikoError('E_CANCELLED');
        const cand = candidates[i];
        const pct = (i / candidates.length) * 100;
        const clipId = `c_${job.jobId}_${i}`;
        const clipPath = path.join(clipsDir, `clip_${i}.mp4`);
        const srtPath = path.join(clipsDir, `clip_${i}.srt`);
        const thumbPath = path.join(clipsDir, `clip_${i}.jpg`);
        const saved = resume?.rows.get(i) ?? null;
        const alreadyCut = Boolean(resume && saved && resume.completedIdx.has(i));

        let clip: Clip;
        if (alreadyCut && saved) {
          await jobManager.emitProgress(job, 'cut', pct, `Restored clip ${i + 1}/${candidates.length}`);
          // Repair missing sidecars and re-register media (allowlist is in-memory).
          registerMedia(clipPath, clipId);
          if (saved.srtContent && !fs.existsSync(srtPath)) {
            await fs.promises.writeFile(srtPath, saved.srtContent, 'utf8').catch(() => undefined);
          }
          let thumbId = '';
          if (saved.thumbPath && fs.existsSync(saved.thumbPath)) {
            thumbId = registerMedia(saved.thumbPath, `t_${clipId}`);
          } else {
            try {
              await ffmpegService.extractThumbnail(resolved!.videoPath, cand.start + 1, thumbPath);
              thumbId = registerMedia(thumbPath, `t_${clipId}`);
            } catch {
              thumbId = '';
            }
          }
          clip = {
            id: saved.id,
            filePath: clipPath,
            previewUrl: `/api/media/${saved.id}`,
            title: saved.title,
            reason: saved.reason,
            start: saved.start,
            end: saved.end,
            duration: Math.round((saved.end - saved.start) * 10) / 10,
            score: saved.score,
            srtPath,
            srtId: registerMedia(srtPath, `s_${clipId}`),
            thumbId,
          };
          jobLog(job.jobId, `Clip ${i + 1} restored from checkpoint: "${clip.title}"`);
        } else {
          await jobManager.emitProgress(job, 'cut', pct, `Cutting clip ${i + 1}/${candidates.length}`);

          await ffmpegService.cutClip(resolved!.videoPath, clipPath, cand.start, cand.end, signal);
          const srtContent = await writeSrtForClip(transcript.segments, cand.start, cand.end, srtPath);
          let thumbId = '';
          try {
            await ffmpegService.extractThumbnail(resolved!.videoPath, cand.start + 1, thumbPath);
            thumbId = registerMedia(thumbPath, `t_${clipId}`);
          } catch {
            thumbId = '';
          }

          clip = {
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

          await db.clip.upsert({
            where: { id: clip.id },
            update: {
              idx: i,
              start: clip.start,
              end: clip.end,
              duration: clip.duration,
              title: clip.title,
              reason: clip.reason,
              score: clip.score,
              filePath: clip.filePath,
              srtPath,
              thumbPath,
              srtContent,
            },
            create: {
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
              thumbPath,
              srtContent,
            },
          }).catch(() => undefined);
          jobLog(job.jobId, `Clip ${i + 1} cut: "${clip.title}" (${clip.duration}s)`);
        }
        clips.push(clip);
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
   * Safely resume an interrupted (or failed) job from its last checkpoint.
   *
   * Rebuilds a resume context from the database + disk: metadata, source video
   * (job dir for YouTube, uploads dir for local), audio.wav, transcript,
   * persisted highlight candidates and already-cut clip files. Completed work
   * is kept; only the missing tail of the pipeline re-runs.
   *
   * @param jobId Job id to resume.
   * @returns The resumed jobId.
   * @throws CuttikoError E_JOB_IN_PROGRESS / E_JOB_NOT_RESUMABLE / E_INVALID_SETTINGS.
   */
  async resumeJob(jobId: string): Promise<{ jobId: string }> {
    await sweepInterrupted();
    if (jobManager.isRunning()) throw new CuttikoError('E_JOB_IN_PROGRESS');
    const row = await db.job.findUnique({ where: { id: jobId }, include: { clips: true } });
    if (!row) throw new CuttikoError('E_INVALID_PAYLOAD', `unknown job ${jobId}`);
    if (row.status !== 'interrupted' && row.status !== 'error') {
      throw new CuttikoError('E_JOB_NOT_RESUMABLE', `status=${row.status}`);
    }

    const persisted = await settingsService.all();
    const settings: ClipSettings = row.settingsJson
      ? (JSON.parse(row.settingsJson) as ClipSettings)
      : persisted.clipSettings;
    validateSettings(settings);

    // ── rebuild artifacts from DB + disk
    const dir = jobDir(jobId);
    const meta = row.metaJson ? (JSON.parse(row.metaJson) as VideoMeta) : null;

    // Source video: YouTube keeps it in the job dir, local in the uploads dir.
    let videoPath: string | null = null;
    if (row.sourceType === 'youtube') {
      if (fs.existsSync(dir)) {
        let best: { file: string; size: number } | null = null;
        for (const file of fs.readdirSync(dir)) {
          const ext = path.extname(file).toLowerCase();
          if (!ALLOWED_VIDEO_EXTENSIONS.includes(ext as (typeof ALLOWED_VIDEO_EXTENSIONS)[number])) continue;
          const size = fs.statSync(path.join(dir, file)).size;
          if (!best || size > best.size) best = { file: path.join(dir, file), size };
        }
        if (best && best.size > 0) videoPath = best.file;
      }
    } else {
      videoPath =
        ALLOWED_VIDEO_EXTENSIONS.map((ext) => path.join(UPLOADS_DIR, `${row.sourceRef}${ext}`)).find((p) =>
          fs.existsSync(p),
        ) ?? null;
    }

    const transcript = row.transcriptJson ? (JSON.parse(row.transcriptJson) as Transcript) : null;
    const candidates: RawClipSegment[] | null = row.candidatesJson
      ? (JSON.parse(row.candidatesJson) as RawClipSegment[])
      : null;

    if (!meta || !videoPath || (candidates && !transcript)) {
      const why = !meta ? 'metadata missing' : !videoPath ? 'source video is gone' : 'transcript missing';
      throw new CuttikoError('E_JOB_NOT_RESUMABLE', why);
    }

    // Clip rows: existing files are checkpoints, missing ones re-cut.
    const rows = new Map<
      number,
      {
        id: string;
        srtPath: string;
        srtContent: string;
        thumbPath: string | null;
        title: string;
        reason: string;
        score: number;
        start: number;
        end: number;
      }
    >();
    const completedIdx = new Set<number>();
    for (const c of row.clips.slice().sort((a, b) => a.idx - b.idx)) {
      let done = false;
      try {
        done = fs.existsSync(c.filePath) && fs.statSync(c.filePath).size > 0;
      } catch {
        done = false;
      }
      rows.set(c.idx, {
        id: c.id,
        srtPath: c.srtPath,
        srtContent: c.srtContent,
        thumbPath: c.thumbPath,
        title: c.title,
        reason: c.reason,
        score: c.score,
        start: c.start,
        end: c.end,
      });
      if (done) completedIdx.add(c.idx);
    }

    const audioPath = path.join(dir, 'audio.wav');
    const resumeCtx: ResumeContext = {
      meta,
      videoPath,
      audioPath: fs.existsSync(audioPath) ? audioPath : null,
      transcript,
      candidates,
      completedIdx,
      rows,
    };

    const source: Source =
      row.sourceType === 'youtube'
        ? { type: 'youtube', url: row.sourceRef }
        : { type: 'local', uploadId: row.sourceRef, fileName: row.title };

    const job: ActiveJob = {
      jobId,
      settings,
      engine: persisted.engines,
      phase: 'validate',
      startedAt: Date.now(),
      endedAt: null,
      cancelled: false,
      abort: new AbortController(),
      throttle: new ProgressThrottle(10),
      logs: [],
      source,
      resume: resumeCtx,
    };
    g.__cuttikoJob = job;

    await db.job
      .update({
        where: { id: jobId },
        data: { status: 'running', detail: 'Resuming…', errorJson: null, updatedAt: new Date() },
      })
      .catch(() => undefined);
    jobLog(jobId, 'Resume started — completed steps are kept');
    logger.info('job resume started', {
      jobId,
      completedClips: completedIdx.size,
      hasTranscript: Boolean(transcript),
      hasCandidates: Boolean(candidates),
    });
    void jobManager.runPipeline(job, resumeCtx).catch(() => undefined);
    return { jobId };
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
   * Abort everything (process shutdown hook). Keeps artifacts and marks the
   * job interrupted so it can be resumed safely after a restart.
   */
  async killAll(): Promise<void> {
    const job = g.__cuttikoJob;
    if (!job) return;
    job.cancelled = true;
    job.abort.abort(new CuttikoError('E_CANCELLED'));
    const interrupted: JobError = {
      jobId: job.jobId,
      phase: job.phase,
      code: 'E_JOB_INTERRUPTED',
      message: 'Cuttiko was closed while this run was in progress.',
    };
    await db.job
      .update({
        where: { id: job.jobId },
        data: {
          status: 'interrupted',
          detail: 'Interrupted — ready to resume',
          errorJson: JSON.stringify(interrupted),
          updatedAt: new Date(),
        },
      })
      .catch(() => undefined);
    jobLog(job.jobId, 'Interrupted by shutdown — artifacts kept for resume');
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
    await sweepInterrupted();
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
    await sweepInterrupted();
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

    // Source video path: local uploads live in the uploads dir, YouTube
    // downloads in the per-job dir (available until the job is dismissed).
    const jobRow = clipRow.job;
    let videoPath: string | null = null;
    if (jobRow.sourceType === 'local') {
      const candidates = fs.existsSync(UPLOADS_DIR)
        ? fs.readdirSync(UPLOADS_DIR).filter((f) => f.startsWith(`${jobRow.sourceRef}.`))
        : [];
      if (candidates.length > 0) videoPath = path.join(UPLOADS_DIR, candidates[0]);
    } else {
      const dir = jobDir(jobRow.id);
      if (fs.existsSync(dir)) {
        let best: { file: string; size: number } | null = null;
        for (const file of fs.readdirSync(dir)) {
          if (!/\.(mp4|mkv|webm|mov|m4v|avi)$/i.test(file)) continue;
          const size = fs.statSync(path.join(dir, file)).size;
          if (size > 0 && (!best || size > best.size)) best = { file: path.join(dir, file), size };
        }
        if (best) videoPath = best.file;
      }
    }
    if (!videoPath) throw new CuttikoError('E_FILE_NOT_FOUND', 'source video is gone — the clip cannot be re-trimmed');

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
