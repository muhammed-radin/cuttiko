/**
 * POST /api/clip/retrim — re-cut an existing clip (IPC `clip:retrim`).
 * Body: { clipId, start, end } → Clip.
 */

import { handleRoute } from '@/lib/cuttiko/server/http';
import { jobManager } from '@/lib/cuttiko/server/jobManager';

export const runtime = 'nodejs';

export const POST = handleRoute(async (req: Request): Promise<Response> => {
  const body = (await req.json()) as { clipId?: string; start?: number; end?: number };
  if (!body.clipId || typeof body.start !== 'number' || typeof body.end !== 'number') {
    return Response.json({ code: 'E_INVALID_PAYLOAD', message: 'clipId, start and end are required' }, { status: 400 });
  }
  const clip = await jobManager.retrimClip(body.clipId, body.start, body.end);
  return Response.json({ clip });
});
