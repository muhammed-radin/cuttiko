/**
 * yt-dlp service (PROMPT §6.7). Resolves the binary (PATH, then common venv
 * locations), fetches metadata via `--dump-json`, and downloads with
 * newline-progress parsing, throttling and cancellation.
 *
 * Reliability extras (fixes E_YT_NETWORK / HTTP 403 on modern YouTube):
 *  - a local JavaScript runtime (deno → node → bun) is detected once and
 *    passed via `--js-runtimes` so yt-dlp can solve YouTube's JS challenges
 *    (deprecated-without-runtime warning + missing/forbidden formats);
 *  - `--check-formats` verifies each selected format URL is really
 *    downloadable and silently falls back to another format, which avoids
 *    "unable to download video data: HTTP Error 403";
 *  - generous retries + concurrent fragments for fast, low-memory downloads.
 *
 * Quality/audio selection: the caller caps video height and may pin the
 * audio container (m4a/opus) — mapped onto a resilient format chain that
 * always falls back to `best`.
 *
 * Exports: ytdlpService, mapYtdlpError, resolveJsRuntime, DownloadOptions.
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

/** Caller-selected download options (Home screen selectors). */
export interface DownloadOptions {
  /** Cap video height in px (undefined = best available). */
  heightCap?: number;
  /** Pin the audio container ('best' = whatever pairs best). */
  audioExt?: 'best' | 'm4a' | 'opus';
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
  if (s.includes('403') || s.includes('forbidden')) {
    return new CuttikoError(
      'E_YT_NETWORK',
      stderr.slice(-600),
      'YouTube refused the download (HTTP 403). This almost always means yt-dlp is outdated — run “yt-dlp -U” (or reinstall it) and retry. Cuttiko already verifies each format before downloading and falls back automatically, so a retry usually picks a working stream.',
    );
  }
  if (s.includes('network') || s.includes('timed out') || s.includes('unable to download')) {
    return new CuttikoError(
      'E_YT_NETWORK',
      stderr.slice(-600),
      'Network error reaching YouTube — check your connection and the video URL, then retry. If it keeps failing with HTTP 403, update yt-dlp (“yt-dlp -U”) and try again.',
    );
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

const g = globalThis as unknown as {
  __cuttikoJsRuntime?: { name: string; path: string } | null | undefined;
  __cuttikoYtdlpFlags?: Set<string> | undefined;
};

/**
 * Probe `yt-dlp --help` once and cache the supported long options. Newer
 * flags (`--js-runtimes`, `--check-formats`) are only sent when the local
 * yt-dlp actually knows them, so older installs keep working unchanged.
 *
 * @param bin yt-dlp binary path.
 * @returns Set of supported long-option names.
 */
async function supportedFlags(bin: string): Promise<Set<string>> {
  if (g.__cuttikoYtdlpFlags) return g.__cuttikoYtdlpFlags;
  const out = await new Promise<string>((resolve) => {
    let child;
    try {
      child = spawn(bin, ['--help'], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      resolve('');
      return;
    }
    let s = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      resolve(s);
    }, 8000);
    child.stdout?.on('data', (d: Buffer) => { s += d.toString('utf8'); });
    child.on('error', () => {
      clearTimeout(timer);
      resolve(s);
    });
    child.on('close', () => {
      clearTimeout(timer);
      resolve(s);
    });
  });
  g.__cuttikoYtdlpFlags = new Set(out.match(/--[a-z][a-z-]+/g) ?? []);
  return g.__cuttikoYtdlpFlags;
}

/**
 * Detect a JavaScript runtime yt-dlp can use for YouTube's JS challenges
 * (nsig/signature solving). Preference: deno (yt-dlp default) → node → bun.
 * The result is cached for the process lifetime — the runtimes do not move.
 *
 * @returns `{ name, path }` when found, null otherwise.
 */
export async function resolveJsRuntime(): Promise<{ name: string; path: string } | null> {
  if (g.__cuttikoJsRuntime !== undefined) return g.__cuttikoJsRuntime;
  const suffix = process.platform === 'win32' ? '.exe' : '';
  for (const name of ['deno', 'node', 'bun']) {
    const found = await resolveMediaBinary(name as 'ffmpeg', '').catch(() => null);
    if (found) {
      g.__cuttikoJsRuntime = { name, path: found };
      return g.__cuttikoJsRuntime;
    }
    // PATH lookup without the executable suffix oddities.
    const plain = await new Promise<string | null>((resolve) => {
      const finder = process.platform === 'win32' ? 'where' : 'which';
      const child = spawn(finder, [name + suffix], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      child.stdout?.on('data', (d: Buffer) => { out += d.toString('utf8'); });
      child.on('error', () => resolve(null));
      child.on('close', (code) => {
        const first = out.split('\n')[0]?.trim();
        resolve(code === 0 && first ? first : null);
      });
    });
    if (plain) {
      g.__cuttikoJsRuntime = { name, path: plain };
      return g.__cuttikoJsRuntime;
    }
  }
  g.__cuttikoJsRuntime = null;
  return null;
}

/**
 * Build the shared yt-dlp argument prefix: JS runtime hint so YouTube
 * extraction works without warnings, plus standard robustness flags.
 *
 * @param bin yt-dlp binary path (used for the option-support probe).
 * @returns Argument array.
 */
async function commonArgs(bin: string): Promise<string[]> {
  const args: string[] = ['--no-playlist', '--socket-timeout', '20', '--retries', '10'];
  const flags = await supportedFlags(bin);
  const rt = await resolveJsRuntime();
  if (rt && flags.has('--js-runtimes')) args.push('--js-runtimes', `${rt.name}:${rt.path}`);
  return args;
}

/**
 * Build the format selector for the requested quality/audio combination.
 * Every tier degrades gracefully so a request can never dead-end:
 *   capped mp4 pair → capped pair (any container) → capped single → best.
 *
 * @param options Quality/audio options.
 * @returns yt-dlp `-f` value.
 */
function formatSelector(options: DownloadOptions): string {
  const cap = options.heightCap && options.heightCap > 0 ? `[height<=${options.heightCap}]` : '';
  const audio = options.audioExt && options.audioExt !== 'best' ? `[ext=${options.audioExt}]` : '';
  const pair = `bestvideo${cap}[ext=mp4]+bestaudio${audio}/bestvideo${cap}+bestaudio${audio}/best${cap}/best`;
  return pair;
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
    const args = [...(await commonArgs(bin)), '--dump-json', '--no-warnings', url];
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(/*turbopackIgnore: true*/ bin, args, {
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
   * Download a YouTube video as MP4 with progress callbacks. Formats are
   * verified before use (`--check-formats`) and fragments download in
   * parallel for speed while keeping memory usage low.
   *
   * @param url YouTube watch URL.
   * @param destDir Destination directory (file becomes `source.mp4`).
   * @param signal Abort signal (kills the child, E_CANCELLED).
   * @param onProgress Called with {percent 0-100}.
   * @param options Quality/audio selection (defaults: ≤1080p, best audio).
   * @returns Absolute path of the downloaded `source.mp4`.
   * @throws CuttikoError (mapped yt-dlp errors / E_CANCELLED / E_FILE_NOT_FOUND).
   */
  async download(
    url: string,
    destDir: string,
    signal?: AbortSignal,
    onProgress?: (percent: number) => void,
    options: DownloadOptions = { heightCap: 1080, audioExt: 'best' },
  ): Promise<string> {
    const bin = await resolveBinary();
    const outputPath = path.join(destDir, 'source.%(ext)s');
    const flags = await supportedFlags(bin);
    const args = [
      ...(await commonArgs(bin)),
      '-f', formatSelector(options),
      ...(flags.has('--check-formats') ? ['--check-formats'] : []),
      '--merge-output-format', 'mp4',
      ...(flags.has('--concurrent-fragments') ? ['--concurrent-fragments', '4'] : []),
      '--fragment-retries', '10',
      '--newline',
      '-o', outputPath,
      url,
    ];
    await new Promise<void>((resolve, reject) => {
      const child = spawn(/*turbopackIgnore: true*/ bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });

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
