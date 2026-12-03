/**
 * GET /api/engine/status — cached engine status for the StatusPill.
 */

import { handleRoute } from '@/lib/cuttiko/server/http';
import { engineService } from '@/lib/cuttiko/server/engine';

export const runtime = 'nodejs';

export const GET = handleRoute(async (): Promise<Response> => {
  const status = await engineService.status();
  return Response.json(status);
});
