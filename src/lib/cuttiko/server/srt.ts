/**
 * SRT subtitle generation. Builds clip-relative SRT files from the transcript
 * segments overlapping the clip window, and exposes a content builder used
 * both on disk (burn-in / sidecar) and in the UI (transcript panel).
 *
 * Exports: buildSrtContent, writeSrtForClip.
 */

import fs from 'fs';
import { secondsToSrtTimestamp } from '../shared/format';
import type { TranscriptSegment } from '../shared/types';

/**
 * Split a string into caption-sized chunks (max chars per cue, breaking on
 * word boundaries).
 *
 * @param text Input text.
 * @param maxChars Max characters per cue.
 * @returns Array of caption strings (non-empty).
 */
function splitCaption(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if (cur.length === 0) cur = w;
    else if (cur.length + 1 + w.length <= maxChars) cur += ` ${w}`;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

/**
 * Build SRT content for a clip window from transcript segments.
 * Timestamps are re-based to the clip start (clip-relative), which is what
 * players and the burn-in filter expect.
 *
 * @param segments All transcript segments (source-absolute times).
 * @param clipStart Clip start in the source (s).
 * @param clipEnd Clip end in the source (s).
 * @param maxCharsPerCue Max caption chars per cue (default 84).
 * @returns Complete SRT file content (cues separated by blank lines).
 */
export function buildSrtContent(
  segments: TranscriptSegment[],
  clipStart: number,
  clipEnd: number,
  maxCharsPerCue = 84,
): string {
  const cues: Array<{ from: number; to: number; text: string }> = [];

  for (const seg of segments) {
    const s = Math.max(seg.start, clipStart);
    const e = Math.min(seg.end, clipEnd);
    if (e - s < 0.15) continue;
    const pieces = splitCaption(seg.text, maxCharsPerCue);
    if (pieces.length === 0) continue;
    const span = e - s;
    const step = span / pieces.length;
    for (let i = 0; i < pieces.length; i += 1) {
      cues.push({ from: s + i * step, to: s + (i + 1) * step, text: pieces[i] });
    }
  }

  const lines: string[] = [];
  cues.forEach((cue, i) => {
    lines.push(String(i + 1));
    lines.push(`${secondsToSrtTimestamp(cue.from - clipStart)} --> ${secondsToSrtTimestamp(cue.to - clipStart)}`);
    lines.push(cue.text);
    lines.push('');
  });
  return lines.join('\n');
}

/**
 * Generate the SRT file for a clip on disk.
 *
 * @param segments Transcript segments (source-absolute).
 * @param clipStart Clip start (s).
 * @param clipEnd Clip end (s).
 * @param srtPath Destination path.
 * @returns The SRT content written.
 * @throws CuttikoError forwarded from fs failures.
 */
export async function writeSrtForClip(
  segments: TranscriptSegment[],
  clipStart: number,
  clipEnd: number,
  srtPath: string,
): Promise<string> {
  const content = buildSrtContent(segments, clipStart, clipEnd);
  await fs.promises.writeFile(srtPath, content, 'utf8');
  return content;
}
