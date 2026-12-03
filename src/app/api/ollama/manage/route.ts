/**
 * POST /api/ollama/manage — start or stop the LOCAL managed Ollama server
 * (the `ollama serve` child Cuttiko owns).
 */

import { handleRoute } from '@/lib/cuttiko/server/http';
import { managedOllama } from '@/lib/cuttiko/server/managed-ollama';
import { settingsService } from '@/lib/cuttiko/server/settings';
import { engineService } from '@/lib/cuttiko/server/engine';
import { emitEvent } from '@/lib/cuttiko/server/emitter';
import { EVENT_NAMES } from '@/lib/cuttiko/shared/constants';

export const runtime = 'nodejs';

export const POST = handleRoute(async (req: Request): Promise<Response> => {
  let body: { action?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ code: 'E_INVALID_PAYLOAD', message: 'JSON body required' }, { status: 400 });
  }

  if (body.action === 'stop') {
    managedOllama.stop();
    engineService.invalidate();
    emitEvent(EVENT_NAMES.engineStatus, { reason: 'ollama-stopped' });
    return Response.json({ running: false });
  }

  if (body.action === 'start') {
    const settings = await settingsService.all();
    let port = 11434;
    try {
      const u = new URL(settings.engines.ollamaUrl);
      if (u.port) port = Number(u.port);
    } catch {
      // Keep the default port.
    }
    const ok = await managedOllama.start(port);
    engineService.invalidate();
    emitEvent(EVENT_NAMES.engineStatus, { reason: 'ollama-started', running: ok });
    return Response.json({ running: ok, managed: true, pid: managedOllama.pid() });
  }

  return Response.json({ code: 'E_INVALID_PAYLOAD', message: 'action must be "start" or "stop"' }, { status: 400 });
});
