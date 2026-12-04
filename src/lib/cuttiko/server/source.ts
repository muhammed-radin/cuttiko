/**
 * Source service (PROMPT §6.6): resolves a `Source` into a pipeline-ready
 * video path + metadata, and performs cheap validation for the Home screen.
 *
 * Exports: sourceService.
 */

import fs from 'fs';
import path from 'path';
import { CuttikoError } from '../shared/errors';
import { UPLOADS_DIR, ALLOWED_VIDEO_EXTENSIONS } from '../shared/constants';
import { ffmpegService } from './ffmpeg';
import { ytdlpService } from './ytdlp';
import { jobDir } from './paths';
import type { Source, VideoMeta } from '../shared/types';

/** Resolved source ready for the pipeline. */
export interface ResolvedSource {
  videoPath: string;
  meta: VideoMeta;
  /** Deletes temp files for YT; no-op for local uploads (kept until dismissal). */
  cleanup(): Promise<void>;
}

/**
 * Sanitize an upload id: strict `[A-Za-z0-9_-]` so it cannot traverse paths.
 *
 * @param id Raw id from the client.
 * @returns Sanitized id.
 * @throws CuttikoError E_INVALID_PAYLOAD on malformed ids.
 */
function sanitizeUploadId(id: string): string {
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) {
    throw new CuttikoError('E_INVALID_PAYLOAD', `bad uploadId: ${id.slice(0, 40)}`);
  }
  return id;
}

/** Source facade. */
export const sourceService = {
  /**
   * Validate an uploaded file without downloading anything.
   *
   * @param uploadId Upload id returned by PUT /api/source/upload.
   * @param fileName Original file name (for extension sniffing).
   * @returns Inspect result with meta on success.
   */
  async inspect(uploadId: string, fileName: string): Promise<import('../shared/types').SourceInspectResult> {
    try {
      const safeId = sanitizeUploadId(uploadId);
      const ext = path.extname(fileName).toLowerCase();
      if (!ALLOWED_VIDEO_EXTENSIONS.includes(ext as (typeof ALLOWED_VIDEO_EXTENSIONS)[number])) {
        return { valid: false, code: 'E_UNSUPPORTED_FORMAT', message: `.${ext || '?'} files are not supported. Use mp4, mkv, webm, mov, m4v or avi.` };
      }
      const candidates = [uploadsCandidate(safeId, ext), ...ALLOWED_VIDEO_EXTENSIONS.map((e) => uploadsCandidate(safeId, e))];
      const filePath = candidates.find((c) => fs.existsSync(c));
      if (!filePath) {
        return { valid: false, code: 'E_FILE_NOT_FOUND', message: 'Upload not found — please upload the file again.' };
      }
      const meta = await ffmpegService.probe(filePath, { withThumbnail: true, titleOverride: path.basename(fileName, path.extname(fileName)) });
      return { valid: true, meta, uploadId: safeId };
    } catch (e) {
      const err = e instanceof CuttikoError ? e : new CuttikoError('E_UNKNOWN', String(e));
      return { valid: false, code: err.code, message: err.message };
    }
  },

  /**
   * Validate a YouTube URL cheaply (metadata only, no download).
   *
   * @param url Watch URL.
   * @param signal Abort signal.
   * @returns Inspect result with meta on success.
   */
  async inspectYoutube(url: string, signal?: AbortSignal): Promise<import('../shared/types').YoutubeInspectResult> {
    try {
      if (!isYoutubeUrl(url)) {
        return { valid: false, code: 'E_INVALID_PAYLOAD', message: 'That does not look like a YouTube URL.' };
      }
      const meta = await ytdlpService.dumpJson(url, signal);
      return { valid: true, meta, url };
    } catch (e) {
      const err = e instanceof CuttikoError ? e : new CuttikoError('E_YT_UNAVAILABLE', String(e));
      return { valid: false, code: err.code, message: err.message, ...(err.debug ? { debug: err.debug } : {}) };
    }
  },

  /**
   * Fully resolve a source into a local video path + metadata (downloads for
   * YouTube). Called inside the job pipeline.
   *
   * @param source Source descriptor.
   * @param jobId Owning job id.
   * @param signal Abort signal.
   * @param onDownloadProgress Download percent callback (YT only).
   * @returns ResolvedSource with videoPath, meta, cleanup.
   * @throws CuttikoError.
   */
  async resolve(
    source: Source,
    jobId: string,
    signal?: AbortSignal,
    onDownloadProgress?: (percent: number) => void,
  ): Promise<ResolvedSource> {
    if (source.type === 'youtube') {
      const dir = jobDir(jobId);
      const meta = await ytdlpService.dumpJson(source.url, signal);
      const videoPath = await ytdlpService.download(source.url, dir, signal, onDownloadProgress, {
        heightCap: source.quality && source.quality !== 'best' ? Number(source.quality) : undefined,
        audioExt: source.audio ?? 'best',
      });
      const probed = await ffmpegService.probe(videoPath, { withThumbnail: true });
      return {
        videoPath,
        meta: { ...probed, title: meta.title, channel: meta.channel },
        cleanup: async () => {
          await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
        },
      };
    }

    // Local upload: metadata was already probed during inspect and is passed
    // through in the source descriptor — no re-validation, no re-probe.
    const safeId = sanitizeUploadId(source.uploadId);
    const ext = path.extname(source.fileName).toLowerCase();
    const candidates = [uploadsCandidate(safeId, ext), ...ALLOWED_VIDEO_EXTENSIONS.map((e) => uploadsCandidate(safeId, e))];
    const videoPath = candidates.find((c) => fs.existsSync(c));
    if (!videoPath) throw new CuttikoError('E_FILE_NOT_FOUND', `upload ${safeId} vanished before job start`);
    let meta = source.meta;
    if (!meta) {
      // Defensive fallback (resume paths / older clients): probe once.
      meta = await ffmpegService.probe(videoPath, {
        withThumbnail: true,
        titleOverride: path.basename(source.fileName, path.extname(source.fileName)),
      });
    }
    if (!meta.hasAudio) {
      throw new CuttikoError('E_NO_AUDIO_STREAM', `${videoPath} has no audio stream`);
    }
    return {
      videoPath,
      meta,
      cleanup: async () => {
        // Uploaded sources live in the uploads dir and are removed on job dismissal.
      },
    };
  },
};

/**
 * Build the uploads path for an id + extension pair.
 *
 * @param safeId Sanitized upload id.
 * @param ext Extension including the dot.
 * @returns Absolute path.
 */
function uploadsCandidate(safeId: string, ext: string): string {
  return path.join(UPLOADS_DIR, `${safeId}${ext}`);
}

/**
 * Check whether a URL points at YouTube.
 *
 * @param url Candidate URL.
 * @returns True when the host is youtube.com / youtu.be / music.youtube.com.
 */
export function isYoutubeUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    return host === 'youtube.com' || host === 'youtu.be' || host === 'm.youtube.com' || host === 'music.youtube.com';
  } catch {
    return false;
  }
}
