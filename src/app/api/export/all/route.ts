/**
 * POST /api/export/all — export every clip of a job (IPC `export:all`).
 * Body: { jobId, options: ExportOptions } → ExportResult[].
 */

import { handleRoute } from '@/lib/cuttiko/server/http';
import { exportService } from '@/lib/cuttiko/server/export';
import type { ExportOptions } from '@/lib/cuttiko/shared/types';

export const runtime = 'nodejs';
export const maxDuration = 300;

export const POST = handleRoute(async (req: Request): Promise<Response> => {
  const body = (await req.json()) as { jobId?: string; options?: ExportOptions };
  if (!body.jobId || !body.options) {
    return Response.json({ code: 'E_INVALID_PAYLOAD', message: 'jobId and options are required' }, { status: 400 });
  }
  const results = await exportService.exportAll(body.jobId, body.options);
  return Response.json(results);
});
