/**
 * FFmpeg/ffprobe service. Every external invocation uses `spawn` with an
 * args array (never shell strings). All long-running calls accept an
 * AbortSignal and emit progress parsed from `-progress pipe:1`.
 *
 * Exports: ffmpegService, ffmpegEscapePath.
 */

import { spawn, type ChildProcessByStdio } from 'child_process';
import fs from 'fs';
import path from 'path';
import { CuttikoError } from '../shared/errors';
import { SPAWN_TIMEOUT_MS } from '../shared/constants';
import { durationLabel } from '../shared/format';
import { resolveMediaBinary } from './binary-locate';
import { registerMedia } from './allowlist';
import type { TranscriptSegment, VideoMeta } from '../shared/types';

/**
 * Escape a filesystem path for safe embedding in an ffmpeg filter argument
 * (used for the `subtitles=` filter). Handles colons, backslashes and quotes.
 *
 * @param p Absolute path.
 * @returns Escaped path safe for ffmpeg filter strings.
 */
export function ffmpegEscapePath(p: string): string {
  return p
    .replaceAll('\\', '\\\\')
    .replaceAll(':', '\\:')
    .replaceAll("'", "\\\\'")
    .replaceAll('[', '\\[')
    .replaceAll(']', '\\]');
}

/** Options accepted by every spawn-based ffmpeg call. */
interface SpawnOpts {
  /** Abort signal; when aborted the child is killed and E_CANCELLED thrown. */
  signal?: AbortSignal;
  /** Consume stderr line-by-line (for progress / error mapping). */
  onStderrLine?: (line: string) => void;
  /** Consume stdout line-by-line (`-progress pipe:1` key=value pairs). */
  onStdoutLine?: (line: string) => void;
  /** Hard timeout (ms) after which the child is killed; 0 disables. */
  timeoutMs?: number;
}

/**
 * Spawn an ffmpeg-family binary, wait for exit, and map failures onto
 * CuttikoError codes by inspecting stderr. The binary is resolved through
 * the central locator (manual path → .cuttiko/bin → PATH).
 *
 * @param bin Binary name ("ffmpeg" | "ffprobe").
 * @param args Argument array.
 * @param opts Abort/progress/timeout options.
 * @throws CuttikoError with code E_CANCELLED, E_FFMPEG_FAILED, E_BIN_MISSING.
 */
