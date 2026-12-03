/**
 * POST /api/engine/install  — start an "Install via Cuttiko" task.
 * GET  /api/engine/install  — current install task snapshot.
 */

import { handleRoute } from '@/lib/cuttiko/server/http';
import { installerService } from '@/lib/cuttiko/server/installer';
import { asCuttikoError } from '@/lib/cuttiko/shared/errors';
import type { InstallTarget } from '@/lib/cuttiko/shared/installer';

export const runtime = 'nodejs';

export const POST = handleRoute(async (req: Request): Promise<Response> => {
  let body: { target?: string; options?: { whisperModelFile?: string; ollamaModelTag?: string } };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ code: 'E_INVALID_PAYLOAD', message: 'JSON body required' }, { status: 400 });
  }
  const target = body.target;
  if (typeof target !== 'string' || target.length === 0) {
    return Response.json({ code: 'E_INVALID_PAYLOAD', message: 'target is required' }, { status: 400 });
  }
  try {
    const task = await installerService.start(target as InstallTarget, body.options ?? {});
    return Response.json({ task });
  } catch (e) {
    // Return the error in the install-task shape too, so the UI can render it
    // inline (409 when busy, 400 payload, 500 unsupported …).
    const err = asCuttikoError(e);
    const status = err.code === 'E_INSTALL_BUSY' ? 409 : err.code === 'E_INVALID_PAYLOAD' ? 400 : 500;
    return Response.json({ code: err.code, message: err.message, ...(err.debug ? { debug: err.debug } : {}) }, { status });
  }
});

export const GET = handleRoute(async (): Promise<Response> => {
  return Response.json({ task: installerService.current() });
});
