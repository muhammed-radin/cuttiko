/**
 * Formatting helpers shared by client and server (duration labels, byte sizes,
 * SRT timestamps, score/time display).
 *
 * Exports: durationLabel, formatTime, bytesHuman, secondsToSrtTimestamp,
 * formatClock, clamp.
 */

/**
 * Format a duration in seconds as "MM:SS" (or "HH:MM:SS" above one hour).
 *
 * @param seconds Duration in seconds (fractions ignored).
 * @returns Formatted label, "0:07" style.
 */
export function durationLabel(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return `${m}:${String(sec).padStart(2, '0')}`;
}

/**
 * Format elapsed milliseconds as "1m 23s" style wall-clock text.
 *
 * @param ms Elapsed milliseconds.
 * @returns Compact human label.
 */
export function formatTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return `${m}m ${rem}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

/**
 * Format a byte count as a human string ("142 MB", "1.5 GB").
 *
 * @param bytes Byte count.
 * @returns Human-readable size.
 */
export function bytesHuman(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  const digits = v >= 100 || i === 0 ? 0 : v >= 10 ? 1 : 2;
  return `${v.toFixed(digits)} ${units[i]}`;
}

/**
 * Render seconds as an SRT timestamp "HH:MM:SS,mmm".
 *
 * @param seconds Time in seconds (clamped at 0).
 * @returns SRT-formatted timestamp.
 */
export function secondsToSrtTimestamp(seconds: number): string {
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

/**
 * Format a clock time for the processing screen ("01:23").
 *
 * @param seconds Time in seconds.
 * @returns "MM:SS" with zero padding.
 */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Clamp a number into [min, max].
 *
 * @param v Value.
 * @param min Lower bound.
 * @param max Upper bound.
 * @returns Clamped value.
 */
export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}
