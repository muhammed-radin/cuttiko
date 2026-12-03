/**
 * POST /api/source/inspect — validate an uploaded local file with ffprobe
 * (IPC `source:inspect`).
 * Body: { uploadId, fileName } → SourceInspectResult.
 */

import { handleRoute } from '@/lib/cuttiko/server/http';
import { sourceService } from '@/lib/cuttiko/server/source';

export const runtime = 'nodejs';

export const POST = handleRoute(async (req: Request): Promise<Response> => {
  const body = (await req.json()) as { uploadId?: string; fileName?: string };
  if (!body.uploadId || !body.fileName) {
    return Response.json({ code: 'E_INVALID_PAYLOAD', message: 'uploadId and fileName are required' }, { status: 400 });
  }
  const result = await sourceService.inspect(body.uploadId, body.fileName);
  return Response.json(result);
});
