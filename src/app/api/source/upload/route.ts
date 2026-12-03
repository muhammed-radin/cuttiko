/**
 * PUT /api/source/upload — streaming local-file upload (binary body).
 * Query: ?name=<original file name>. Body: raw video bytes.
 * Response: { uploadId, fileName, sizeBytes }.
 *
 * The body is streamed to disk (no full-file memory buffering) with a hard
 * size cap of MAX_UPLOAD_BYTES.
 */

import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { handleRoute } from '@/lib/cuttiko/server/http';
import { ensureWorkspace, uploadsPathFor } from '@/lib/cuttiko/server/paths';
import { MAX_UPLOAD_BYTES, ALLOWED_VIDEO_EXTENSIONS } from '@/lib/cuttiko/shared/constants';
import { CuttikoError } from '@/lib/cuttiko/shared/errors';

export const runtime = 'nodejs';
export const maxDuration = 300;

export const PUT = handleRoute(async (req: Request): Promise<Response> => {
  const url = new URL(req.url);
  const rawName = url.searchParams.get('name') ?? 'video.mp4';
  const fileName = path.basename(rawName).slice(0, 200) || 'video.mp4';
  const ext = path.extname(fileName).toLowerCase();

  if (!ALLOWED_VIDEO_EXTENSIONS.includes(ext as (typeof ALLOWED_VIDEO_EXTENSIONS)[number])) {
    throw new CuttikoError('E_UNSUPPORTED_FORMAT', `extension ${ext} not allowed`);
  }
  const declaredLength = Number(req.headers.get('content-length') ?? 0);
  if (declaredLength > MAX_UPLOAD_BYTES) {
    throw new CuttikoError('E_UPLOAD_FAILED', `content-length ${declaredLength} exceeds cap`);
  }
  if (!req.body) {
    throw new CuttikoError('E_UPLOAD_FAILED', 'empty body');
  }

  ensureWorkspace();
  const uploadId = `up_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const destPath = uploadsPathFor(uploadId, fileName);

  let written = 0;
  const source = Readable.fromWeb(req.body as import('stream/web').ReadableStream);
  source.on('data', (chunk: Buffer) => {
    written += chunk.length;
    if (written > MAX_UPLOAD_BYTES) {
      source.destroy(new CuttikoError('E_UPLOAD_FAILED', 'upload exceeds size cap'));
    }
  });

  try {
    await pipeline(source, fs.createWriteStream(destPath));
  } catch (e) {
    await fs.promises.rm(destPath, { force: true }).catch(() => undefined);
    throw e;
  }

  const stat = await fs.promises.stat(destPath);
  if (stat.size === 0) {
    await fs.promises.rm(destPath, { force: true }).catch(() => undefined);
    throw new CuttikoError('E_FILE_EMPTY');
  }

  return Response.json({ uploadId, fileName, sizeBytes: stat.size });
});
