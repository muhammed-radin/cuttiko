/**
 * whisper.cpp runner — the LOCAL speech-to-text engine behind transcription.
 *
 * Discovers a whisper.cpp binary (whisper-cli / whisper-cpp / legacy main),
 * discovers a ggml model in `.cuttiko/models/` (or user-configured paths),
 * and runs the binary as a spawned child process per audio chunk:
 *
 *   whisper-cli -m <model> -f <chunk.wav> -oj -of <outbase> -pp -t <threads>
 *
 * The produced JSON (`<outbase>.json`) is parsed into transcript segments.
 * No cloud service is involved anywhere.
 *
 * Exports: whisperService.
 */

import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { MODELS_DIR } from '../shared/constants';
import { CuttikoError } from '../shared/errors';

/** One recognized speech segment from whisper.cpp JSON output. */
export interface WhisperSegment {
  start: number;
  end: number;
  text: string;
}

/** Binary candidate names, in preference order. */
const BIN_NAMES = ['whisper-cli', 'whisper-cpp', 'whisper.cpp', 'main'] as const;

/** Extra directories scanned beyond PATH (home-relative expanded). */
const EXTRA_DIRS = [
  MODELS_DIR.replace(/\/models$/, '/bin'),
  '/usr/local/bin',
  '/opt/homebrew/bin',
  path.join(os.homedir(), '.local', 'bin'),
  path.join(os.homedir(), 'whisper.cpp', 'build', 'bin'),
  path.join(os.homedir(), 'whisper.cpp', 'build'),
  path.join(os.homedir(), 'whisper.cpp'),
] as const;

/** Model-name preference order (bigger models first). */
const MODEL_PRIORITY = ['large', 'medium', 'small', 'base', 'distil', 'tiny'] as const;

/** Whether a path exists AND is executable by this process. */
function isExecutable(p: string): boolean {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Run a short-lived probe command, returning stdout+stderr combined. */
function runProbe(bin: string, args: string[], timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      resolve(null);
      return;
    }
    let out = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve(out.trim() || null);
    }, timeoutMs);
    child.stdout?.on('data', (d: Buffer) => {
      out += d.toString('utf8');
    });
    child.stderr?.on('data', (d: Buffer) => {
      out += d.toString('utf8');
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on('close', () => {
      clearTimeout(timer);
      resolve(out.trim() || null);
    });
  });
}

/**
 * Scan the models directory for ggml `.bin` files, best model first.
 *
 * @returns Absolute model paths ordered by quality preference then size.
 */
function scanModelDir(): string[] {
  try {
    const entries = fs.readdirSync(MODELS_DIR).filter((f) => f.endsWith('.bin'));
    const scored = entries.map((f) => {
      const lower = f.toLowerCase();
      const prio = MODEL_PRIORITY.findIndex((k) => lower.includes(k));
      let sizeBytes = 0;
      try {
        sizeBytes = fs.statSync(path.join(MODELS_DIR, f)).size;
      } catch {
        sizeBytes = 0;
      }
      return { file: f, prio: prio === -1 ? MODEL_PRIORITY.length : prio, sizeBytes };
    });
    scored.sort((a, b) => (a.prio !== b.prio ? a.prio - b.prio : b.sizeBytes - a.sizeBytes));
    return scored.map((s) => path.join(MODELS_DIR, s.file));
  } catch {
    return [];
  }
}

