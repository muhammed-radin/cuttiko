/**
 * GET /api/media/[id] — serve an allowlisted media file (cuttiko:// protocol
 * adaptation). Only ids registered by the jobManager/export services resolve;
 * everything else is 404. Supports HTTP Range for smooth video seeking.
 */

import fs from 'fs';
import { Readable } from 'stream';
import { handleRoute } from '@/lib/cuttiko/server/http';
import { resolveMedia } from '@/lib/cuttiko/server/allowlist';
import { CuttikoError } from '@/lib/cuttiko/shared/errors';

export const runtime = 'nodejs';

/** Extension → content-type map for served files. */
const CONTENT_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.m4v': 'video/x-m4v',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.wav': 'audio/wav',
  '.srt': 'application/x-subrip; charset=utf-8',
};

export const GET = handleRoute(async (req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> => {
  const { id } = await ctx.params;
  const filePath = await resolveMedia(id);
  if (!filePath) throw new CuttikoError('E_FILE_NOT_FOUND', `media id ${id} not allowlisted or file missing`);

  const stat = await fs.promises.stat(filePath);
  const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase();
  const contentType = CONTENT_TYPES[ext] ?? 'application/octet-stream';
  const download = new URL(req.url).searchParams.get('download') === '1';

  const baseHeaders: Record<string, string> = {
    'content-type': contentType,
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=60',
    ...(download ? { 'content-disposition': `attachment; filename="${encodeURIComponent(filePath.split('/').pop() ?? 'clip.mp4')}"` } : {}),
  };

  const rangeHeader = req.headers.get('range');
  if (rangeHeader) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
    if (m) {
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1;
      if (start >= stat.size || start > end) {
        return new Response(null, { status: 416, headers: { 'content-range': `bytes */${stat.size}` } });
      }
      const stream = fs.createReadStream(filePath, { start, end });
      return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
        status: 206,
        headers: {
          ...baseHeaders,
          'content-range': `bytes ${start}-${end}/${stat.size}`,
          'content-length': String(end - start + 1),
        },
      });
    }
  }

  const stream = fs.createReadStream(filePath);
  return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
    status: 200,
    headers: { ...baseHeaders, 'content-length': String(stat.size) },
  });
});