async function runBinary(bin: 'ffmpeg' | 'ffprobe', args: string[], opts: SpawnOpts = {}): Promise<void> {
  const binPath = await resolveMediaBinary(bin);
  if (!binPath) {
    throw new CuttikoError('E_BIN_MISSING', `${bin} not found — install it via Setup or set its path in Settings → Engines`);
  }
  await new Promise<void>((resolve, reject) => {
    let child: ChildProcessByStdio<null, import('stream').Readable, import('stream').Readable>;
    try {
      child = spawn(binPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      reject(new CuttikoError('E_BIN_MISSING', String(e)));
      return;
    }

    const cleanups: Array<() => void> = [];
    const fail = (err: CuttikoError): void => {
      for (const fn of cleanups) fn();
      try { child.kill('SIGKILL'); } catch { /* already dead */ }
      reject(err);
    };

    if (opts.signal) {
      if (opts.signal.aborted) {
        fail(new CuttikoError('E_CANCELLED'));
        return;
      }
      const onAbort = (): void => fail(new CuttikoError('E_CANCELLED'));
      opts.signal.addEventListener('abort', onAbort, { once: true });
      cleanups.push(() => opts.signal?.removeEventListener('abort', onAbort));
    }

    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
    if (opts.timeoutMs && opts.timeoutMs > 0) {
      timeoutTimer = setTimeout(() => fail(new CuttikoError('E_FFMPEG_FAILED', `${bin} timed out after ${opts.timeoutMs}ms`)), opts.timeoutMs);
      cleanups.push(() => { if (timeoutTimer) clearTimeout(timeoutTimer); });
    }

    let stderrTail = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-4000);
      if (opts.onStderrLine) {
        for (const line of chunk.split('\n')) {
          const t = line.trim();
          if (t) opts.onStderrLine(t);
        }
      }
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (opts.onStdoutLine) {
        for (const line of chunk.split('\n')) {
          const t = line.trim();
          if (t) opts.onStdoutLine(t);
        }
      }
    });

    child.on('error', (err) => {
      fail(new CuttikoError('E_BIN_MISSING', `${bin} spawn error: ${err.message}`));
    });

    child.on('close', (code) => {
      for (const fn of cleanups) fn();
      if (opts.signal?.aborted) {
        reject(new CuttikoError('E_CANCELLED'));
        return;
      }
      if (code === 0) {
        resolve();
        return;
      }
      const tail = stderrTail.toLowerCase();
      if (tail.includes('no such file') || tail.includes('does not exist')) {
        reject(new CuttikoError('E_FILE_NOT_FOUND', stderrTail.slice(-800)));
      } else if (tail.includes('invalid data') || tail.includes('moov atom not found') || tail.includes('invalid argument')) {
        reject(new CuttikoError('E_UNSUPPORTED_FORMAT', stderrTail.slice(-800)));
      } else if (tail.includes('permission denied')) {
        reject(new CuttikoError('E_FILE_UNREADABLE', stderrTail.slice(-800)));
      } else if (tail.includes('no space left')) {
        reject(new CuttikoError('E_DISK_FULL', stderrTail.slice(-800)));
      } else {
        reject(new CuttikoError('E_FFMPEG_FAILED', stderrTail.slice(-800)));
      }
    });
  });
}

/** Shape of the ffprobe JSON we consume. */
interface FfprobeOutput {
  streams?: Array<{
    codec_type?: string;
    width?: number;
    height?: number;
    duration?: string;
    codec_name?: string;
  }>;
  format?: {
    duration?: string;
    size?: string;
  };
}

