/**
 * GET /api/job/latest — snapshot of the most recent job (boot hydration).
 */

import { handleRoute } from '@/lib/cuttiko/server/http';
import { jobManager } from '@/lib/cuttiko/server/jobManager';

export const runtime = 'nodejs';

export const GET = handleRoute(async (): Promise<Response> => {
  const snapshot = await jobManager.latestSnapshot();
  return Response.json({ snapshot });
});
