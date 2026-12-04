/**
 * POST /api/job/resume — safely resume an interrupted (or failed) job from
 * its last checkpoint. Body: { jobId } → { jobId }.
 */

import { handleRoute } from '@/lib/cuttiko/server/http';
import { jobManager } from '@/lib/cuttiko/server/jobManager';

export const runtime = 'nodejs';
export const maxDuration = 300;

export const POST = handleRoute(async (req: Request): Promise<Response> => {
  const body = (await req.json()) as { jobId?: string };
  if (!body.jobId) {
    return Response.json({ code: 'E_INVALID_PAYLOAD', message: 'jobId is required' }, { status: 400 });
  }
  const result = await jobManager.resumeJob(body.jobId);
  return Response.json(result);
});
