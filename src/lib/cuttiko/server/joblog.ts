/**
 * Job-scoped logging: per-job ring buffers (LiveLog source of truth) +
 * real-time broadcast over the event bridge.
 *
 * Exports: jobLog, jobLogStore.
 */

import { emitEvent } from './emitter';
import { logger } from './logger';
import { EVENT_NAMES } from '../shared/constants';

/** Per-job log ring buffers (globalThis-backed: survives dev route-bundle splits). */
const g = globalThis as unknown as { __cuttikoJobLogs?: Map<string, string[]> };
const jobBuffers = g.__cuttikoJobLogs ?? (g.__cuttikoJobLogs = new Map<string, string[]>());
const MAX_JOB_LINES = 500;

/**
 * Emit a job-scoped log line: recorded in the per-job buffer + global logger
 * AND broadcast to renderers so the LiveLog updates in real time.
 *
 * @param jobId Owning job id.
 * @param line Human-readable progress line.
 */
export function jobLog(jobId: string, line: string): void {
  logger.info(`job ${jobId}: ${line}`);
  const buf = jobBuffers.get(jobId) ?? [];
  buf.push(line);
  if (buf.length > MAX_JOB_LINES) buf.splice(0, buf.length - MAX_JOB_LINES);
  jobBuffers.set(jobId, buf);
  emitEvent(EVENT_NAMES.jobLog, { jobId, line });
}

/**
 * Access the log buffer for a job (empty array when unknown).
 *
 * @param jobId Job id.
 * @returns The job's buffered lines (oldest first).
 */
export function jobLogStore(jobId: string): string[] {
  return jobBuffers.get(jobId) ?? [];
}
