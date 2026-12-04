/**
 * Cuttiko shared domain types.
 *
 * Single source of truth for domain shapes used by BOTH the backend services
 * (API routes / services) and the frontend (stores / hooks / screens).
 *
 * Exports: Source, VideoMeta, ClipSettings, TranscriptSegment, Transcript,
 * RawClipSegment, Clip, Phase, PHASE_ORDER, JobProgress, JobComplete, JobError,
 * ExportOptions, ExportResult, EngineStatus, CapabilityInfo, ModelDownloadProgress,
 * PersistedSettings, SystemInfo, JobSnapshot, SourceInspectResult, YoutubeInspectResult,
 * TrimRequest, ApiError.
 */

/** Video quality tier requested for a YouTube download. */
export type YtQuality = 'best' | '2160' | '1440' | '1080' | '720' | '480' | '360';

/** Audio container preference for a YouTube download. */
export type YtAudio = 'best' | 'm4a' | 'opus';

/** Where the video came from. */
export type Source =
  | { type: 'youtube'; url: string; quality?: YtQuality; audio?: YtAudio }
  | { type: 'local'; uploadId: string; fileName: string; meta?: VideoMeta };

import type { ErrorCode } from './errors';

/** Video/audio container info derived from yt-dlp JSON or ffprobe. */
export interface VideoMeta {
  /** Display title (video title for YT, filename without ext for local). */
  title: string;
  /** Total duration in seconds. */
  duration: number;
  /** Video width in pixels (0 when unknown). */
  width: number;
  /** Video height in pixels (0 when unknown). */
  height: number;
  /** Duration formatted "MM:SS" or "HH:MM:SS" (precomputed for UI). */
  durationLabel: string;
  /** File size in bytes if known (YT: from yt-dlp; local: fs.stat). */
  sizeBytes?: number;
  /** Thumbnail URL for display (YT remote url or /api/media/... local frame). */
  thumbnail?: string;
  /** YouTube channel name (YT only). */
  channel?: string;
  /** Whether the source file has a readable video stream. */
  hasVideo: boolean;
  /** Whether the source has an audio stream. */
  hasAudio: boolean;
}

/** User-adjustable clip settings. */
export interface ClipSettings {
  /** Max clips to produce, 1-20. */
  maxClips: number;
  /** Minimum clip duration in seconds. */
  minDuration: number;
  /** Maximum clip duration in seconds. */
  maxDuration: number;
  /** Quality tier forwarded to the transcription + analysis engines. */
  qualityMode: 'fast' | 'balanced' | 'hq';
}

/** One transcript segment from the ASR engine. */
export interface TranscriptSegment {
  /** Start time in seconds (float). */
  start: number;
  /** End time in seconds (float). */
  end: number;
  /** Transcribed text. */
  text: string;
}

/** Full transcription output. */
export interface Transcript {
  /** Language code ('en', 'auto', etc.). */
  language: string;
  /** Segments ordered by start time. */
  segments: TranscriptSegment[];
  /** Wall-clock time taken by the transcription engine, ms. */
  elapsedMs: number;
}

/** A candidate clip returned by the LLM, pre-validation. */
export interface RawClipSegment {
  start: number;
  end: number;
  title: string;
  reason: string;
  score: number;
}

/** A validated, materialized clip ready for preview/export. */
export interface Clip {
  /** Stable id. */
  id: string;
  /** Server-side absolute path of the rendered MP4. */
  filePath: string;
  /** Preview URL served through the allowlisted media route. */
  previewUrl: string;
  /** User-facing title from LLM. */
  title: string;
  /** Why the LLM chose it. */
  reason: string;
  /** Start time in source video, seconds. */
  start: number;
  /** End time in source video, seconds. */
  end: number;
  /** Duration = end - start. */
  duration: number;
  /** LLM confidence score 0-1. */
  score: number;
  /** Server-side path of the clip-relative SRT file (always generated). */
  srtPath: string;
  /** Media id for downloading the SRT. */
  srtId: string;
  /** Media id of the thumbnail frame (empty when unavailable). */
  thumbId: string;
}

