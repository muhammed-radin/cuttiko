/**
 * In-process event bus with push delivery over Server-Sent Events.
 *
 * Backend services call emitEvent(); the SSE route (/api/events/stream)
 * subscribes and forwards every event to all connected renderers. A bounded
 * replay buffer lets freshly-(re)connected clients catch up on the latest
 * state — no polling and no manual refresh anywhere in the app.
 *
 * This replaces the old socket.io mini-service bridge: everything now lives
 * inside the Next.js server itself, so it works identically in development,
 * production and on any machine without extra processes or gateway routing.
 *
 * Exports: CuttikoEvent, emitEvent, subscribe, replayBuffer,
 * ProgressThrottle, emitExportProgress.
 */

import { EventEmitter } from 'events';

/** One bus item: event name + payload + timestamp. */
export interface CuttikoEvent {
  event: string;
  payload: unknown;
  ts: number;
}

/** How many recent events a (re)connecting client receives. */
const REPLAY_LIMIT = 200;

const g = globalThis as unknown as {
  __cuttikoBus?: { emitter: EventEmitter; history: CuttikoEvent[] };
};
if (!g.__cuttikoBus) {
  const emitter = new EventEmitter();
  // Many SSE clients may listen at once — never warn about listener count.
  emitter.setMaxListeners(0);
  g.__cuttikoBus = { emitter, history: [] };
}
const bus = g.__cuttikoBus;

/**
 * Broadcast an event to every connected renderer and record it in the
 * replay buffer. Never throws and never blocks the caller.
 *
 * @param event Event name (e.g. "clip:progress").
 * @param payload Serializable payload.
 */
export function emitEvent(event: string, payload: unknown): void {
  const item: CuttikoEvent = { event, payload, ts: Date.now() };
  bus.history.push(item);
  if (bus.history.length > REPLAY_LIMIT) {
    bus.history.splice(0, bus.history.length - REPLAY_LIMIT);
  }
  bus.emitter.emit('event', item);
}

/**
 * Subscribe to the bus.
 *
 * @param listener Called for every event from now on.
 * @returns Unsubscribe function.
 */
export function subscribe(listener: (item: CuttikoEvent) => void): () => void {
  bus.emitter.on('event', listener);
  return () => {
    bus.emitter.off('event', listener);
  };
}

/**
 * Snapshot of recent events for catch-up delivery to new/reconnecting
 * clients, oldest first.
 *
 * @returns Up to the last REPLAY_LIMIT events.
 */
export function replayBuffer(): CuttikoEvent[] {
  return [...bus.history];
}

/**
 * Throttle gate that lets through at most `maxPerSecond` emissions while
 * ALWAYS letting the final call through (per PROMPT §6.11).
 */
export class ProgressThrottle {
  private windowStart = 0;
  private sentInWindow = 0;
  private pending: { event: string; payload: unknown } | null = null;
  private readonly maxPerSecond: number;

  /**
   * @param maxPerSecond Max emissions allowed per one-second window.
   */
  constructor(maxPerSecond = 10) {
    this.maxPerSecond = maxPerSecond;
  }

  /**
   * Offer an emission; returns true when it was sent now, false when it was
   * dropped or deferred to the window end.
   *
   * @param event Event name.
   * @param payload Payload.
   * @returns Whether the event was emitted synchronously.
   */
  offer(event: string, payload: unknown): boolean {
    const now = Date.now();
    if (now - this.windowStart >= 1000) {
      this.windowStart = now;
      this.sentInWindow = 0;
      if (this.pending) {
        const p = this.pending;
        this.pending = null;
        emitEvent(p.event, p.payload);
      }
    }
    if (this.sentInWindow < this.maxPerSecond) {
      this.sentInWindow += 1;
      emitEvent(event, payload);
      return true;
    }
    this.pending = { event, payload };
    return false;
  }

  /**
   * Force-emit an event bypassing the window (phase-final updates).
   *
   * @param event Event name.
   * @param payload Payload.
   */
  flush(event: string, payload: unknown): void {
    this.pending = null;
    emitEvent(event, payload);
  }
}

/**
 * Convenience: emit export progress events.
 *
 * @param payload Progress payload.
 */
export function emitExportProgress(payload: { clipId: string; percent: number; index?: number; total?: number }): void {
  emitEvent('export:progress', payload);
}
