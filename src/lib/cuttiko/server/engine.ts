/**
 * Engine status service — probes the LOCAL engines on this machine:
 *   - transcribe: whisper.cpp binary + ggml model
 *   - llm:        local Ollama server (reachable + at least one model)
 *   - media:      ffmpeg / ffprobe
 *   - download:   yt-dlp (needed only for YouTube sources)
 * Results are cached for 15 seconds; `deep` forces a fresh probe including a
 * live whisper binary probe. Demo mode is reported as a separate flag.
 *
 * Exports: engineService.
 */

import fs from 'fs';
import path from 'path';
import { runVersionCmd, checkBinary } from './system';
import { settingsService } from './settings';
import { ollamaService } from './ollama';
import { whisperService } from './whisper';
import { resolveMediaBinary, invalidateBinaryCache } from './binary-locate';
import { managedOllama } from './managed-ollama';
import { bytesHuman } from '../shared/format';
import type { EngineConfig, EngineStatus } from '../shared/types';
import type { SetupProbe } from '../shared/installer';

const CACHE_TTL_MS = 15_000;
let cache: { status: EngineStatus; at: number } | null = null;

/** Structured probe result. */
interface Probe {
  ok: boolean;
  detail: string;
}

/**
 * Probe the local whisper.cpp installation (binary + ggml model).
 *
 * @param configuredBin User-configured binary path ('' = auto).
 * @param configuredModel User-configured model path ('' = auto).
 * @param deep When true, run the binary to confirm it is whisper.cpp.
 * @returns Structured probe result.
 */
async function probeWhisper(configuredBin: string, configuredModel: string, deep: boolean): Promise<Probe> {
  const bin = await whisperService.locateBinary(configuredBin);
  if (!bin) return { ok: false, detail: 'whisper.cpp not found — install whisper-cli or set the path in Settings' };
  const model = await whisperService.locateModel(configuredModel);
  if (!model) return { ok: false, detail: `binary found (${bin}), but no ggml model in .cuttiko/models/` };
  if (deep) {
    const probe = await whisperService.probe(bin);
    if (!probe.includes('ready')) return { ok: false, detail: `${bin}: ${probe}` };
  }
  return { ok: true, detail: `${bin} · ${model}` };
}

/**
 * Probe the local Ollama server and model availability.
 *
 * @param url Ollama base URL.
 * @param configuredModel Configured model tag ('' = any installed model).
 * @param deep When true, always fetch the model list.
 * @returns Structured probe result.
 */
async function probeOllama(url: string, configuredModel: string, deep: boolean): Promise<Probe> {
  const health = await ollamaService.health(url);
  if (!health.ok) {
    return { ok: false, detail: `Ollama not reachable at ${ollamaService.normalizeUrl(url)} — run \`ollama serve\`` };
  }
  const versionSuffix = health.version ? ` v${health.version}` : '';
  if (!deep) {
    return { ok: true, detail: `Ollama is running${versionSuffix}` };
  }
  const models = await ollamaService.listModels(url);
  if (models.length === 0) {
    return { ok: false, detail: 'Ollama is running but has no models — run `ollama pull llama3.2`' };
  }
  if (configuredModel.length > 0) {
    const base = configuredModel.split(':')[0];
    const found = models.some((m) => m.name === configuredModel || m.name.split(':')[0] === base);
    if (!found) {
      return { ok: false, detail: `model "${configuredModel}" not installed (available: ${models.slice(0, 4).map((m) => m.name).join(', ')})` };
    }
    return { ok: true, detail: `${configuredModel} · ${models.length} model${models.length === 1 ? '' : 's'} installed` };
  }
  return { ok: true, detail: `${models[0].name} (auto) · ${models.length} model${models.length === 1 ? '' : 's'} installed` };
}

