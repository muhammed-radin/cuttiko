/**
 * POST /api/engine/install/cancel — abort the running install task.
 */

import { handleRoute } from '@/lib/cuttiko/server/http';
import { installerService } from '@/lib/cuttiko/server/installer';

export const runtime = 'nodejs';

export const POST = handleRoute(async (): Promise<Response> => {
  const task = installerService.cancel();
  return Response.json({ task });
});
