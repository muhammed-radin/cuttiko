/**
 * Cuttiko runtime constants: app identity, filesystem layout, spawn timeouts.
 *
 * Exports: APP_NAME, APP_VERSION, WORKSPACE_DIR, UPLOADS_DIR, JOBS_DIR,
 * EXPORTS_DIR, MAX_UPLOAD_BYTES, ALLOWED_VIDEO_EXTENSIONS, SPAWN_TIMEOUT_MS,
 * EVENT_NAMES, PHASE_WEIGHTS.
 */

import path from 'path';

/** Application display name. */
export const APP_NAME = 'Cuttiko';

/** Application version string (surfaced in Settings → Diagnostics). */
export const APP_VERSION = '1.0.0';

/**
 * Root workspace for all Cuttiko media state (temp + exports).
 *
 * Defaults to `<project>/.cuttiko`. Inside the packaged Electron desktop
 * shell the install directory is read-only, so the shell sets
 * CUTTIKO_DATA_DIR and all state lives in the OS user-data directory.
 */
const DATA_ROOT =
  process.env.CUTTIKO_DATA_DIR && process.env.CUTTIKO_DATA_DIR.length > 0
    ? process.env.CUTTIKO_DATA_DIR
    : process.cwd();

export const WORKSPACE_DIR = path.join(DATA_ROOT, '.cuttiko');

/** Uploaded source videos land here, keyed by uploadId. */
export const UPLOADS_DIR = path.join(WORKSPACE_DIR, 'uploads');

/** Per-job temp directories: `.cuttiko/jobs/<jobId>/`. */
export const JOBS_DIR = path.join(WORKSPACE_DIR, 'jobs');

/** Final export outputs: `.cuttiko/exports/`. */
export const EXPORTS_DIR = path.join(WORKSPACE_DIR, 'exports');

/** Local ggml whisper models live here: `.cuttiko/models/*.bin`. */
export const MODELS_DIR = path.join(WORKSPACE_DIR, 'models');

/** Engine binaries installed via Cuttiko live here: `.cuttiko/bin/`. */
export const BIN_DIR = path.join(WORKSPACE_DIR, 'bin');

/** Managed Ollama model store: `.cuttiko/models/ollama/`. */
export const OLLAMA_MODELS_DIR = path.join(MODELS_DIR, 'ollama');

/** Staging area for installer downloads before extraction. */
export const INSTALL_STAGING_DIR = path.join(WORKSPACE_DIR, 'staging');

/** Hard cap for local file uploads (2 GiB). */
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;

/** File extensions accepted by the drop zone and upload route. */
export const ALLOWED_VIDEO_EXTENSIONS = ['.mp4', '.mkv', '.webm', '.mov', '.m4v', '.avi'] as const;

/** Generic timeout for one-shot binary spawns (probe, thumbnail, version). */
export const SPAWN_TIMEOUT_MS = 30_000;

/** Event names pushed by the backend to the renderer over SSE. */
export const EVENT_NAMES = {
  jobProgress: 'clip:progress',
  jobComplete: 'clip:complete',
  jobError: 'clip:error',
  jobLog: 'clip:log',
  engineStatus: 'engine:status',
  exportProgress: 'export:progress',
  installProgress: 'engine:install',
} as const;

/**
 * Relative weight of each phase in the overall 0-100 job progress bar.
 * Sum = 100.
 */
export const PHASE_WEIGHTS: Record<string, number> = {
  validate: 2,
  metadata: 3,
  download: 20,
  extract: 8,
  transcribe: 32,
  analyze: 15,
  cut: 15,
  finalize: 5,
};
