/**
 * GET/POST /api/settings — persisted settings (IPC `settings:get` / `settings:update`).
 */

import { handleRoute } from '@/lib/cuttiko/server/http';
import { settingsService } from '@/lib/cuttiko/server/settings';
import { engineService } from '@/lib/cuttiko/server/engine';
import { invalidateBinaryCache } from '@/lib/cuttiko/server/binary-locate';
import { emitEvent } from '@/lib/cuttiko/server/emitter';
import { EVENT_NAMES } from '@/lib/cuttiko/shared/constants';
import type { AppSettings } from '@/lib/cuttiko/shared/types';

export const runtime = 'nodejs';

export const GET = handleRoute(async (): Promise<Response> => {
  const settings = await settingsService.all();
  return Response.json(settings);
});

export const POST = handleRoute(async (req: Request): Promise<Response> => {
  const patch = (await req.json()) as Partial<AppSettings>;
  const settings = await settingsService.update(patch);
  // Engine paths (whisper/ffmpeg/yt-dlp/ollama) may have changed — every
  // probe cache must be dropped so the next status reflects reality.
  if (patch.engines) {
    engineService.invalidate();
    invalidateBinaryCache();
    // Live update: every open screen re-probes immediately, no refresh.
    emitEvent(EVENT_NAMES.engineStatus, { reason: 'settings-engines' });
  }
  return Response.json(settings);
});
