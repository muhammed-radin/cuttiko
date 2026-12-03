/**
 * Engine installer contracts: install targets, the shared catalogs of
 * installable whisper.cpp / Ollama models, and the progress payload pushed
 * to the renderer over the event socket.
 *
 * Everything is LOCAL — downloads come from official upstream release
 * servers (GitHub releases / HuggingFace / ollama.com) and land inside the
 * Cuttiko workspace (`.cuttiko/bin`, `.cuttiko/models`). No cloud AI is
 * involved: these are binary/model distribution hosts only.
 *
 * Exports: InstallTarget, INSTALL_TARGETS, WhisperModelChoice,
 * WHISPER_MODEL_CHOICES, OllamaModelChoice, OLLAMA_MODEL_CHOICES,
 * InstallTaskState, SetupProbe, SetupStatus.
 */

/** Logical install target handled by the installer service. */
export type InstallTarget =
  | 'ffmpeg'
  | 'ytdlp'
  | 'whisper-bin'
  | 'whisper-model'
  | 'ollama-server'
  | 'ollama-model';

/** Ordered metadata for the setup page stepper. */
export interface InstallTargetMeta {
  target: InstallTarget;
  /** Stable step id for the UI. */
  id: string;
  /** Display name. */
  name: string;
  /** What this engine does in the pipeline. */
  role: string;
  /** Whether the pipeline can run without it. */
  required: boolean;
  /** True when "Install via Cuttiko" is implemented for at least one platform. */
  installable: boolean;
}

/** Ordered setup steps (renderer + server agree on this order). */
export const INSTALL_TARGETS: readonly InstallTargetMeta[] = [
  {
    target: 'ffmpeg',
    id: 'ffmpeg',
    name: 'FFmpeg',
    role: 'Reads, extracts audio from and cuts videos',
    required: true,
    installable: true,
  },
  {
    target: 'ytdlp',
    id: 'ytdlp',
    name: 'yt-dlp',
    role: 'Downloads YouTube videos (optional)',
    required: false,
    installable: true,
  },
  {
    target: 'whisper-bin',
    id: 'whisper-bin',
    name: 'whisper.cpp',
    role: 'Local speech-to-text engine',
    required: true,
    installable: true,
  },
  {
    target: 'whisper-model',
    id: 'whisper-model',
    name: 'Whisper model',
    role: 'ggml model file used by whisper.cpp',
    required: true,
    installable: true,
  },
  {
    target: 'ollama-server',
    id: 'ollama-server',
    name: 'Ollama',
    role: 'Local LLM server for highlight analysis',
    required: true,
    installable: true,
  },
  {
    target: 'ollama-model',
    id: 'ollama-model',
    name: 'Ollama model',
    role: 'Chat model that picks the highlight moments',
    required: true,
    installable: true,
  },
] as const;

/** One installable ggml whisper model. */
export interface WhisperModelChoice {
  /** File name inside .cuttiko/models (e.g. ggml-base.bin). */
  file: string;
  /** Human label. */
  label: string;
  /** Approximate download size. */
  sizeLabel: string;
  /** Approximate size in bytes (for disk checks). */
  bytes: number;
  /** Recommended default. */
  recommended: boolean;
  /** Quality tiers this model satisfies. */
  tiers: Array<'fast' | 'balanced' | 'hq'>;
}

/**
 * ggml models hosted by the whisper.cpp project on HuggingFace
 * (https://huggingface.co/ggerganov/whisper.cpp — official model repo).
 */
export const WHISPER_MODEL_CHOICES: readonly WhisperModelChoice[] = [
  {
    file: 'ggml-tiny.bin',
    label: 'Tiny',
    sizeLabel: '75 MB',
    bytes: 77_000_000,
    recommended: false,
    tiers: ['fast'],
  },
  {
    file: 'ggml-base.bin',
    label: 'Base',
    sizeLabel: '142 MB',
    bytes: 145_000_000,
    recommended: true,
    tiers: ['fast', 'balanced'],
  },
  {
    file: 'ggml-small.bin',
    label: 'Small',
    sizeLabel: '466 MB',
    bytes: 490_000_000,
    recommended: false,
    tiers: ['balanced', 'hq'],
  },
  {
    file: 'ggml-medium.bin',
    label: 'Medium',
    sizeLabel: '1.5 GB',
    bytes: 1_550_000_000,
    recommended: false,
    tiers: ['hq'],
  },
] as const;

