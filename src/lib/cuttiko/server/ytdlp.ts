/**
 * yt-dlp service (PROMPT §6.7). Resolves the binary (PATH, then common venv
 * locations), fetches metadata via `--dump-json`, and downloads with
 * newline-progress parsing, throttling and cancellation.
 *
 * Exports: ytdlpService, mapYtdlpError.
 */

import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { CuttikoError } from '../shared/errors';
import { durationLabel } from '../shared/format';
import { resolveMediaBinary } from './binary-locate';
import { settingsService } from './settings';
import type { VideoMeta } from '../shared/types';

/** Shape of `yt-dlp --dump-json` output we consume. */
interface YtdlpInfo {
  title?: string;
  duration?: number;
  width?: number;
  height?: number;
  filesize?: number;
  filesize_approx?: number;
  thumbnail?: string;
  channel?: string;
  uploader?: string;
  extractor?: string;
}

/**
 * Map a yt-dlp failure onto the §15 error table by inspecting stderr.
 *
 * @param stderr Full stderr text.
 * @returns CuttikoError with the specific code.
 */
export function mapYtdlpError(stderr: string): CuttikoError {
  const s = stderr.toLowerCase();
  if (s.includes('private video')) return new CuttikoError('E_YT_PRIVATE', stderr.slice(-600));
  if (s.includes('sign in to confirm your age')) return new CuttikoError('E_YT_AGERESTRICTED', stderr.slice(-600));
  if (s.includes('not available in your country')) return new CuttikoError('E_YT_GEOBLOCKED', stderr.slice(-600));
  if (s.includes('sign in to confirm') || s.includes('not a bot')) {
    return new CuttikoError(
      'E_YT_UNAVAILABLE',
      stderr.slice(-800),
      'YouTube is bot-checking this machine. Update yt-dlp (yt-dlp -U — outdated versions trigger this most often) or use a local video file instead.',
    );
  }
  if (s.includes('network') || s.includes('timed out') || s.includes('unable to download')) {
    return new CuttikoError('E_YT_NETWORK', stderr.slice(-600), 'Network error reaching YouTube — check your connection and the video URL, then retry.');
  }
  const lastLine = stderr.trim().split('\n').filter(Boolean).pop() ?? '';
  return new CuttikoError('E_YT_UNAVAILABLE', stderr.slice(-800), `yt-dlp could not process this video. ${lastLine.slice(0, 300)}`);
}

/**
 * Resolve the yt-dlp binary path (manual setting → .cuttiko/bin → PATH →
 * common fallback locations).
 *
 * @returns Absolute binary path.
 * @throws CuttikoError E_BIN_MISSING when not found.
 */
async function resolveBinary(): Promise<string> {
  const settings = await settingsService.all().catch(() => null);
  const configured = settings?.engines.ytdlpPath ?? '';
  const found = await resolveMediaBinary('yt-dlp', configured);
  if (found) return found;
  throw new CuttikoError('E_BIN_MISSING', undefined, 'yt-dlp is not installed — install it from the Setup page (or set its path in Settings → Engines). Local video files work without it.');
}

/** yt-dlp facade. */
export const ytdlpService = {
  /**
   * Fetch video metadata without downloading (`--dump-json`).
   *
   * @param url YouTube watch URL.
   * @param signal Abort signal.
   * @returns VideoMeta for the video.
   * @throws CuttikoError (E_INVALID_PAYLOAD / mapped yt-dlp errors).
   */
  async dumpJson(url: string, signal?: AbortSignal): Promise<VideoMeta> {
    const bin = await resolveBinary();
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(/*turbopackIgnore: true*/ bin, ['--dump-json', '--no-warnings', '--no-playlist', url], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      let err = '';
      const onAbort = (): void => {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        reject(new CuttikoError('E_CANCELLED'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      child.stdout?.on('data', (d: Buffer) => { out += d.toString('utf8'); });
      child.stderr?.on('data', (d: Buffer) => { err += d.toString('utf8'); });
      child.on('error', (e) => {
        signal?.removeEventListener('abort', onAbort);
        reject(new CuttikoError('E_BIN_MISSING', e.message));
      });
      child.on('close', (code) => {
        signal?.removeEventListener('abort', onAbort);
        if (code === 0 && out.trim()) resolve(out);
        else reject(mapYtdlpError(err));
      });
    });

    let info: YtdlpInfo;
    try {
      info = JSON.parse(stdout) as YtdlpInfo;
    } catch {
      throw new CuttikoError('E_YT_UNAVAILABLE', 'yt-dlp dump-json was not parsable');
    }
    const duration = Number(info.duration ?? 0);
    return {
      title: info.title ?? 'YouTube video',
      duration,
      width: info.width ?? 0,
      height: info.height ?? 0,
      durationLabel: durationLabel(duration),
      ...(info.filesize ?? info.filesize_approx ? { sizeBytes: info.filesize ?? info.filesize_approx } : {}),
      ...(info.thumbnail ? { thumbnail: info.thumbnail } : {}),
      ...(info.channel ?? info.uploader ? { channel: info.channel ?? info.uploader } : {}),
      hasVideo: true,
      hasAudio: true,
    };
  },

  /**
   * Download a YouTube video as MP4 (≤1080p) with progress callbacks.
   *
   * @param url YouTube watch URL.
   * @param destDir Destination directory (file becomes `source.mp4`).
   * @param signal Abort signal (kills the child, E_CANCELLED).
   * @param onProgress Called with {percent 0-100}.
   * @returns Absolute path of the downloaded `source.mp4`.
   * @throws CuttikoError (mapped yt-dlp errors / E_CANCELLED / E_FILE_NOT_FOUND).
   */
  async download(
    url: string,
    destDir: string,
    signal?: AbortSignal,
    onProgress?: (percent: number) => void,
  ): Promise<string> {
    const bin = await resolveBinary();
    const outputPath = path.join(destDir, 'source.%(ext)s');
    await new Promise<void>((resolve, reject) => {
      const child = spawn(/*turbopackIgnore: true*/ bin, [
        '-f', 'bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best',
        '--merge-output-format', 'mp4',
        '--no-playlist',
        '--newline',
        '-o', outputPath,
        url,
      ], { stdio: ['ignore', 'pipe', 'pipe'] });

      let err = '';
      const onAbort = (): void => {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        reject(new CuttikoError('E_CANCELLED'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        for (const line of chunk.split('\n')) {
          const m = /^\[download\]\s+(\d+(?:\.\d+)?)%/.exec(line.trim());
          if (m && onProgress) onProgress(Number(m[1]));
        }
      });
      child.stderr?.on('data', (d: Buffer) => { err += d.toString('utf8'); });
      child.on('error', (e) => {
        signal?.removeEventListener('abort', onAbort);
        reject(new CuttikoError('E_BIN_MISSING', e.message));
      });
      child.on('close', (code) => {
        signal?.removeEventListener('abort', onAbort);
        if (code === 0) resolve();
        else reject(mapYtdlpError(err));
      });
    });

    const finalPath = path.join(destDir, 'source.mp4');
    const stat = await fs.promises.stat(finalPath).catch(() => null);
    if (!stat || stat.size === 0) throw new CuttikoError('E_FILE_NOT_FOUND', 'yt-dlp finished but source.mp4 is missing/empty');
    return finalPath;
  },
};
