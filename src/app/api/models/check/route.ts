/**
 * POST /api/models/check — deep engine check (onboarding "Engines" step).
 * Runs a live LLM probe; response includes full EngineStatus.
 */

import { handleRoute } from '@/lib/cuttiko/server/http';
import { engineService } from '@/lib/cuttiko/server/engine';

export const runtime = 'nodejs';
export const maxDuration = 60;

export const POST = handleRoute(async (): Promise<Response> => {
  engineService.invalidate();
  const status = await engineService.status(true);
  return Response.json(status);
});
