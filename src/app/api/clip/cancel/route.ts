/**
 * POST /api/clip/cancel — cancel the active job (IPC `clip:cancel`).
 * Body: { jobId } → {}.
 */

import { handleRoute } from '@/lib/cuttiko/server/http';
import { jobManager } from '@/lib/cuttiko/server/jobManager';

export const runtime = 'nodejs';

export const POST = handleRoute(async (req: Request): Promise<Response> => {
  const body = (await req.json()) as { jobId?: string };
  if (!body.jobId) {
    return Response.json({ code: 'E_INVALID_PAYLOAD', message: 'jobId is required' }, { status: 400 });
  }
  await jobManager.cancelJob(body.jobId);
  return Response.json({ ok: true });
});
