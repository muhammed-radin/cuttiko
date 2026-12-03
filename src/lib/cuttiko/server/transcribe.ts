/**
 * Transcription service (LOCAL whisper.cpp engine). Pipeline:
 *   1. ffmpeg silencedetect finds speech runs on the 16 kHz mono WAV.
 *   2. Speech runs are grouped into chunks of ~targetChunkSec, cutting at
 *      silences so chunk boundaries land in natural pauses.
 *   3. Each chunk WAV is transcribed by a local whisper.cpp binary with a
 *      ggml model; intra-chunk segments keep whisper's own timestamps and
 *      are offset into absolute video time.
 *
 * When `engine.demoMode` is set, a deterministic demo transcript is produced
 * instead (no whisper binary required).
 *
 * Exports: transcribeService.
 */

import fs from 'fs';
import path from 'path';
import { CuttikoError } from '../shared/errors';
import { TRANSCRIPT_CONFIG } from '../shared/presets';
import { ffmpegService } from './ffmpeg';
import { whisperService } from './whisper';
import { demoTranscribe } from './demo';
import type { EngineConfig, Transcript, TranscriptSegment } from '../shared/types';

/** Speech run derived from silencedetect output. */
interface SpeechRun {
  start: number;
  end: number;
}

/**
 * Convert detected silences into speech runs covering the WAV duration.
 *
 * @param silences Ordered silence spans.
 * @param totalDuration WAV duration (s).
 * @returns Ordered speech runs.
 */
function speechRunsFromSilences(silences: Array<[number, number]>, totalDuration: number): SpeechRun[] {
  const runs: SpeechRun[] = [];
  let cursor = 0;
  for (const [sStart, sEnd] of silences) {
    if (sStart > cursor) runs.push({ start: cursor, end: Math.min(sStart, totalDuration) });
    cursor = Math.max(cursor, sEnd);
  }
  if (cursor < totalDuration) runs.push({ start: cursor, end: totalDuration });
  return runs.filter((r) => r.end - r.start >= 0.25);
}

/**
 * Group speech runs into ASR chunks of roughly `targetChunkSec`, breaking at
 * run boundaries so chunks never split mid-speech. Any run longer than
 * `maxSec` (near-continuous speech) is split into equal pieces capped at
 * `maxSec`.
 *
 * @param runs Ordered speech runs.
 * @param targetSec Target chunk length.
 * @param maxSec Hard chunk length cap.
 * @returns Ordered chunks.
 */
function chunkSpeechRuns(runs: SpeechRun[], targetSec: number, maxSec: number): SpeechRun[] {
  const chunks: SpeechRun[] = [];
  let cur: SpeechRun | null = null;
  for (const run of runs) {
    if (cur === null) {
      cur = { ...run };
    } else if (run.end - cur.start <= targetSec) {
      cur.end = run.end;
    } else if (run.end - cur.start <= maxSec && run.start - cur.end < 1.2) {
      // Small gap (short pause) — keep going up to maxSec.
      cur.end = run.end;
    } else {
      chunks.push(cur);
      cur = { ...run };
    }
  }
  if (cur) chunks.push(cur);

  // Split over-long chunks (continuous speech without silences) so no ASR
  // request exceeds maxSec.
  const bounded: SpeechRun[] = [];
  for (const chunk of chunks) {
    const span = chunk.end - chunk.start;
    if (span <= maxSec) {
      bounded.push(chunk);
      continue;
    }
    const pieces = Math.ceil(span / maxSec);
    const step = span / pieces;
    for (let i = 0; i < pieces; i += 1) {
      bounded.push({ start: chunk.start + i * step, end: chunk.start + (i + 1) * step });
    }
  }
  return bounded;
}