/** Progress phases, in execution order. */
export type Phase =
  | 'validate'
  | 'metadata'
  | 'download'
  | 'extract'
  | 'transcribe'
  | 'analyze'
  | 'cut'
  | 'finalize';

/** Canonical phase order used by the processing stepper. */
export const PHASE_ORDER: readonly Phase[] = [
  'validate',
  'metadata',
  'download',
  'extract',
  'transcribe',
  'analyze',
  'cut',
  'finalize',
] as const;

/** Progress event pushed to the renderer over the event socket. */
export interface JobProgress {
  jobId: string;
  phase: Phase;
  /** 0-100 overall progress. */
  percent: number;
  /** Phase-local 0-100 progress, if available. */
  phasePercent?: number;
  /** Short status text ("Downloading 42%", "Transcribing segment 12/48"). */
  detail: string;
  /** Resolved runtime info ("ffmpeg · cloud ASR · cloud LLM"). */
  runtimeLabel?: string;
  /** Elapsed since job start, ms. */
  elapsedMs: number;
}

/** Completion event pushed to the renderer over the event socket. */
export interface JobComplete {
  jobId: string;
  clips: Clip[];
  meta: VideoMeta;
  transcript: Transcript;
}

/** Error event pushed to the renderer over the event socket. */
export interface JobError {
  jobId: string;
  phase: Phase;
  code: ErrorCode;
  message: string;
  /** Additional debug info — shown in log panel. */
  debug?: string;
}

/** Export options for a clip. */
export interface ExportOptions {
  /** Output aspect ratio. */
  aspect: 'original' | 'vertical';
  /** Caption handling. */
  captions: 'none' | 'srt' | 'burned' | 'both';
  /** Target resolution cap (height). */
  maxHeight: 480 | 720 | 1080 | 2160;
  /** Server-side destination folder (informational in the web build). */
  outputDir: string;
}

/** Result of an export operation. */
export interface ExportResult {
  clipId: string;
  /** Media id for downloading the exported video. */
  videoId: string;
  /** Media id for downloading the sidecar SRT (when requested). */
  srtId?: string;
  /** Browser download URL for the exported video. */
  downloadUrl: string;
  /** Output file name. */
  fileName: string;
}

/**
 * Engine configuration persisted in settings. Everything is LOCAL — the
 * pipeline talks to a local Ollama server and a local whisper.cpp binary.
 * There is no cloud fallback.
 */
export interface EngineConfig {
  /** Base URL of the local Ollama server (default http://127.0.0.1:11434). */
  ollamaUrl: string;
  /** Ollama model tag used for highlight analysis ('' = auto-pick first installed). */
  ollamaModel: string;
  /** Absolute path to the whisper.cpp binary ('' = auto-discover on PATH). */
  whisperBin: string;
  /** Absolute path to a ggml whisper model (.bin) ('' = auto-discover). */
  whisperModel: string;
  /** Absolute path to a custom ffmpeg binary ('' = auto-discover). */
  ffmpegPath: string;
  /** Absolute path to a custom yt-dlp binary ('' = auto-discover). */
  ytdlpPath: string;
  /** Deterministic offline demo pipeline — no engines required. */
  demoMode: boolean;
}

/** Live engine availability probed on the local machine. */
export interface EngineStatus {
  /** whisper.cpp binary + model found. */
  transcribe: boolean;
  /** Local Ollama server reachable and a model is available. */
  llm: boolean;
  /** ffmpeg/ffprobe binaries present. */
  media: boolean;
  /** yt-dlp present (needed only for YouTube URLs). */
  download: boolean;
  /** Aggregate readiness (ignores demoMode). */
  ready: boolean;
  /** Whether the demo pipeline is currently enabled. */
  demoMode: boolean;
  /** Human-readable detail line per engine. */
  details: { transcribe: string; llm: string; media: string; download: string };
  /** ISO timestamp of last probe. */
  checkedAt: string;
}

