/**
 * GET /api/engine/setup-status — granular per-engine probe for the Setup
 * page (resolved paths, versions, Ollama server + model inventory).
 */

import { handleRoute } from '@/lib/cuttiko/server/http';
import { installerService } from '@/lib/cuttiko/server/installer';

export const runtime = 'nodejs';

export const GET = handleRoute(async (): Promise<Response> => {
  const status = await installerService.setupStatus();
  return Response.json(status);
});
