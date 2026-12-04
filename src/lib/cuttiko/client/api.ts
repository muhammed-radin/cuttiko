/**
 * Client-side API layer: thin, typed wrappers around every Cuttiko REST
 * endpoint (the web analogue of the preload bridge `window.cuttiko`).
 * Uniform error surfacing via ApiRequestError.
 *
 * Exports: cuttikoApi, ApiRequestError.
 */

import type {
  AppSettings,
  Clip,
  CapabilityInfo,
  ClipSettings,
  EngineStatus,
  ExportOptions,
  ExportResult,
  JobSnapshot,
  ModelsListResult,
  Source,
  SourceInspectResult,
  SystemInfo,
  YoutubeInspectResult,
} from '../shared/types';
import type { InstallTarget, InstallTaskState, SetupStatus } from '../shared/installer';

/** Shape of a thrown API failure. */
export class ApiRequestError extends Error {
  readonly code: string;
  readonly debug?: string;

  /**
   * @param code Error code from the §15 table.
   * @param message Friendly message.
   * @param debug Optional debug payload.
   */
  constructor(code: string, message: string, debug?: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.code = code;
    this.debug = debug;
  }
}

/**
 * Perform a JSON request, converting non-2xx responses into ApiRequestError.
 *
 * @param url Endpoint path (relative).
 * @param init Fetch init.
 * @returns Parsed JSON body.
 */
async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const err = (body ?? {}) as { code?: string; message?: string; debug?: string };
    throw new ApiRequestError(err.code ?? 'E_UNKNOWN', err.message ?? `Request failed (${res.status})`, err.debug);
  }
  return body as T;
}