/** Transcription facade. */
export const transcribeService = {
  /**
   * Transcribe the mono 16 kHz WAV of a source video with local whisper.cpp
   * (or the deterministic demo generator in demo mode).
   *
   * @param opts.wavPath Path to the full WAV.
   * @param opts.workDir Job temp dir (chunks are written here).
   * @param opts.durationSec Total audio duration (s).
   * @param opts.engine Persisted engine configuration (whisper paths, demo).
   * @param opts.signal Abort signal (checked between chunks).
   * @param opts.onProgress Called with (percent 0-100, detail string).
   * @returns Transcript with silence-precise segments.
   * @throws CuttikoError (E_CANCELLED / E_BIN_MISSING / E_MODEL_MISSING /
   *   E_WHISPER_FAILED / E_NO_AUDIO_STREAM).
   */
  async transcribe(opts: {
    wavPath: string;
    workDir: string;
    durationSec: number;
    engine: EngineConfig;
    signal?: AbortSignal;
    onProgress?: (percent: number, detail: string) => void;
  }): Promise<Transcript> {
    const { wavPath, workDir, durationSec, engine, signal, onProgress } = opts;
    const startedAt = Date.now();

    if (signal?.aborted) throw new CuttikoError('E_CANCELLED');

    // ── Demo mode: fully offline, deterministic transcript.
    if (engine.demoMode) {
      onProgress?.(30, 'Demo mode — generating sample transcript locally');
      await new Promise((r) => setTimeout(r, 800));
      if (signal?.aborted) throw new CuttikoError('E_CANCELLED');
      const demo = demoTranscribe(durationSec);
      onProgress?.(100, `Demo transcript ready (${demo.segments.length} segments)`);
      return demo;
    }

    // ── Local whisper.cpp path.
    const bin = await whisperService.locateBinary(engine.whisperBin);
    if (!bin) {
      throw new CuttikoError(
        'E_BIN_MISSING',
        'whisper.cpp binary not found. Install whisper-cli (github.com/ggml-org/whisper.cpp) or set the path in Settings → Engines.',
      );
    }
    const modelPath = await whisperService.locateModel(engine.whisperModel);
    if (!modelPath) {
      throw new CuttikoError(
        'E_MODEL_MISSING',
        'No ggml whisper model found. Download one (e.g. ggml-base.bin) into .cuttiko/models/ or set the path in Settings → Engines.',
      );
    }
    onProgress?.(1, `whisper.cpp ready (${path.basename(modelPath)})`);

    // 1. Find speech / silence structure.
    onProgress?.(3, 'Analyzing speech structure');
    const silences = await ffmpegService.detectSilences(wavPath, TRANSCRIPT_CONFIG.minSilenceSec, signal);
    const runs = speechRunsFromSilences(silences, durationSec);
    if (runs.length === 0) throw new CuttikoError('E_NO_AUDIO_STREAM', 'silencedetect found no speech');

    let chunks = chunkSpeechRuns(runs, TRANSCRIPT_CONFIG.targetChunkSec, TRANSCRIPT_CONFIG.maxChunkSec);
    const capped = chunks.length > TRANSCRIPT_CONFIG.maxChunks;
    if (capped) chunks = chunks.slice(0, TRANSCRIPT_CONFIG.maxChunks);

    // 2. whisper.cpp each chunk sequentially.
    const segments: TranscriptSegment[] = [];
    const chunkDir = path.join(workDir, 'chunks');
    await fs.promises.mkdir(chunkDir, { recursive: true });

    for (let i = 0; i < chunks.length; i += 1) {
      if (signal?.aborted) throw new CuttikoError('E_CANCELLED');
      const chunk = chunks[i];
      const chunkPath = path.join(chunkDir, `chunk_${String(i).padStart(4, '0')}.wav`);
      const outBase = path.join(chunkDir, `chunk_${String(i).padStart(4, '0')}`);
      await ffmpegService.cutWavChunk(wavPath, chunkPath, chunk.start, chunk.end, signal);

      let chunkSegments: Array<{ start: number; end: number; text: string }> = [];
      try {
        chunkSegments = await whisperService.transcribeWav(bin, modelPath, chunkPath, {
          outBase,
          signal,
          onProgress: (pct) => {
            const pctOverall = 3 + ((i + pct / 100) / chunks.length) * 95;
            onProgress?.(Math.min(99, Math.round(pctOverall)), `Transcribing segment ${i + 1}/${chunks.length} — ${pct}%`);
          },
        });
      } catch (e) {
        if (e instanceof CuttikoError && (e.code === 'E_CANCELLED' || e.code === 'E_WHISPER_FAILED')) throw e;
        // Non-fatal engine hiccup on one chunk: keep going with no segments.
        chunkSegments = [];
      }

      for (const seg of chunkSegments) {
        const absStart = chunk.start + seg.start;
        const absEnd = Math.min(chunk.end, chunk.start + seg.end);
        const text = seg.text.trim();
        if (absEnd <= absStart || text.length === 0) continue;
        segments.push({ start: Math.round(absStart * 100) / 100, end: Math.round(absEnd * 100) / 100, text });
      }
      await fs.promises.rm(chunkPath, { force: true }).catch(() => undefined);

      const pct = 3 + Math.round(((i + 1) / chunks.length) * 95);
      onProgress?.(pct, `Transcribing segment ${i + 1}/${chunks.length}`);
    }

    if (segments.length === 0) throw new CuttikoError('E_NO_AUDIO_STREAM', 'no speech recognized');
    return {
      language: 'auto',
      segments,
      elapsedMs: Date.now() - startedAt,
    };
  },
};
