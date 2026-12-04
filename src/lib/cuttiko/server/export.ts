/**
 * Export service (PROMPT §7 export:* channels). Re-cuts a clip from the
 * original source with optional vertical reformat and burned-in captions,
 * writes sidecar SRTs, registers outputs in the media allowlist and returns
 * browser download URLs.
 *
 * Exports: exportService.
 */

import fs from 'fs';
import path from 'path';
import { db } from '@/lib/db';
import { CuttikoError } from '../shared/errors';
import { EXPORTS_DIR, EVENT_NAMES, JOBS_DIR, UPLOADS_DIR } from '../shared/constants';
import { ffmpegService } from './ffmpeg';
import { registerMedia } from './allowlist';
import { ensureWorkspace } from './paths';
import { emitEvent } from './emitter';
import type { Clip, ExportOptions, ExportResult } from '../shared/types';

/**
 * Sanitize a string into a safe file basename (keep word chars, dash, space).
 *
 * @param raw Raw title.
 * @returns Safe basename fragment.
 */
function safeName(raw: string): string {
  return raw
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 60) || 'clip';
}

/**
 * Resolve the original source video path for a job row.
 *
 * @param jobRow Job DB row (sourceType + sourceRef).
 * @returns Absolute path to the source video.
 * @throws CuttikoError E_FILE_NOT_FOUND when the file is gone.
 */
async function resolveSourcePath(jobRow: { sourceType: string; sourceRef: string; id: string }): Promise<string> {
  if (jobRow.sourceType === 'youtube') {
    // YouTube sources keep their download in the per-job dir. Honor the
    // workspace root (CUTTIKO_DATA_DIR in the packaged desktop shell).
    const jobDir = path.join(JOBS_DIR, jobRow.id);
    let best: { file: string; size: number } | null = null;
    if (fs.existsSync(jobDir)) {
      for (const file of fs.readdirSync(jobDir)) {
        if (!/\.(mp4|mkv|webm|mov|m4v|avi)$/i.test(file)) continue;
        const size = fs.statSync(path.join(jobDir, file)).size;
        if (size > 0 && (!best || size > best.size)) best = { file: path.join(jobDir, file), size };
      }
    }
    if (!best) throw new CuttikoError('E_FILE_REMOVED_MIDJOB', `source download missing in ${jobDir}`);
    return best.file;
  }
  const candidates = fs.existsSync(UPLOADS_DIR)
    ? fs.readdirSync(UPLOADS_DIR).filter((f) => f.startsWith(`${jobRow.sourceRef}.`))
    : [];
  if (candidates.length === 0) throw new CuttikoError('E_FILE_REMOVED_MIDJOB', `upload ${jobRow.sourceRef} is gone`);
  return path.join(UPLOADS_DIR, candidates[0]);
}

/** Export facade. */
export const exportService = {
  /**
   * Export one clip with the given options.
   *
   * @param clipId Clip id.
   * @param options Export options.
   * @returns ExportResult with browser download URLs.
   * @throws CuttikoError.
   */
  async exportOne(clipId: string, options: ExportOptions): Promise<ExportResult> {
    ensureWorkspace();
    const clipRow = await db.clip.findUnique({ where: { id: clipId }, include: { job: true } });
    if (!clipRow) throw new CuttikoError('E_INVALID_PAYLOAD', `unknown clip ${clipId}`);

    const sourcePath = await resolveSourcePath(clipRow.job);
    const needsReencode = options.aspect === 'vertical' || options.captions === 'burned' || options.captions === 'both';

    const base = safeName(`${clipRow.job.title}__${clipRow.title}`);
    const outPath = path.join(EXPORTS_DIR, `${clipRow.id}_${base}.mp4`);

    if (needsReencode) {
      const burnSrt = options.captions === 'burned' || options.captions === 'both' ? clipRow.srtPath : undefined;
      await ffmpegService.cutClipReencode(
        sourcePath,
        outPath,
        clipRow.start,
        clipRow.end,
        { aspect: options.aspect, maxHeight: options.maxHeight, ...(burnSrt ? { srtPath: burnSrt } : {}) },
        (p) => {
          void emitEvent(EVENT_NAMES.exportProgress, { clipId, percent: Math.round(p) });
        },
      );
    } else {
      // Stream copy from the already-cut clip file (fast, no quality loss).
      // If the clip file vanished (cleaned temp dir), fall back to re-cutting
      // from the original source so exports never dead-end.
      if (fs.existsSync(clipRow.filePath)) {
        await fs.promises.copyFile(clipRow.filePath, outPath);
      } else {
        await ffmpegService.cutClip(sourcePath, outPath, clipRow.start, clipRow.end);
      }
    }

    const videoId = registerMedia(outPath, `x_${clipRow.id}_v`);

    let srtId: string | undefined;
    if (options.captions === 'srt' || options.captions === 'both') {
      if (fs.existsSync(clipRow.srtPath)) {
        const srtOut = path.join(EXPORTS_DIR, `${clipRow.id}_${base}.srt`);
        await fs.promises.copyFile(clipRow.srtPath, srtOut);
        srtId = registerMedia(srtOut, `x_${clipRow.id}_s`);
      }
    }

    return {
      clipId: clipRow.id,
      videoId,
      ...(srtId ? { srtId } : {}),
      downloadUrl: `/api/media/${videoId}`,
      fileName: path.basename(outPath),
    };
  },

  /**
   * Export every clip of a job sequentially, emitting per-clip progress.
   *
   * @param jobId Job id.
   * @param options Export options.
   * @returns ExportResults in clip order.
   * @throws CuttikoError.
   */
  async exportAll(jobId: string, options: ExportOptions): Promise<ExportResult[]> {
    const job = await db.job.findUnique({ where: { id: jobId }, include: { clips: true } });
    if (!job) throw new CuttikoError('E_INVALID_PAYLOAD', `unknown job ${jobId}`);
    const ordered = job.clips.slice().sort((a, b) => a.idx - b.idx);
    const results: ExportResult[] = [];
    for (let i = 0; i < ordered.length; i += 1) {
      void emitEvent(EVENT_NAMES.exportProgress, { clipId: ordered[i].id, percent: 0, index: i, total: ordered.length });
      results.push(await exportService.exportOne(ordered[i].id, options));
      void emitEvent(EVENT_NAMES.exportProgress, { clipId: ordered[i].id, percent: 100, index: i, total: ordered.length });
    }
    return results;
  },
};