/** API facade used by stores/hooks. */
export const cuttikoApi = {
  /** ── Job lifecycle */

  /**
   * Start a clipping job.
   *
   * @param source Source descriptor.
   * @param settings Clip settings.
   * @returns The new jobId.
   */
  async startClip(source: Source, settings: ClipSettings): Promise<{ jobId: string }> {
    return requestJson('/api/clip/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source, settings }),
    });
  },

  /**
   * Cancel a running job.
   *
   * @param jobId Job id.
   */
  async cancelJob(jobId: string): Promise<void> {
    await requestJson('/api/clip/cancel', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jobId }),
    });
  },

  /**
   * Re-cut an existing clip to new bounds.
   *
   * @param clipId Clip id.
   * @param start New start (s).
   * @param end New end (s).
   * @returns Updated clip.
   */
  async retrim(clipId: string, start: number, end: number): Promise<{ clip: Clip }> {
    return requestJson('/api/clip/retrim', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clipId, start, end }),
    });
  },

  /**
   * Fetch a job snapshot.
   *
   * @param jobId Job id.
   * @returns Snapshot.
   */
  async getJob(jobId: string): Promise<JobSnapshot> {
    return requestJson(`/api/job/${jobId}`);
  },

  /**
   * Fetch the most recent job snapshot (null when none).
   *
   * @returns Snapshot or null.
   */
  async getLatestJob(): Promise<JobSnapshot | null> {
    const body = await requestJson<{ snapshot: JobSnapshot | null }>('/api/job/latest');
    return body.snapshot;
  },

  /**
   * Dismiss a finished job (cleanup + delete).
   *
   * @param jobId Job id.
   */
  async dismissJob(jobId: string): Promise<void> {
    await requestJson('/api/job/dismiss', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jobId }),
    });
  },

  /**
   * Safely resume an interrupted (or failed) job from its last checkpoint.
   *
   * @param jobId Job id.
   */
  async resumeJob(jobId: string): Promise<{ jobId: string }> {
    return requestJson('/api/job/resume', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jobId }),
    });
  },

  /** ── Export */

  /**
   * Export one clip.
   *
   * @param clipId Clip id.
   * @param options Export options.
   * @returns Export result with download URL.
   */
  async exportOne(clipId: string, options: ExportOptions): Promise<ExportResult> {
    return requestJson('/api/export/one', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clipId, options }),
    });
  },

  /**
   * Export all clips of a job.
   *
   * @param jobId Job id.
   * @param options Export options.
   * @returns Export results in clip order.
   */
  async exportAll(jobId: string, options: ExportOptions): Promise<ExportResult[]> {
    return requestJson('/api/export/all', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jobId, options }),
    });
  },

  /** ── Source */

  /**
   * Upload a local video file (streamed to the server).
   *
   * @param file File object from the drop zone / picker.
   * @returns Upload descriptor.
   */
  async uploadVideo(file: File): Promise<{ uploadId: string; fileName: string; sizeBytes: number }> {
    const res = await fetch(`/api/source/upload?name=${encodeURIComponent(file.name)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
      body: file,
    });
    const body = (await res.json()) as { uploadId?: string; fileName?: string; sizeBytes?: number; code?: string; message?: string };
    if (!res.ok || !body.uploadId) {
      throw new ApiRequestError(body.code ?? 'E_UPLOAD_FAILED', body.message ?? 'Upload failed');
    }
    return { uploadId: body.uploadId, fileName: body.fileName ?? file.name, sizeBytes: body.sizeBytes ?? 0 };
  },

  /**
   * Validate an uploaded file (ffprobe).
   *
   * @param uploadId Upload id.
   * @param fileName Original file name.
   * @returns Inspect result.
   */
  async inspectLocal(uploadId: string, fileName: string): Promise<SourceInspectResult> {
    return requestJson('/api/source/inspect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ uploadId, fileName }),
    });
  },

  /**
   * Validate a YouTube URL (yt-dlp metadata only).
   *
   * @param url Watch URL.
   * @returns Inspect result.
   */
  async inspectYoutube(url: string): Promise<YoutubeInspectResult> {
    return requestJson('/api/source/inspect-youtube', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url }),
    });
  },

  /** ── Settings */

  /**
   * Load persisted settings.
   *
   * @returns App settings.
   */
  async getSettings(): Promise<AppSettings> {
    return requestJson('/api/settings');
  },

  /**
   * Update persisted settings.
   *
   * @param patch Partial settings.
   * @returns New settings.
   */
  async updateSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
    return requestJson('/api/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    });
  },

  /** ── Engines / capabilities / system */

  /**
   * Engine status (cached, cheap).
   *
   * @returns EngineStatus.
   */
  async engineStatus(): Promise<EngineStatus> {
    return requestJson('/api/engine/status');
  },

  /**
   * Deep engine check (live LLM probe).
   *
   * @returns EngineStatus.
   */
  async checkEngines(): Promise<EngineStatus> {
    return requestJson('/api/models/check', { method: 'POST' });
  },

  /**
   * Capability cards + local model inventory for the Engines section.
   *
   * @returns Capabilities, engine status and installed models.
   */
  async listCapabilities(): Promise<{ capabilities: CapabilityInfo[]; status: EngineStatus; models: ModelsListResult }> {
    return requestJson('/api/models/list');
  },

  /**
   * System info.
   *
   * @returns SystemInfo.
   */
  async systemInfo(): Promise<SystemInfo> {
    return requestJson('/api/system/info');
  },

  /** ── Engine installer ("Install via Cuttiko") */

  /**
   * Granular per-engine probe for the Setup page.
   *
   * @returns SetupStatus.
   */
  async setupStatus(): Promise<SetupStatus> {
    return requestJson('/api/engine/setup-status');
  },

  /**
   * Start an in-app installation task.
   *
   * @param target Install target.
   * @param options Target-specific options (whisper model file / Ollama tag).
   * @returns The initial task state.
   */
  async installStart(
    target: InstallTarget,
    options: { whisperModelFile?: string; ollamaModelTag?: string } = {},
  ): Promise<{ task: InstallTaskState }> {
    return requestJson('/api/engine/install', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ target, options }),
    });
  },

  /**
   * Cancel the running installation.
   *
   * @returns Latest task state.
   */
  async installCancel(): Promise<{ task: InstallTaskState | null }> {
    return requestJson('/api/engine/install/cancel', { method: 'POST' });
  },

  /**
   * Fetch the current install task snapshot.
   *
   * @returns Task or null.
   */
  async installStatus(): Promise<{ task: InstallTaskState | null }> {
    return requestJson('/api/engine/install');
  },

  /**
   * Start/stop the managed local Ollama server.
   *
   * @param action 'start' | 'stop'.
   * @returns Running state after the action.
   */
  async ollamaManage(action: 'start' | 'stop'): Promise<{ running: boolean; pid?: number | null }> {
    return requestJson('/api/ollama/manage', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action }),
    });
  },
};
