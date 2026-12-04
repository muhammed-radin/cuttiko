/**
 * Central Cuttiko error codes (PROMPT §15) + friendly messages.
 *
 * Exports: ErrorCode, ERROR_MESSAGES, CuttikoError, toJobError.
 */

/** Every user-visible error carries one of these codes. */
export type ErrorCode =
  // Source
  | 'E_FILE_NOT_FOUND'
  | 'E_FILE_UNREADABLE'
  | 'E_FILE_EMPTY'
  | 'E_NO_VIDEO_STREAM'
  | 'E_NO_AUDIO_STREAM'
  | 'E_UNSUPPORTED_FORMAT'
  | 'E_FILE_REMOVED_MIDJOB'
  | 'E_UPLOAD_FAILED'
  // YouTube
  | 'E_YT_PRIVATE'
  | 'E_YT_AGERESTRICTED'
  | 'E_YT_GEOBLOCKED'
  | 'E_YT_UNAVAILABLE'
  | 'E_YT_NETWORK'
  // Binaries
  | 'E_BIN_MISSING'
  // Media
  | 'E_FFMPEG_FAILED'
  | 'E_DISK_FULL'
  // Transcription
  | 'E_MODEL_MISSING'
  | 'E_WHISPER_FAILED'
  // LLM
  | 'E_OLLAMA_OFFLINE'
  | 'E_OLLAMA_NO_MODEL'
  | 'E_OLLAMA_OOM'
  | 'E_OLLAMA_BAD_JSON'
  | 'E_NO_CLIPS_FOUND'
  // Job
  | 'E_JOB_IN_PROGRESS'
  | 'E_JOB_INTERRUPTED'
  | 'E_JOB_NOT_RESUMABLE'
  | 'E_CANCELLED'
  | 'E_INVALID_PAYLOAD'
  | 'E_INVALID_SETTINGS'
  // Installer
  | 'E_INSTALL_FAILED'
  | 'E_DOWNLOAD_FAILED'
  | 'E_EXTRACT_FAILED'
  | 'E_INSTALL_UNSUPPORTED'
  | 'E_INSTALL_BUSY'
  // System
  | 'E_NO_GPU_BUT_GPU_REQUESTED'
  | 'E_UNKNOWN';

/** Friendly, actionable message per code. Shown in toasts and error cards. */
export const ERROR_MESSAGES: Record<ErrorCode, string> = {
  E_FILE_NOT_FOUND: 'File not found — was it moved or is the drive disconnected?',
  E_FILE_UNREADABLE: "Can't read this file — check permissions.",
  E_FILE_EMPTY: 'The file is empty.',
  E_NO_VIDEO_STREAM: 'This file has no readable video stream.',
  E_NO_AUDIO_STREAM: 'This video has no audio track, so there is nothing to transcribe.',
  E_UNSUPPORTED_FORMAT: 'This file format is not supported.',
  E_FILE_REMOVED_MIDJOB: 'The source file became unavailable mid-job.',
  E_UPLOAD_FAILED: 'Uploading the video failed. Try again.',
  E_YT_PRIVATE: 'This video is private.',
  E_YT_AGERESTRICTED: 'This video is age-restricted.',
  E_YT_GEOBLOCKED: 'This video is not available in your region.',
  E_YT_UNAVAILABLE: 'This YouTube video is unavailable. YouTube may be blocking downloads from this server — try a local file.',
  E_YT_NETWORK: 'Network error talking to YouTube.',
  E_BIN_MISSING: 'A required binary is missing on the server.',
  E_FFMPEG_FAILED: 'Media processing failed.',
  E_DISK_FULL: 'Not enough disk space.',
  E_MODEL_MISSING: 'The AI model is not available.',
  E_WHISPER_FAILED: 'Transcription failed.',
  E_OLLAMA_OFFLINE: 'The AI analysis engine is not reachable. Try again in Settings → Engines.',
  E_OLLAMA_NO_MODEL: 'The selected LLM model is not available.',
  E_OLLAMA_OOM: 'The LLM ran out of memory. Try a smaller quality mode.',
  E_OLLAMA_BAD_JSON: 'The LLM returned malformed output. Try again.',
  E_NO_CLIPS_FOUND: 'No qualifying clips were found. Try looser settings.',
  E_JOB_IN_PROGRESS: 'Another job is already running.',
  E_JOB_INTERRUPTED: 'The previous run was interrupted before it finished.',
  E_JOB_NOT_RESUMABLE: 'This job cannot be resumed — start a new clip instead.',
  E_CANCELLED: 'Cancelled.',
  E_INVALID_PAYLOAD: 'Internal error: invalid request.',
  E_INVALID_SETTINGS: 'Settings are invalid — check min/max durations.',
  E_NO_GPU_BUT_GPU_REQUESTED: 'No GPU detected — falling back to CPU.',
  E_INSTALL_FAILED: 'The installation failed. Check the details and try manual setup.',
  E_DOWNLOAD_FAILED: 'Downloading the engine failed — check your internet connection.',
  E_EXTRACT_FAILED: 'Extracting the downloaded archive failed.',
  E_INSTALL_UNSUPPORTED: 'Automatic installation is not available for this platform — use manual setup.',
  E_INSTALL_BUSY: 'Another installation is already running.',
  E_UNKNOWN: 'Something went wrong.',
};

/**
 * Error class carrying a stable machine code + optional debug payload.
 * Thrown everywhere in backend services; converted to `ApiError` / `JobError`
 * at the boundary.
 */
export class CuttikoError extends Error {
  readonly code: ErrorCode;
  readonly debug?: string;

  /**
   * @param code Machine-readable code from the central table.
   * @param debug Optional technical detail shown in the log panel only.
   * @param message Overrides the friendly message from the table when provided.
   */
  constructor(code: ErrorCode, debug?: string, message?: string) {
    super(message ?? ERROR_MESSAGES[code]);
    this.name = 'CuttikoError';
    this.code = code;
    this.debug = debug;
  }
}

/**
 * Convert any thrown value into a `CuttikoError`.
 *
 * @param e The thrown value (Error, CuttikoError, string, unknown).
 * @returns A `CuttikoError`; unknown values map to `E_UNKNOWN` with the
 * original message preserved as debug info.
 */
export function asCuttikoError(e: unknown): CuttikoError {
  if (e instanceof CuttikoError) return e;
  if (e instanceof Error) {
    return new CuttikoError('E_UNKNOWN', `${e.name}: ${e.message}`);
  }
  return new CuttikoError('E_UNKNOWN', String(e));
}

/**
 * Shape an arbitrary error into a `JobError` for the given phase.
 *
 * @param e Thrown value.
 * @param jobId Owning job id.
 * @param phase Phase during which the error occurred.
 * @returns A serializable `JobError` with code, friendly message and debug.
 */
export function toJobError(e: unknown, jobId: string, phase: import('./types').Phase): import('./types').JobError {
  const err = asCuttikoError(e);
  return {
    jobId,
    phase,
    code: err.code,
    message: err.message,
    ...(err.debug !== undefined ? { debug: err.debug } : {}),
  };
}
