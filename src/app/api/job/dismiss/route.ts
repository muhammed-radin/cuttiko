/**
 * POST /api/job/dismiss — remove a finished job, its temp files and
 * allowlist entries ("New clip" on the Results screen).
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
  await jobManager.dismissJob(body.jobId);
  return Response.json({ ok: true });
});