/** Base URL template for whisper.cpp ggml models. */
export const WHISPER_MODEL_URL_TEMPLATE =
  'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/{file}?download=true';

/** Build the download URL for one whisper ggml model. */
export function whisperModelUrl(file: string): string {
  return WHISPER_MODEL_URL_TEMPLATE.replace('{file}', encodeURIComponent(file));
}

/** One installable Ollama chat model. */
export interface OllamaModelChoice {
  /** Model tag sent to `ollama pull` (e.g. "llama3.2:3b"). */
  tag: string;
  /** Human label. */
  label: string;
  /** Approximate download size. */
  sizeLabel: string;
  /** Approximate size in bytes. */
  bytes: number;
  /** Recommended default. */
  recommended: boolean;
  /** Short "good for" hint. */
  hint: string;
}

/**
 * Chat models offered by the in-app installer (pulled from ollama.com
 * registry via the LOCAL Ollama server's own API).
 */
export const OLLAMA_MODEL_CHOICES: readonly OllamaModelChoice[] = [
  {
    tag: 'qwen3:0.6b',
    label: 'Qwen3 0.6B',
    sizeLabel: '522 MB',
    bytes: 550_000_000,
    recommended: false,
    hint: 'Best for low-RAM machines',
  },
  {
    tag: 'llama3.2:3b',
    label: 'Llama 3.2 3B',
    sizeLabel: '2.0 GB',
    bytes: 2_100_000_000,
    recommended: true,
    hint: 'Great default — solid clip picks',
  },
  {
    tag: 'qwen3:1.7b',
    label: 'Qwen3 1.7B',
    sizeLabel: '1.4 GB',
    bytes: 1_500_000_000,
    recommended: false,
    hint: 'Stronger picks than 0.6B',
  },
  {
    tag: 'llama3.1:8b',
    label: 'Llama 3.1 8B',
    sizeLabel: '4.9 GB',
    bytes: 5_100_000_000,
    recommended: false,
    hint: 'Highest quality — needs 8 GB+ RAM',
  },
  {
    tag: 'gemma3:4b',
    label: 'Gemma 3 4B',
    sizeLabel: '3.3 GB',
    bytes: 3_400_000_000,
    recommended: false,
    hint: 'Balanced quality and speed',
  },
] as const;

/** Live state of one installer task. */
export interface InstallTaskState {
  target: InstallTarget;
  /** idle | running | done | error | cancelled. */
  status: 'idle' | 'running' | 'done' | 'error' | 'cancelled';
  /** 0-100 when computable, null when unknown (e.g. extracting). */
  percent: number | null;
  /** Short human status line. */
  detail: string;
  /** Bytes downloaded so far (downloads only). */
  receivedBytes: number;
  /** Total bytes when the server reports it. */
  totalBytes: number | null;
  /** ISO timestamp of the last state change. */
  updatedAt: string;
  /** Error code-ish text when status = error. */
  error?: string;
  /** Where the artifact was placed (done state). */
  resultPath?: string;
}

/**
 * Granular per-engine probe for the setup page — one object per install
 * step with the resolved path/version detail.
 */
export interface SetupProbe {
  found: boolean;
  /** Resolved path or version label. */
  detail: string;
  /** Absolute path when found (empty string otherwise). */
  path: string;
  /** True when this engine was auto-started by Cuttiko right now. */
  managed?: boolean;
}

/** Full setup probe payload returned by GET /api/engine/setup-status. */
export interface SetupStatus {
  ffmpeg: SetupProbe;
  ffprobe: SetupProbe;
  ytdlp: SetupProbe;
  whisperBin: SetupProbe;
  whisperModel: SetupProbe;
  ollama: SetupProbe & {
    url: string;
    reachable: boolean;
    models: Array<{ name: string; sizeBytes: number }>;
    binaryPresent: boolean;
    binaryPath: string | null;
    managedRunning: boolean;
  };
  platform: {
    os: 'linux' | 'darwin' | 'win32' | 'other';
    arch: string;
  };
  checkedAt: string;
}
