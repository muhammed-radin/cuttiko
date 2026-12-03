/**
 * POST /api/export/one — export a single clip (IPC `export:one`).
 * Body: { clipId, options: ExportOptions } → ExportResult.
 */

import { handleRoute } from '@/lib/cuttiko/server/http';
import { exportService } from '@/lib/cuttiko/server/export';
import type { ExportOptions } from '@/lib/cuttiko/shared/types';

export const runtime = 'nodejs';
export const maxDuration = 300;

export const POST = handleRoute(async (req: Request): Promise<Response> => {
  const body = (await req.json()) as { clipId?: string; options?: ExportOptions };
  if (!body.clipId || !body.options) {
    return Response.json({ code: 'E_INVALID_PAYLOAD', message: 'clipId and options are required' }, { status: 400 });
  }
  const result = await exportService.exportOne(body.clipId, body.options);
  return Response.json(result);
});