/** ffmpeg facade implementing PROMPT §6.8 (+ silencedetect + segment cut). */
export const ffmpegService = {
  /**
   * Probe a media file into a `VideoMeta`.
   *
   * @param inputPath Absolute path to the media file.
   * @param opts.withThumbnail Also extract a poster frame next to the file.
   * @param opts.titleOverride Display title override (original file name).
   * @returns VideoMeta with duration, dimensions, streams, thumbnail url.
   * @throws CuttikoError (E_FILE_NOT_FOUND / E_NO_VIDEO_STREAM / E_UNSUPPORTED_FORMAT).
   */
  async probe(inputPath: string, opts: { withThumbnail?: boolean; titleOverride?: string } = {}): Promise<VideoMeta> {
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(inputPath);
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      if (err.code === 'ENOENT') throw new CuttikoError('E_FILE_NOT_FOUND');
      if (err.code === 'EACCES') throw new CuttikoError('E_FILE_UNREADABLE');
      throw new CuttikoError('E_FILE_UNREADABLE', String(e));
    }
    if (stat.size === 0) throw new CuttikoError('E_FILE_EMPTY');

    let stdout = '';
    await runBinary('ffprobe', [
      '-v', 'quiet',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      inputPath,
    ], {
      timeoutMs: SPAWN_TIMEOUT_MS,
      onStdoutLine: (line) => { stdout += line + '\n'; },
    }).catch((e) => {
      // ffprobe exits non-zero with empty JSON for unreadable input.
      throw new CuttikoError('E_UNSUPPORTED_FORMAT', String(e instanceof Error ? e.message : e));
    });

    let parsed: FfprobeOutput;
    try {
      parsed = JSON.parse(stdout) as FfprobeOutput;
    } catch {
      throw new CuttikoError('E_UNSUPPORTED_FORMAT', 'ffprobe returned no parsable JSON');
    }

    const videoStream = parsed.streams?.find((s) => s.codec_type === 'video');
    const audioStream = parsed.streams?.find((s) => s.codec_type === 'audio');
    if (!videoStream) throw new CuttikoError('E_NO_VIDEO_STREAM');

    const duration = Number(parsed.format?.duration ?? videoStream.duration ?? 0);
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new CuttikoError('E_UNSUPPORTED_FORMAT', 'duration missing or zero');
    }

    let thumbnail: string | undefined;
    if (opts.withThumbnail) {
      const thumbPath = inputPath + '.thumb.jpg';
      try {
        await ffmpegService.extractThumbnail(inputPath, Math.min(1, duration / 2), thumbPath);
        // Register with the media allowlist so /api/media can serve it.
        thumbnail = `/api/media/${registerMedia(thumbPath)}`;
      } catch {
        thumbnail = undefined;
      }
    }

    return {
      title: opts.titleOverride ?? path.basename(inputPath, path.extname(inputPath)),
      duration,
      width: videoStream.width ?? 0,
      height: videoStream.height ?? 0,
      durationLabel: durationLabel(duration),
      sizeBytes: stat.size,
      ...(thumbnail !== undefined ? { thumbnail } : {}),
      hasVideo: true,
      hasAudio: Boolean(audioStream),
    };
  },

  /**
   * Extract mono 16 kHz PCM WAV audio for transcription, with progress.
   *
   * @param inputPath Source video path.
   * @param outputWavPath Destination WAV path.
   * @param durationSec Total duration used to compute progress 0-100.
   * @param onProgress Progress callback (0-100).
   * @param signal Abort signal.
   * @throws CuttikoError.
   */
  async extractAudio(
    inputPath: string,
    outputWavPath: string,
    durationSec: number,
    onProgress: (p: number) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    await runBinary('ffmpeg', [
      '-y',
      '-i', inputPath,
      '-vn',
      '-ac', '1',
      '-ar', '16000',
      '-c:a', 'pcm_s16le',
      '-progress', 'pipe:1',
      '-nostats',
      outputWavPath,
    ], {
      signal,
      onStdoutLine: (line) => {
        const m = /^out_time_ms=(\d+)$/.exec(line);
        if (m && durationSec > 0) {
          onProgress(Math.min(100, (Number(m[1]) / 1_000_000 / durationSec) * 100));
        }
      },
    });
  },

  /**
   * Cut a clip with stream copy (near-instant, keyframe-snapped).
   *
   * @param inputPath Source video path.
   * @param outputPath Destination MP4 path.
   * @param start Start time (s).
   * @param end End time (s).
   * @param signal Abort signal.
   * @throws CuttikoError.
   */
  async cutClip(inputPath: string, outputPath: string, start: number, end: number, signal?: AbortSignal): Promise<void> {
    await runBinary('ffmpeg', [
      '-y',
      '-ss', start.toFixed(3),
      '-to', end.toFixed(3),
      '-i', inputPath,
      '-c', 'copy',
      '-avoid_negative_ts', 'make_zero',
      outputPath,
    ], { signal });
  },

  /**
   * Cut a clip with re-encoding, optional 9:16 vertical crop, resolution cap
   * and burned-in subtitles (PROMPT §6.8 filter stack).
   *
   * @param inputPath Source video path.
   * @param outputPath Destination MP4 path.
   * @param start Start time (s).
   * @param end End time (s).
   * @param opts Re-encode options (aspect, maxHeight, srtPath).
   * @param onProgress Progress callback (0-100).
   * @param signal Abort signal.
   * @throws CuttikoError.
   */
  async cutClipReencode(
    inputPath: string,
    outputPath: string,
    start: number,
    end: number,
    opts: { aspect: 'original' | 'vertical'; maxHeight: number; srtPath?: string },
    onProgress: (p: number) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const filters: string[] = [];
    if (opts.aspect === 'vertical') {
      filters.push(`crop=ih*9/16:ih,scale=-2:'min(ih,${opts.maxHeight})'`);
    } else {
      filters.push(`scale=-2:'min(ih,${opts.maxHeight})'`);
    }
    if (opts.srtPath) {
      filters.push(`subtitles='${ffmpegEscapePath(opts.srtPath)}':force_style='FontName=Arial,FontSize=24,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,Outline=2,Alignment=2'`);
    }
    await runBinary('ffmpeg', [
      '-y',
      '-ss', start.toFixed(3),
      '-to', end.toFixed(3),
      '-i', inputPath,
      '-vf', filters.join(','),
      '-c:v', 'libx264',
      '-preset', 'medium',
      '-crf', '20',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-progress', 'pipe:1',
      '-nostats',
      outputPath,
    ], {
      signal,
      onStdoutLine: (line) => {
        const m = /^out_time_ms=(\d+)$/.exec(line);
        const dur = (end - start) * 1_000_000;
        if (m && dur > 0) onProgress(Math.min(100, (Number(m[1]) / dur) * 100));
      },
    });
  },

  /**
   * Extract a single poster frame as JPEG.
   *
   * @param inputPath Source video path.
   * @param timestamp Seek position (s).
   * @param outputPath Destination JPG path.
   * @throws CuttikoError.
   */
  async extractThumbnail(inputPath: string, timestamp: number, outputPath: string): Promise<void> {
    await runBinary('ffmpeg', [
      '-y',
      '-ss', Math.max(0, timestamp).toFixed(3),
      '-i', inputPath,
      '-frames:v', '1',
      '-q:v', '4',
      outputPath,
    ], { timeoutMs: SPAWN_TIMEOUT_MS });
  },

  /**
   * Detect silence spans on a mono WAV via the silencedetect filter.
   *
   * @param wavPath Path to 16 kHz mono WAV.
   * @param minSilenceSec Minimum silence duration to report.
   * @param signal Abort signal.
   * @returns Ordered silence spans `[startSec, endSec]`.
   * @throws CuttikoError.
   */
  async detectSilences(wavPath: string, minSilenceSec: number, signal?: AbortSignal): Promise<Array<[number, number]>> {
    const silences: Array<[number, number]> = [];
    let currentStart: number | null = null;
    await runBinary('ffmpeg', [
      '-i', wavPath,
      '-af', `silencedetect=noise=-38dB:d=${minSilenceSec}`,
      '-f', 'null',
      '-',
    ], {
      signal,
      timeoutMs: 120_000,
      onStderrLine: (line) => {
        const startM = /silence_start:\s*(-?[\d.]+)/.exec(line);
        if (startM) {
          currentStart = Math.max(0, Number(startM[1]));
          return;
        }
        const endM = /silence_end:\s*([\d.]+)/.exec(line);
        if (endM && currentStart !== null) {
          silences.push([currentStart, Number(endM[1])]);
          currentStart = null;
        }
      },
    });
    if (currentStart !== null) {
      // Unterminated silence at EOF: probe duration to close it.
      const meta = await ffmpegService.probe(wavPath).catch(() => null);
      silences.push([currentStart, meta?.duration ?? currentStart]);
    }
    return silences;
  },

  /**
   * Cut one WAV chunk out of the full audio file (for ASR).
   *
   * @param wavPath Full WAV path.
   * @param outputPath Chunk WAV path.
   * @param start Start (s).
   * @param end End (s).
   * @param signal Abort signal.
   * @throws CuttikoError.
   */
  async cutWavChunk(wavPath: string, outputPath: string, start: number, end: number, signal?: AbortSignal): Promise<void> {
    await runBinary('ffmpeg', [
      '-y',
      '-ss', start.toFixed(3),
      '-to', end.toFixed(3),
      '-i', wavPath,
      '-c', 'copy',
      outputPath,
    ], { signal });
  },
};
