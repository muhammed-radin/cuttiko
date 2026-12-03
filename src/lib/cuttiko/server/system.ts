/**
 * System information service: binary versions, disk, RAM, yt-dlp presence.
 * All external binary invocations use spawn (never exec).
 *
 * Exports: systemService, checkBinary, runVersionCmd.
 */

import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import { APP_VERSION, SPAWN_TIMEOUT_MS } from '../shared/constants';
import type { SystemInfo } from '../shared/types';
import { asCuttikoError } from '../shared/errors';
import { resolveMediaBinary } from './binary-locate';
import { whisperService } from './whisper';
import { ollamaService } from './ollama';
import { settingsService } from './settings';

/**
 * Run a command and collect stdout (UTF-8). Uses spawn with a timeout.
 *
 * @param bin Binary name or absolute path.
 * @param args Argument array (never shell-interpolated).
 * @param timeoutMs Kill the process after this many ms.
 * @returns Trimmed stdout, or null when the binary is missing/fails.
 */
export function runVersionCmd(bin: string, args: string[], timeoutMs = SPAWN_TIMEOUT_MS): Promise<string | null> {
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
 * Check whether a binary is resolvable on PATH.
 *
 * @param name Binary name.
 * @returns Absolute path when found, null otherwise.
 */
export async function checkBinary(name: string): Promise<string | null> {
  const which = await runVersionCmd('which', [name], 5000);
  return which && which.length > 0 ? which.split('\n')[0] : null;
}

/** System info facade. */
export const systemService = {
  /**
   * Gather runtime info for onboarding + diagnostics.
   *
   * @returns SystemInfo snapshot.
   * @throws Never — missing binaries are reported as null/empty strings.
   */
  async info(): Promise<SystemInfo> {
    const settings = await settingsService.all().catch(() => null);
    const cfg = settings?.engines;
    const [ffmpegBin, ffprobeBin, ytdlpPath, whisperBin, whisperModel, ollama] = await Promise.all([
      resolveMediaBinary('ffmpeg', cfg?.ffmpegPath ?? ''),
      resolveMediaBinary('ffprobe', cfg?.ffmpegPath ?? ''),
      resolveMediaBinary('yt-dlp', cfg?.ytdlpPath ?? ''),
      whisperService.locateBinary(cfg?.whisperBin ?? ''),
      whisperService.locateModel(cfg?.whisperModel ?? ''),
      ollamaService.health(cfg?.ollamaUrl ?? 'http://127.0.0.1:11434'),
    ]);

    const [ffmpegOut, ffprobeOut] = await Promise.all([
      ffmpegBin ? runVersionCmd(ffmpegBin, ['-version']) : Promise.resolve(null),
      ffprobeBin ? runVersionCmd(ffprobeBin, ['-version']) : Promise.resolve(null),
    ]);

    let diskFree = 0;
    try {
      const stats = await fs.promises.statfs(process.cwd());
      diskFree = stats.bsize * stats.bavail;
    } catch {
      diskFree = 0;
    }

    const firstLine = (s: string | null): string => (s ? s.split('\n')[0] : '');
    return {
      ffmpegVersion: firstLine(ffmpegOut),
      ffprobeVersion: firstLine(ffprobeOut),
      diskFree,
      ram: os.totalmem(),
      nodeVersion: process.version,
      appVersion: APP_VERSION,
      ytdlpPath,
      whisperBin,
      whisperModel,
      ollamaVersion: ollama.version,
    };
  },
};

export { asCuttikoError };
