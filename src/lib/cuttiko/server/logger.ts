/**
 * Cuttiko server logger. Console output in dev + in-memory ring buffer.
 * Pure module: no runtime dependencies on the event bridge (avoids cycles).
 *
 * Exports: logger.
 */

/** One structured log line. */
interface LogLine {
  ts: number;
  level: 'info' | 'warn' | 'error' | 'debug';
  msg: string;
  meta?: Record<string, unknown>;
}

const MAX_BUFFER = 800;
const buffer: LogLine[] = [];

/**
 * Strip a URL down to host + pathname so we never log query strings
 * (which may carry tokens).
 *
 * @param url Raw URL string.
 * @returns Redacted URL or the original string when parsing fails.
 */
function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname}`;
  } catch {
    return url.slice(0, 120);
  }
}

function push(line: LogLine): void {
  buffer.push(line);
  if (buffer.length > MAX_BUFFER) buffer.splice(0, buffer.length - MAX_BUFFER);
  let meta = line.meta ? { ...line.meta } : undefined;
  if (meta && typeof meta.url === 'string') meta = { ...meta, url: redactUrl(meta.url) };
  const prefix = '[cuttiko]';
  const text = meta ? `${line.msg} ${JSON.stringify(meta)}` : line.msg;
  if (line.level === 'error') console.error(`${prefix} ${text}`);
  else if (line.level === 'warn') console.warn(`${prefix} ${text}`);
  else console.log(`${prefix} ${text}`);
}

/** Logger facade used by all backend services. */
export const logger = {
  /**
   * Log an informational line.
   *
   * @param msg Message.
   * @param meta Optional structured metadata.
   */
  info(msg: string, meta?: Record<string, unknown>): void {
    push({ ts: Date.now(), level: 'info', msg, ...(meta ? { meta } : {}) });
  },

  /**
   * Log a warning line.
   *
   * @param msg Message.
   * @param meta Optional structured metadata.
   */
  warn(msg: string, meta?: Record<string, unknown>): void {
    push({ ts: Date.now(), level: 'warn', msg, ...(meta ? { meta } : {}) });
  },

  /**
   * Log an error line (error message merged into meta).
   *
   * @param msg Message.
   * @param err Optional thrown value.
   * @param meta Optional structured metadata.
   */
  error(msg: string, err?: unknown, meta?: Record<string, unknown>): void {
    const errMeta =
      err instanceof Error
        ? { error: `${err.name}: ${err.message}` }
        : err !== undefined
          ? { error: String(err) }
          : {};
    push({
      ts: Date.now(),
      level: 'error',
      msg,
      ...(meta ? { meta } : {}),
      ...(Object.keys(errMeta).length ? { meta: { ...(meta ?? {}), ...errMeta } } : {}),
    });
  },

  /**
   * Log a debug line.
   *
   * @param msg Message.
   * @param meta Optional structured metadata.
   */
  debug(msg: string, meta?: Record<string, unknown>): void {
    push({ ts: Date.now(), level: 'debug', msg, ...(meta ? { meta } : {}) });
  },

  /**
   * Return the most recent log lines formatted for the LiveLog panel.
   *
   * @param count Max lines to return.
   * @returns Formatted lines, oldest first.
   */
  recentLines(count = 120): string[] {
    return buffer.slice(-count).map((l) => {
      const time = new Date(l.ts).toLocaleTimeString('en-GB', { hour12: false });
      const meta = l.meta ? ` ${JSON.stringify(l.meta)}` : '';
      return `${time} ${l.level.toUpperCase().padEnd(5)} ${l.msg}${meta}`;
    });
  },
};