/** whisper.cpp service facade. */
export const whisperService = {
  /**
   * Locate the whisper.cpp binary: user setting → env → PATH → common dirs.
   *
   * @param configured Absolute path from settings ('' = auto).
   * @returns Absolute binary path, or null when not found.
   */
  async locateBinary(configured: string): Promise<string | null> {
    const candidates: string[] = [];
    if (configured.length > 0) candidates.push(configured);
    if (process.env.CUTTIKO_WHISPER_BIN) candidates.push(process.env.CUTTIKO_WHISPER_BIN);

    for (const name of BIN_NAMES) {
      try {
        const which = await runProbe('which', [name], 5000);
        if (which) candidates.push(which.split('\n')[0]);
      } catch {
        // which unavailable — fall through to EXTRA_DIRS.
      }
      for (const dir of EXTRA_DIRS) {
        candidates.push(path.join(/*turbopackIgnore: true*/ dir, name));
      }
    }

    for (const c of candidates) {
      if (c.length > 0 && isExecutable(c)) return c;
    }
    return null;
  },

  /**
   * Locate the ggml whisper model: user setting → env → models dir scan.
   *
   * @param configured Absolute path from settings ('' = auto).
   * @returns Absolute model path, or null when none found.
   */
  async locateModel(configured: string): Promise<string | null> {
    const candidates: string[] = [];
    if (configured.length > 0) candidates.push(configured);
    if (process.env.CUTTIKO_WHISPER_MODEL) candidates.push(process.env.CUTTIKO_WHISPER_MODEL);
    candidates.push(...scanModelDir());
    for (const c of candidates) {
      if (c.length > 0 && fs.existsSync(c)) return c;
    }
    return null;
  },

  /**
   * List all ggml models discoverable in the models dir.
   *
   * @returns Absolute model paths.
   */
  listModels(): string[] {
    return scanModelDir();
  },

  /**
   * Probe the binary with `--help` to prove it is a whisper.cpp build.
   *
   * @param bin Absolute binary path.
   * @returns Detail string ("whisper.cpp ready" | error text).
   */
  async probe(bin: string): Promise<string> {
    const out = await runProbe(bin, ['--help'], 8000);
    if (out === null) return 'binary exists but failed to run';
    if (/whisper|usage/i.test(out)) return 'whisper.cpp ready';
    return 'binary ran but does not look like whisper.cpp';
  },

  /**
   * Transcribe one 16 kHz mono WAV chunk with whisper.cpp.
   *
   * @param bin Absolute whisper binary path.
   * @param modelPath Absolute ggml model path.
   * @param wavPath Chunk WAV path (16 kHz mono PCM).
   * @param opts.outBase Output prefix for the JSON result (inside job dir).
   * @param opts.signal Abort signal (kills the child process).
   * @param opts.onProgress Best-effort 0-100 percent callback from -pp output.
   * @returns Parsed segments (start/end in seconds relative to the chunk).
   * @throws CuttikoError E_CANCELLED / E_WHISPER_FAILED.
   */
  async transcribeWav(
    bin: string,
    modelPath: string,
    wavPath: string,
    opts: {
      outBase: string;
      signal?: AbortSignal;
      onProgress?: (percent: number) => void;
      threads?: number;
    },
  ): Promise<WhisperSegment[]> {
    const { outBase, signal, onProgress } = opts;
    const threads = opts.threads ?? Math.max(2, Math.min(8, os.cpus().length));

    const args = [
      '-m', modelPath,
      '-f', wavPath,
      '-oj',
      '-of', outBase,
      '-pp',
      '-t', String(threads),
    ];

    await fs.promises.rm(`${outBase}.json`, { force: true }).catch(() => undefined);

    await new Promise<void>((resolve, reject) => {
      let child;
      try {
        child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (e) {
        reject(new CuttikoError('E_WHISPER_FAILED', `spawn failed: ${String(e)}`));
        return;
      }

      let lastPct = 0;
      const onAbort = () => child.kill('SIGKILL');
      signal?.addEventListener('abort', onAbort, { once: true });

      const handleOut = (d: Buffer) => {
        const text = d.toString('utf8');
        const match = /(\d{1,3})\s*%/.exec(text);
        if (match) {
          const pct = Math.min(100, Math.max(0, Number(match[1])));
          if (pct > lastPct && pct < 100) {
            lastPct = pct;
            onProgress?.(pct);
          }
        }
      };
      child.stdout?.on('data', handleOut);
      child.stderr?.on('data', handleOut);

      child.on('error', (e) => {
        signal?.removeEventListener('abort', onAbort);
        reject(new CuttikoError('E_WHISPER_FAILED', `spawn error: ${e.message}`));
      });
      child.on('close', (code) => {
        signal?.removeEventListener('abort', onAbort);
        if (signal?.aborted) {
          reject(new CuttikoError('E_CANCELLED'));
          return;
        }
        if (code !== 0) {
          reject(new CuttikoError('E_WHISPER_FAILED', `whisper exited with code ${code}`));
          return;
        }
        resolve();
      });
    });

    const jsonPath = `${outBase}.json`;
    let raw: string;
    try {
      raw = await fs.promises.readFile(jsonPath, 'utf8');
    } catch {
      throw new CuttikoError('E_WHISPER_FAILED', `whisper did not produce ${jsonPath}`);
    }

    interface WhisperJsonItem {
      offsets?: { from?: number; to?: number };
      text?: string;
    }
    interface WhisperJson {
      transcription?: WhisperJsonItem[];
      result?: WhisperJsonItem[];
    }

    let parsed: WhisperJson;
    try {
      parsed = JSON.parse(raw) as WhisperJson;
    } catch {
      throw new CuttikoError('E_WHISPER_FAILED', 'unparsable whisper JSON output');
    }

    const items = parsed.transcription ?? parsed.result ?? [];
    const segments: WhisperSegment[] = [];
    for (const item of items) {
      const from = Number(item.offsets?.from);
      const to = Number(item.offsets?.to);
      const text = (item.text ?? '').trim();
      if (!Number.isFinite(from) || !Number.isFinite(to) || text.length === 0) continue;
      segments.push({ start: from / 1000, end: to / 1000, text });
    }
    await fs.promises.rm(jsonPath, { force: true }).catch(() => undefined);
    return segments;
  },
};
