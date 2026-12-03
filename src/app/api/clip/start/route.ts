/**
 * POST /api/clip/start — start a clipping job (IPC `clip:start`).
 * Body: { source: Source; settings: ClipSettings } → { jobId }.
 */

import { handleRoute } from '@/lib/cuttiko/server/http';
import { jobManager } from '@/lib/cuttiko/server/jobManager';
import type { ClipSettings, Source } from '@/lib/cuttiko/shared/types';

export const runtime = 'nodejs';
export const maxDuration = 300;

export const POST = handleRoute(async (req: Request): Promise<Response> => {
  const body = (await req.json()) as { source?: Source; settings?: ClipSettings };
  if (!body.source || !body.settings) {
    return Response.json({ code: 'E_INVALID_PAYLOAD', message: 'source and settings are required' }, { status: 400 });
  }
  const result = await jobManager.startJob({ source: body.source, settings: body.settings });
  return Response.json(result);
});
