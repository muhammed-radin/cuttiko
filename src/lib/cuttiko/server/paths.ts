/**
 * Filesystem layout helpers for the Cuttiko workspace.
 * Guarantees all required directories exist before use.
 *
 * Exports: ensureWorkspace, jobDir, uploadsPathFor, safeRemove.
 */

import fs from 'fs';
import path from 'path';
import { JOBS_DIR, UPLOADS_DIR, EXPORTS_DIR, WORKSPACE_DIR } from '../shared/constants';

/**
 * Create the workspace directory tree if missing. Safe to call repeatedly.
 */
export function ensureWorkspace(): void {
  for (const dir of [WORKSPACE_DIR, UPLOADS_DIR, JOBS_DIR, EXPORTS_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/**
 * Resolve (and create) the per-job temp directory.
 *
 * @param jobId Job identifier.
 * @returns Absolute path to `.cuttiko/jobs/<jobId>/`.
 */
export function jobDir(jobId: string): string {
  const dir = path.join(JOBS_DIR, jobId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Absolute path for an uploaded file.
 *
 * @param uploadId Upload identifier (sanitized file id, no extension tricks).
 * @param originalName Original file name (extension preserved).
 * @returns Absolute path inside the uploads dir.
 */
export function uploadsPathFor(uploadId: string, originalName: string): string {
  const ext = path.extname(originalName).toLowerCase() || '.mp4';
  return path.join(/*turbopackIgnore: true*/ UPLOADS_DIR, `${uploadId}${ext}`);
}

/**
 * Recursively remove a file or directory, ignoring "does not exist".
 *
 * @param target Path to remove.
 */
export async function safeRemove(target: string): Promise<void> {
  try {
    await fs.promises.rm(target, { recursive: true, force: true });
  } catch {
    // Intentionally ignored: removal is best-effort cleanup.
  }
}
