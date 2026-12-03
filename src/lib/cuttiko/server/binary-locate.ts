/**
 * Central binary locator used by every media/yt-dlp invocation.
 *
 * Resolution order (first hit wins):
 *   1. user-configured absolute path (Settings → manual setup)
 *   2. `.cuttiko/bin/` (installed via Cuttiko's in-app installer)
 *   3. PATH (`which <name>`)
 *   4. a small list of common fallback locations
 *
 * Results are cached for 30 s so per-chunk pipeline calls stay cheap;
 * `invalidateBinaryCache()` runs after installs and settings changes.
 *
 * Exports: resolveMediaBinary, invalidateBinaryCache, locateTool.
 */

import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { BIN_DIR } from '../shared/constants';

/** Tools resolvable through this module. */
export type ToolName = 'ffmpeg' | 'ffprobe' | 'yt-dlp';

const CACHE_TTL_MS = 30_000;
const g = globalThis as unknown as { __cuttikoBinCache?: Map<string, { path: string | null; at: number }> };
if (!g.__cuttikoBinCache) g.__cuttikoBinCache = new Map();
const cache = g.__cuttikoBinCache;

/** Fallback locations beyond PATH (platform-aware). */
function fallbackDirs(): string[] {
  const dirs = ['/usr/local/bin', '/usr/bin', '/opt/homebrew/bin', '/home/linuxbrew/.linuxbrew/bin'];
  const home = process.env.HOME ?? process.env.USERPROFILE ?? '';
  if (home) {
    dirs.push(path.join(home, '.local', 'bin'));
    if (process.platform === 'linux') dirs.push(path.join(home, '.venv', 'bin'));
  }
  return dirs;
}

/** Whether the path exists, is a file, and (on POSIX) is executable. */
function usable(p: string): boolean {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** `which <name>` via spawn; null when missing. */
function which(name: string, timeoutMs = 5000): Promise<string | null> {
  const finder = process.platform === 'win32' ? 'where' : 'which';
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(finder, [name], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      resolve(null);
      return;
    }
    let out = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve(null);
    }, timeoutMs);
    child.stdout?.on('data', (d: Buffer) => {
      out += d.toString('utf8');
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const first = out.split('\n')[0]?.trim();
      resolve(code === 0 && first ? first : null);
    });
  });
}

/**
 * Locate a tool binary (uncached core).
 *
 * @param name Tool name.
 * @param configured Absolute path from settings ('' = auto).
 * @returns Absolute path or null.
 */
async function locateUncached(name: ToolName, configured: string): Promise<string | null> {
  const exeSuffix = process.platform === 'win32' ? '.exe' : '';

  const candidates: string[] = [];
  if (configured.length > 0) candidates.push(configured);
  candidates.push(path.join(BIN_DIR, name + exeSuffix));

  const viaWhich = await which(name + exeSuffix);
  if (viaWhich) candidates.push(viaWhich);
  if (exeSuffix === '') {
    const viaWhichPlain = await which(name);
    if (viaWhichPlain && viaWhichPlain !== viaWhich) candidates.push(viaWhichPlain);
  }
  for (const dir of fallbackDirs()) candidates.push(path.join(/*turbopackIgnore: true*/ dir, name + exeSuffix));

  for (const c of candidates) {
    if (c.length > 0 && usable(c)) return c;
  }
  return null;
}

/**
 * Locate a tool binary with a 30 s cache. Settings path wins over the
 * Cuttiko install dir which wins over PATH.
 *
 * @param name Tool name.
 * @param configured Absolute path from settings ('' = auto).
 * @returns Absolute path or null.
 */
export async function resolveMediaBinary(name: ToolName, configured = ''): Promise<string | null> {
  const key = `${name}:${configured}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.path;
  const found = await locateUncached(name, configured);
  cache.set(key, { path: found, at: Date.now() });
  return found;
}

/**
 * Locate any arbitrary binary name (non-cached convenience, used by
 * diagnostics and probes).
 *
 * @param name Binary name.
 * @param configured Absolute path from settings ('' = auto).
 * @returns Absolute path or null.
 */
export async function locateTool(name: string, configured = ''): Promise<string | null> {
  if (name === 'ffmpeg' || name === 'ffprobe' || name === 'yt-dlp') {
    return resolveMediaBinary(name, configured);
  }
  return locateUncached(name as ToolName, configured);
}

/** Drop the resolver cache (after installs / settings changes). */
export function invalidateBinaryCache(): void {
  cache.clear();
}