/** Engine status facade. */
export const engineService = {
  /**
   * Current LOCAL engine status (cached for 15s unless `deep`).
   *
   * @param deep When true, bypass the cache and fetch live model lists.
   * @returns EngineStatus snapshot.
   */
  async status(deep = false): Promise<EngineStatus> {
    if (!deep && cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.status;

    const settings = await settingsService.all();
    const cfg = settings.engines;

    const [ffmpegOut, ffprobeOut, ytdlpPath, whisper, ollama] = await Promise.all([
      runVersionCmd('ffmpeg', ['-version']),
      runVersionCmd('ffprobe', ['-version']),
      checkBinary('yt-dlp'),
      probeWhisper(cfg.whisperBin, cfg.whisperModel, deep),
      probeOllama(cfg.ollamaUrl, cfg.ollamaModel, deep),
    ]);

    const mediaOk = typeof ffmpegOut === 'string' && ffmpegOut.startsWith('ffmpeg version')
      && typeof ffprobeOut === 'string' && ffprobeOut.startsWith('ffprobe version');
    const downloadOk = ytdlpPath !== null;

    const status: EngineStatus = {
      transcribe: whisper.ok,
      llm: ollama.ok,
      media: mediaOk,
      download: downloadOk,
      ready: whisper.ok && ollama.ok && mediaOk,
      demoMode: cfg.demoMode,
      details: {
        transcribe: whisper.detail,
        llm: ollama.detail,
        media: mediaOk ? 'ffmpeg + ffprobe available' : 'ffmpeg or ffprobe missing',
        download: downloadOk ? `yt-dlp at ${ytdlpPath}` : 'yt-dlp missing — YouTube URLs disabled',
      },
      checkedAt: new Date().toISOString(),
    };
    cache = { status, at: Date.now() };
    return status;
  },

  /**
   * Invalidate the cached status (called after engine settings changes).
   */
  invalidate(): void {
    cache = null;
  },

  /**
   * Granular per-engine probe for the Setup page — one SetupProbe per
   * install step. Probes every binary live (no 15 s cache).
   *
   * @param cfg Engine configuration (manual paths from settings).
   * @returns Detail probes for every engine component.
   */
  async detailProbe(cfg: EngineConfig): Promise<{
    ffmpeg: SetupProbe;
    ffprobe: SetupProbe;
    ytdlp: SetupProbe;
    whisperBin: SetupProbe;
    whisperModel: SetupProbe;
    ollama: SetupProbe & {
      models: Array<{ name: string; sizeBytes: number }>;
      binaryPresent: boolean;
      binaryPath: string | null;
    };
  }> {
    invalidateBinaryCache();

    const [ffmpegPath, ffprobePath, ytdlpPath, whisperBinPath, whisperModelPath] = await Promise.all([
      resolveMediaBinary('ffmpeg', cfg.ffmpegPath),
      resolveMediaBinary('ffprobe', cfg.ffmpegPath),
      resolveMediaBinary('yt-dlp', cfg.ytdlpPath),
      whisperService.locateBinary(cfg.whisperBin),
      whisperService.locateModel(cfg.whisperModel),
    ]);

    const [ffmpegVer, ffprobeVer, ytdlpVer, ollamaHealth, ollamaModels, ollamaBinPath] = await Promise.all([
      ffmpegPath ? runVersionCmd(ffmpegPath, ['-version'], 15_000) : Promise.resolve(null),
      ffprobePath ? runVersionCmd(ffprobePath, ['-version'], 15_000) : Promise.resolve(null),
      ytdlpPath ? runVersionCmd(ytdlpPath, ['--version'], 15_000) : Promise.resolve(null),
      ollamaService.health(cfg.ollamaUrl),
      ollamaService.listModels(cfg.ollamaUrl),
      managedOllama.locateBinary(),
    ]);

    const versionOf = (out: string | null): string => (out ? out.split('\n')[0].trim() : '');
    let modelSize = 0;
    if (whisperModelPath) {
      try {
        modelSize = fs.statSync(whisperModelPath).size;
      } catch {
        modelSize = 0;
      }
    }

    return {
      ffmpeg: {
        found: ffmpegPath !== null,
        detail: ffmpegPath ? versionOf(ffmpegVer) || 'found' : 'not found',
        path: ffmpegPath ?? '',
      },
      ffprobe: {
        found: ffprobePath !== null,
        detail: ffprobePath ? versionOf(ffprobeVer) || 'found' : 'not found',
        path: ffprobePath ?? '',
      },
      ytdlp: {
        found: ytdlpPath !== null,
        detail: ytdlpPath ? versionOf(ytdlpVer) || 'found' : 'not found',
        path: ytdlpPath ?? '',
      },
      whisperBin: {
        found: whisperBinPath !== null,
        detail: whisperBinPath ?? 'not found',
        path: whisperBinPath ?? '',
      },
      whisperModel: {
        found: whisperModelPath !== null,
        detail: whisperModelPath ? `${path.basename(whisperModelPath)}${modelSize > 0 ? ' · ' + bytesHuman(modelSize) : ''}` : 'not found',
        path: whisperModelPath ?? '',
      },
      ollama: {
        found: ollamaHealth.ok,
        detail: ollamaHealth.ok
          ? `Ollama running${ollamaHealth.version ? ' v' + ollamaHealth.version : ''} · ${ollamaModels.length} model${ollamaModels.length === 1 ? '' : 's'}`
          : 'not running',
        path: cfg.ollamaUrl,
        models: ollamaModels,
        binaryPresent: ollamaBinPath !== null,
        binaryPath: ollamaBinPath,
      },
    };
  },
};
