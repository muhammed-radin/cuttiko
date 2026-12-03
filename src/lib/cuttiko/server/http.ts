/**
 * REST boundary helpers: uniform success/error envelopes for Cuttiko API
 * routes. Converts CuttikoError onto the §15 error table over the wire.
 *
 * Exports: jsonOk, apiFail, handleRoute.
 */

import { NextResponse } from 'next/server';
import { asCuttikoError } from '../shared/errors';
import type { ApiError } from '../shared/types';

/**
 * Success envelope.
 *
 * @param data Serializable payload.
 * @returns NextResponse 200 JSON.
 */
export function jsonOk(data: unknown): NextResponse {
  return NextResponse.json(data);
}

/**
 * Error envelope from any thrown value.
 *
 * @param e Thrown value.
 * @returns NextResponse with {code, message, debug?} and matching status.
 */
export function apiFail(e: unknown): NextResponse {
  const err = asCuttikoError(e);
  const body: ApiError = { code: err.code, message: err.message, ...(err.debug ? { debug: err.debug } : {}) };
  const status = err.code === 'E_INVALID_PAYLOAD' || err.code === 'E_INVALID_SETTINGS' ? 400 : 500;
  return NextResponse.json(body, { status });
}

/**
 * Wrap a route handler so thrown errors become uniform ApiError responses.
 *
 * @param fn Async handler.
 * @returns Wrapped handler.
 */
export function handleRoute<A extends unknown[]>(fn: (...args: A) => Promise<NextResponse | Response>): (...args: A) => Promise<NextResponse | Response> {
  return async (...args: A) => {
    try {
      return await fn(...args);
    } catch (e) {
      return apiFail(e);
    }
  };
}
