/**
 * Demo pipeline — a deterministic, fully OFFLINE stand-in for the local
 * engines. Enabled from Settings → Engines → "Demo mode". It exists so the
 * complete UI flow (transcribe → analyze → cut → results → export) can be
 * previewed before Ollama / whisper.cpp are installed, and for CI testing.
 *
 * It fabricates:
 *   - a transcript of plausible narration spanning the video duration
 *   - highlight candidates selected from that transcript via the same
 *     post-filter contract used for real LLM output
 *
 * Exports: demoTranscribe, demoAnalyze.
 */

import { postFilterClips } from './analyze';
import { CuttikoError } from '../shared/errors';
import type { ClipSettings, RawClipSegment, Transcript, TranscriptSegment } from '../shared/types';

/** Narration sentences used to fabricate the demo transcript. */
const DEMO_SENTENCES: readonly string[] = [
  'Here is the part most people get wrong, and fixing it changes everything about your results.',
  'Let me show you exactly how this works with a simple example you can try today.',
  'The surprising thing is that nobody talks about this trick, even though it saves hours.',
  'I spent years doing this the hard way before I finally understood the pattern behind it.',
  'If you remember one thing from this video, make it this rule about preparation.',
  'This is where the big reveal happens, and it is honestly a little ridiculous.',
  'Watch what happens the moment we apply the change to the second version.',
  'Most tutorials skip this step, which is exactly why their versions fall apart.',
  'The data backs this up: the difference is night and day once you compare both sides.',
  'That moment right there is the entire secret condensed into a single decision.',
  'Before we wrap up, here is the one mistake I still see beginners make every time.',
  'Try it for a week and you will notice the difference in your own workflow immediately.',
];

/**
 * Build a deterministic demo transcript spanning the video duration.
 * Segments are ~9 s long and narrate plausible hook/reveal content.
 *
 * @param durationSec Total video duration (s).
 * @returns A Transcript whose segments cover [0, durationSec].
 */
export function demoTranscribe(durationSec: number): Transcript {
  const segments: TranscriptSegment[] = [];
  const segLen = 9;
  const count = Math.max(3, Math.min(200, Math.ceil(durationSec / segLen)));
  for (let i = 0; i < count; i += 1) {
    const start = (i * durationSec) / count;
    const end = ((i + 1) * durationSec) / count;
    const text = DEMO_SENTENCES[i % DEMO_SENTENCES.length];
    segments.push({ start: Math.round(start * 10) / 10, end: Math.round(end * 10) / 10, text });
  }
  return {
    language: 'en',
    segments,
    elapsedMs: 400,
  };
}

/**
 * Build deterministic demo highlight candidates from a demo transcript and
 * run them through the same mandatory post-filter as real LLM output.
 *
 * @param transcript Demo transcript.
 * @param settings Clip settings (min/max durations, maxClips).
 * @param videoDuration Total video duration (s).
 * @returns Post-filtered candidates sorted by score desc.
 * @throws CuttikoError E_NO_CLIPS_FOUND when nothing qualifies.
 */
export function demoAnalyze(
  transcript: Transcript,
  settings: ClipSettings,
  videoDuration: number,
): RawClipSegment[] {
  const usable = Math.max(videoDuration, 10);
  const span = Math.min(settings.maxDuration, Math.max(settings.minDuration, Math.min(45, usable / 4)));
  const maxClips = Math.max(1, Math.min(settings.maxClips, 4));

  const candidates: RawClipSegment[] = [];
  const titles = [
    'The hook moment',
    'The big reveal',
    'The key insight',
    'The final tip',
  ];
  const reasons = [
    'Strong opening statement with a clear promise.',
    'Emotional peak and the most quotable line of the section.',
    'Dense, actionable advice that stands on its own.',
    'Memorable closing thought that invites a rewatch.',
  ];

  for (let i = 0; i < maxClips; i += 1) {
    const anchor = ((i + 0.5) / maxClips) * usable;
    const start = Math.max(0, Math.min(usable - span, anchor - span / 2));
    const end = Math.min(usable, start + span);
    candidates.push({
      start: Math.round(start * 10) / 10,
      end: Math.round(end * 10) / 10,
      title: titles[i % titles.length],
      reason: reasons[i % reasons.length],
      score: Math.round((0.95 - i * 0.08) * 100) / 100,
    });
  }

  const filtered = postFilterClips(candidates, settings, videoDuration);
  if (filtered.length === 0) {
    throw new CuttikoError('E_NO_CLIPS_FOUND', 'demo produced no qualifying windows');
  }
  return filtered;
}
