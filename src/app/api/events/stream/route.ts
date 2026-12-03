/**
 * GET /api/events/stream — Server-Sent Events channel for live updates
 * (job progress, logs, install progress, engine status).
 *
 * Every connected renderer gets one stream. On connect the backend replays
 * its recent-event buffer (marked `replay: true`) so a reload or reconnect
 * resumes exactly where things stand — no polling, no manual refresh.
 * Heartbeat comments keep intermediaries from buffering the connection.
 */

import { subscribe, replayBuffer, type CuttikoEvent } from '@/lib/cuttiko/server/emitter';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  const encoder = new TextEncoder();
  let cleanup = (): void => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const write = (text: string): void => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          closed = true;
        }
      };
      const send = (item: CuttikoEvent, replay: boolean): void => {
        write(`data: ${JSON.stringify({ event: item.event, payload: item.payload, replay })}\n\n`);
      };

      // Comment line flushes the response headers immediately.
      write(': connected\n\n');
      for (const item of replayBuffer()) send(item, true);

      const unsub = subscribe((item) => send(item, false));
      const heartbeat = setInterval(() => write(`: keepalive ${Date.now()}\n\n`), 25_000);

      cleanup = (): void => {
        if (closed) return;
        closed = true;
        unsub();
        clearInterval(heartbeat);
        try {
          controller.close();
        } catch {
          // Already closed by the platform.
        }
      };
      req.signal.addEventListener('abort', cleanup);
    },
    cancel(): void {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    },
  });
}
