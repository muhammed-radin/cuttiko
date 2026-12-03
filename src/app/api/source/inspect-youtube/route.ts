/**
 * POST /api/source/inspect-youtube — fetch YouTube metadata via yt-dlp
 * --dump-json without downloading (IPC `source:inspectYoutube`).
 * Body: { url } → YoutubeInspectResult.
 */

import { handleRoute } from '@/lib/cuttiko/server/http';
import { sourceService } from '@/lib/cuttiko/server/source';

export const runtime = 'nodejs';

export const POST = handleRoute(async (req: Request): Promise<Response> => {
  const body = (await req.json()) as { url?: string };
  if (!body.url) {
    return Response.json({ code: 'E_INVALID_PAYLOAD', message: 'url is required' }, { status: 400 });
  }
  const result = await sourceService.inspectYoutube(body.url);
  return Response.json(result);
});
