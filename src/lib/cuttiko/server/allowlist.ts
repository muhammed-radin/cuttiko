/**
 * Media allowlist: the ONLY source of truth mapping opaque media ids to
 * absolute file paths (cuttiko:// protocol adaptation). The /api/media/[id]
 * route serves exactly these paths and nothing else.
 *
 * The in-memory registry is globalThis-backed (Next.js dev compiles each
 * route in its own bundle, so module-level maps are NOT shared across
 * routes). As a second safety net, clip-derived ids (c_/s_/t_ prefixed)
 * fall back to the persisted Clip rows, so previews keep working after a
 * server restart.
 *
 * Exports: registerMedia, resolveMedia, clearJobMedia, allowlistSize.
 */

import fs from 'fs';
import path from 'path';
import { db } from '@/lib/db';
import { logger } from './logger';

/** id → absolute path (globalThis-backed). */
const g = globalThis as unknown as { __cuttikoMedia?: Map<string, string> };
const registry = g.__cuttikoMedia ?? (g.__cuttikoMedia = new Map<string, string>());

/** Media id counter for deterministic unique ids within a process. */
let counter = 0;

/**
 * Register a file under a media id (or reuse the provided id).
 *
 * @param absPath Absolute file path (should exist).
 * @param fixedId When provided, registers under exactly this id (clip ids).
 * @returns The media id.
 */
export function registerMedia(absPath: string, fixedId?: string): string {
  const id = fixedId ?? `m_${Date.now().toString(36)}_${(counter += 1).toString(36)}`;
  registry.set(id, path.resolve(absPath));
  return id;
}

/** Verify a candidate path is an existing regular file. */
function statFile(p: string): string | null {
  try {
    return fs.statSync(p).isFile() ? p : null;
  } catch {
    return null;
  }
}

/**
 * DB fallback for clip-derived media ids (survives server restarts):
 *   c_<jobId>_<idx>  → clip video (filePath)
 *   s_<clipId>       → clip SRT (srtPath)
 *   t_<clipId>       → clip thumbnail (thumbPath)
 *
 * @param id Media id.
 * @returns Absolute path or null.
 */
async function resolveFromDb(id: string): Promise<string | null> {
  try {
    if (id.startsWith('s_') || id.startsWith('t_')) {
      const clipId = id.slice(2);
      const clip = await db.clip.findUnique({ where: { id: clipId } });
      if (!clip) return null;
      const p = id.startsWith('s_') ? clip.srtPath : clip.thumbPath;
      if (!p) return null;
      return statFile(p);
    }
    if (id.startsWith('c_')) {
      const clip = await db.clip.findUnique({ where: { id } });
      if (!clip) return null;
      return statFile(clip.filePath);
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolve a media id to an absolute path, verifying the file exists.
 * Tries the in-memory registry first, then the DB fallback for clip ids.
 *
 * @param id Media id from the URL.
 * @returns Absolute path or null (unknown id / file vanished).
 */
export async function resolveMedia(id: string): Promise<string | null> {
  const p = registry.get(id);
  if (p) {
    const ok = statFile(p);
    if (ok) return ok;
    logger.warn('media: allowlisted file vanished', { id, path: p });
    return null;
  }
  const fromDb = await resolveFromDb(id);
  if (fromDb) {
    // Cache the recovered registration for subsequent range requests.
    registry.set(id, fromDb);
    return fromDb;
  }
  return null;
}

/**
 * Remove all media registrations belonging to a job (prefix-scoped).
 *
 * @param jobIdPrefix Prefix matched against ids (clip ids start with `c_<jobId>`).
 */
export function clearJobMedia(jobIdPrefix: string): void {
  for (const id of Array.from(registry.keys())) {
    if (id.includes(jobIdPrefix)) registry.delete(id);
  }
}

/**
 * Current allowlist size (for diagnostics).
 *
 * @returns Number of registered media ids.
 */
export function allowlistSize(): number {
  return registry.size;
}
