/**
 * GET /api/system/info — runtime info for onboarding + diagnostics
 * (IPC `system:info`).
 */

import { handleRoute } from '@/lib/cuttiko/server/http';
import { systemService } from '@/lib/cuttiko/server/system';
import { ensureWorkspace } from '@/lib/cuttiko/server/paths';

export const runtime = 'nodejs';

export const GET = handleRoute(async (): Promise<Response> => {
  ensureWorkspace();
  const info = await systemService.info();
  return Response.json(info);
});