/** A capability entry rendered as a model-like card (models section adaptation). */
export interface CapabilityInfo {
  /** Logical provider id. */
  provider: 'transcribe' | 'llm' | 'media' | 'download';
  /** Display name. */
  name: string;
  /** Whether the capability is available right now. */
  installed: boolean;
  /** Where it runs (always 'local' in Cuttiko). */
  source: string;
  /** Human description. */
  detail: string;
}

/** Progress event for capability checks (kept for §5 parity). */
export interface ModelDownloadProgress {
  provider: 'transcribe' | 'llm' | 'media';
  name: string;
  bytesReceived: number;
  totalBytes: number | null;
  percent: number | null;
  done: boolean;
  error?: string;
}

/** One installed Ollama model (from `GET /api/tags`). */
export interface OllamaModelInfo {
  name: string;
  sizeBytes: number;
}

/** Result of GET /api/models/list — local engine inventory. */
export interface ModelsListResult {
  ollama: {
    url: string;
    reachable: boolean;
    models: OllamaModelInfo[];
    error: string | null;
  };
  whisper: {
    bin: string | null;
    model: string | null;
    models: string[];
  };
}

/** Everything persisted in the Setting table (electron-store schema). */
export interface PersistedSettings {
  clipSettings: ClipSettings;
  exportDefaults: ExportOptions;
  engines: EngineConfig;
  theme: 'dark' | 'light' | 'system';
  reduceMotion: boolean;
  onboarded: boolean;
}

/** Combined settings payload returned by GET /api/settings. */
export type AppSettings = PersistedSettings;

/** System info for the Detect step and Settings > Diagnostics. */
export interface SystemInfo {
  /** ffmpeg/ffprobe versions (empty when missing). */
  ffmpegVersion: string;
  ffprobeVersion: string;
  /** Free disk space in bytes for the workspace volume. */
  diskFree: number;
  /** Total RAM in bytes. */
  ram: number;
  /** Node.js version. */
  nodeVersion: string;
  /** App version string. */
  appVersion: string;
  /** yt-dlp path when installed. */
  ytdlpPath: string | null;
  /** Resolved whisper.cpp binary path when found. */
  whisperBin: string | null;
  /** Resolved ggml whisper model path when found. */
  whisperModel: string | null;
  /** Ollama server version string when reachable. */
  ollamaVersion: string | null;
}

/** Current job snapshot returned by GET /api/job/[jobId] and /api/job/latest. */
export interface JobSnapshot {
  jobId: string;
  status: 'running' | 'complete' | 'error' | 'cancelled' | 'interrupted';
  phase: Phase;
  percent: number;
  phasePercent: number | null;
  detail: string;
  runtimeLabel: string;
  elapsedMs: number;
  sourceType: 'youtube' | 'local';
  title: string;
  meta: VideoMeta | null;
  clips: Clip[];
  transcript: Transcript | null;
  error: JobError | null;
  logs: string[];
}

/** Result of local source validation. */
export type SourceInspectResult =
  | { valid: true; meta: VideoMeta; uploadId: string }
  | { valid: false; code: ErrorCode; message: string };

/** Result of YouTube URL inspection (metadata only, no download). */
export type YoutubeInspectResult =
  | { valid: true; meta: VideoMeta; url: string }
  | { valid: false; code: ErrorCode; message: string; debug?: string };

/** Trim update for an existing clip (clip:retrim). */
export interface TrimRequest {
  clipId: string;
  start: number;
  end: number;
}

/** Simple typed API error envelope used by every REST route. */
export interface ApiError {
  code: ErrorCode;
  message: string;
  debug?: string;
}
