/**
 * GET /api/job/[jobId] — job snapshot (poll fallback for the event socket).
 */

import { handleRoute } from '@/lib/cuttiko/server/http';
import { jobManager } from '@/lib/cuttiko/server/jobManager';

export const runtime = 'nodejs';

export const GET = handleRoute(async (_req: Request, ctx: { params: Promise<{ jobId: string }> }): Promise<Response> => {
  const { jobId } = await ctx.params;
  const snapshot = await jobManager.snapshot(jobId);
  if (!snapshot) {
    return Response.json({ code: 'E_INVALID_PAYLOAD', message: 'unknown job' }, { status: 404 });
  }
  return Response.json(snapshot);
});
