/**
 * GET /api/models/list — capability cards (IPC `models:list` adaptation).
 * Returns availability of each LOCAL engine plus the installed model
 * inventory for Ollama (from /api/tags) and whisper.cpp (.cuttiko/models).
 */

import { handleRoute } from '@/lib/cuttiko/server/http';
import { engineService } from '@/lib/cuttiko/server/engine';
import { systemService } from '@/lib/cuttiko/server/system';
import { settingsService } from '@/lib/cuttiko/server/settings';
import { ollamaService } from '@/lib/cuttiko/server/ollama';
import { whisperService } from '@/lib/cuttiko/server/whisper';
import type { CapabilityInfo, ModelsListResult } from '@/lib/cuttiko/shared/types';

export const runtime = 'nodejs';

export const GET = handleRoute(async (): Promise<Response> => {
  const [status, sys, settings] = await Promise.all([
    engineService.status(),
    systemService.info(),
    settingsService.all(),
  ]);
  const cfg = settings.engines;

  const [models, health] = await Promise.all([
    status.llm
      ? ollamaService.listModels(cfg.ollamaUrl)
      : Promise.resolve([] as Awaited<ReturnType<typeof ollamaService.listModels>>),
    cfg.ollamaUrl.length > 0 ? ollamaService.health(cfg.ollamaUrl) : Promise.resolve({ ok: false, version: null, error: 'no url' }),
  ]);
  const whisperModels = whisperService.listModels();

  const result: ModelsListResult = {
    ollama: {
      url: ollamaService.normalizeUrl(cfg.ollamaUrl),
      reachable: health.ok,
      models,
      error: health.ok ? null : (health.error ?? 'not reachable'),
    },
    whisper: {
      bin: sys.whisperBin,
      model: sys.whisperModel,
      models: whisperModels,
    },
  };

  const capabilities: CapabilityInfo[] = [
    {
      provider: 'transcribe',
      name: 'Speech-to-text engine',
      installed: status.transcribe,
      source: 'local · whisper.cpp',
      detail: status.details.transcribe,
    },
    {
      provider: 'llm',
      name: 'Highlight analysis LLM',
      installed: status.llm,
      source: 'local · Ollama',
      detail: status.details.llm,
    },
    {
      provider: 'media',
      name: 'FFmpeg media engine',
      installed: status.media,
      source: 'local · ffmpeg',
      detail: sys.ffmpegVersion || 'ffmpeg not found',
    },
    {
      provider: 'download',
      name: 'YouTube downloader',
      installed: status.download,
      source: 'local · yt-dlp',
      detail: status.details.download,
    },
  ];
  return Response.json({ capabilities, status, models: result });
});
