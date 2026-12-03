/**
 * Highlight analysis service (LOCAL Ollama LLM). Uses the exact prompt
 * template from PROMPT §6.10, JSON-mode output against a user-run Ollama
 * server, one stricter retry on parse failure, and the mandatory post-filter:
 *   - drop clips with `end - start < minDuration * 0.8`
 *   - clamp `end = min(end, start + maxDuration)`
 *   - drop clips with `start < 0` or `end > videoDuration`
 *   - sort by score desc, slice to maxClips
 *   - zero remaining → one stricter retry → E_NO_CLIPS_FOUND
 *
 * When `engine.demoMode` is set, deterministic demo candidates are produced
 * instead (no server contact at all).
 *
 * Exports: analyzeService, postFilterClips, analyzeTranscript.
 */

import { CuttikoError } from '../shared/errors';
import { ANALYZE_CONFIG } from '../shared/presets';
import { ollamaService } from './ollama';
import { managedOllama } from './managed-ollama';
import { demoAnalyze } from './demo';
import type { ClipSettings, EngineConfig, RawClipSegment, Transcript } from '../shared/types';

/**
 * Build the §6.10 prompt (structure is contractual — do not paraphrase).
 *
 * @param params.maxClips Max clips to request.
 * @param params.minDuration Minimum clip length (s).
 * @param params.maxDuration Maximum clip length (s).
 * @param params.videoDuration Total video duration (s).
 * @param params.transcriptLines Formatted "[start-end] text" lines.
 * @param params.stricter Appends the retry admonition.
 * @returns The full prompt string.
 */
function buildPrompt(params: {
  maxClips: number;
  minDuration: number;
  maxDuration: number;
  videoDuration: number;
  transcriptLines: string;
  stricter?: boolean;
}): string {
  const { maxClips, minDuration, maxDuration, videoDuration, transcriptLines, stricter } = params;
  const base = `You are a video editor that selects short clips for social media.

Given a transcript of a video, choose up to ${maxClips} segments that would make engaging short clips.
Each clip MUST be between ${minDuration} and ${maxDuration} seconds long.
Prefer moments with a clear hook, emotion, reveal, or strong opinion.
Clips must not overlap each other.

Video total duration: ${videoDuration} seconds.

Transcript (each line: [start-end] text):
${transcriptLines}

Respond with ONLY valid JSON, no prose, matching this schema:
[
  { "start": <number seconds>, "end": <number seconds>, "title": "<short title>", "reason": "<one sentence>", "score": <0-1> }
]

Rules:
- "start" and "end" MUST be numbers with one decimal place.
- "end" - "start" MUST be within [${minDuration}, ${maxDuration}].
- "start" >= 0 and "end" <= ${videoDuration}.
- Return AT MOST ${maxClips} clips.
- Return clips sorted by "score" descending.
- If nothing qualifies, return [].`;
  return stricter
    ? `${base}\n\nYour previous response was not valid JSON. Return ONLY a JSON array, nothing else.`
    : base;
}

/**
 * Parse the LLM output into RawClipSegment[]. Tolerates an object wrapping
 * an `array`/`clips` key and ignores non-numeric junk entries.
 *
 * @param content Raw LLM text.
 * @returns Parsed candidate segments (possibly empty).
 */
function parseCandidates(content: string): RawClipSegment[] {
  const trimmed = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    const first = trimmed.indexOf('[');
    const last = trimmed.lastIndexOf(']');
    if (first === -1 || last <= first) throw new CuttikoError('E_OLLAMA_BAD_JSON', `unparsable: ${trimmed.slice(0, 200)}`);
    parsed = JSON.parse(trimmed.slice(first, last + 1));
  }
  if (Array.isArray(parsed)) return sanitizeList(parsed);
  if (typeof parsed === 'object' && parsed !== null) {
    const obj = parsed as Record<string, unknown>;
    for (const key of ['clips', 'segments', 'array', 'results']) {
      if (Array.isArray(obj[key])) return sanitizeList(obj[key] as unknown[]);
    }
  }
  throw new CuttikoError('E_OLLAMA_BAD_JSON', `not an array: ${trimmed.slice(0, 200)}`);
}

/**
 * Coerce one LLM item into a RawClipSegment, dropping malformed entries.
 *
 * @param list Raw parsed list.
 * @returns Valid-shaped candidates.
 */
function sanitizeList(list: unknown[]): RawClipSegment[] {
  const out: RawClipSegment[] = [];
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue;
    const o = item as Record<string, unknown>;
    const start = Number(o.start);
    const end = Number(o.end);
    const score = Number(o.score);
    const title = typeof o.title === 'string' ? o.title : '';
    const reason = typeof o.reason === 'string' ? o.reason : '';
    if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(score)) continue;
    if (!title && !reason) continue;
    out.push({
      start,
      end,
      title: title.slice(0, 120) || 'Untitled clip',
      reason: reason.slice(0, 300) || 'Highlighted moment.',
      score: Math.min(1, Math.max(0, score)),
    });
  }
  return out;
}

/**
 * The mandatory §6.10 post-filter. Pure function (unit-testable).
 *
 * @param candidates LLM candidates (any order).
 * @param settings Clip settings (min/max durations, maxClips).
 * @param videoDuration Total video duration (s).
 * @returns Filtered, clamped, sorted, capped segments.
 */
export function postFilterClips(
  candidates: RawClipSegment[],
  settings: Pick<ClipSettings, 'minDuration' | 'maxDuration' | 'maxClips'>,
  videoDuration: number,
): RawClipSegment[] {
  const kept: RawClipSegment[] = [];
  for (const c of candidates) {
    let { start, end } = c;
    if (start < 0) continue;
    if (end > videoDuration) end = videoDuration;
    if (end <= start) continue;
    if (end - start < settings.minDuration * 0.8) continue;
    end = Math.min(end, start + settings.maxDuration);
    kept.push({ ...c, start, end });
  }
  kept.sort((a, b) => b.score - a.score);
  return kept.slice(0, settings.maxClips);
}

/**
 * Ask the LOCAL Ollama LLM to analyze a transcript and return validated clip
 * candidates. In demo mode, deterministic demo candidates are returned.
 *
 * @param opts.transcript Full transcript.
 * @param opts.settings Clip settings.
 * @param opts.videoDuration Total video duration (s).
 * @param opts.engine Persisted engine configuration (Ollama URL/model, demo).
 * @param opts.signal Abort signal (checked between attempts).
 * @param opts.onProgress Called with (percent, detail).
 * @returns Post-filtered candidates sorted by score desc.
 * @throws CuttikoError (E_OLLAMA_OFFLINE / E_OLLAMA_NO_MODEL / E_OLLAMA_OOM /
 *   E_OLLAMA_BAD_JSON / E_NO_CLIPS_FOUND / E_CANCELLED).
 */
export async function analyzeTranscript(opts: {
  transcript: Transcript;
  settings: ClipSettings;
  videoDuration: number;
  engine: EngineConfig;
  signal?: AbortSignal;
  onProgress?: (percent: number, detail: string) => void;
}): Promise<RawClipSegment[]> {
  const { transcript, settings, videoDuration, engine, signal, onProgress } = opts;
  if (signal?.aborted) throw new CuttikoError('E_CANCELLED');

  // ── Demo mode: fully offline, deterministic output.
  if (engine.demoMode) {
    onProgress?.(15, 'Demo mode — generating sample highlights locally');
    await new Promise((r) => setTimeout(r, 600));
    if (signal?.aborted) throw new CuttikoError('E_CANCELLED');
    const demo = demoAnalyze(transcript, settings, videoDuration);
    onProgress?.(90, `Demo selected ${demo.length} highlight${demo.length === 1 ? '' : 's'}`);
    return demo;
  }

  // ── Local Ollama path.
  // Build transcript lines within the char budget, chronological order,
  // truncate the tail if over budget.
  const lines: string[] = transcript.segments.map(
    (s) => `[${s.start.toFixed(1)}-${s.end.toFixed(1)}] ${s.text}`,
  );
  let joined = lines.join('\n');
  if (joined.length > ANALYZE_CONFIG.maxTranscriptChars) {
    joined = joined.slice(0, ANALYZE_CONFIG.maxTranscriptChars);
    const lastNewline = joined.lastIndexOf('\n');
    if (lastNewline > 0) joined = joined.slice(0, lastNewline);
  }

  onProgress?.(8, 'Connecting to local Ollama');
  // Self-heal: when the server is down but an ollama binary exists (system
  // install or Cuttiko installer), start a managed `ollama serve` first.
  const health = await ollamaService.health(engine.ollamaUrl);
  if (!health.ok) {
    onProgress?.(8, 'Ollama not reachable — starting local server');
    await managedOllama.ensureRunning(engine.ollamaUrl);
  }
  const model = await ollamaService.resolveModel(engine.ollamaUrl, engine.ollamaModel);
  onProgress?.(15, `Asking ${model} (local) which moments are worth clipping`);

  const attempt = async (stricter: boolean): Promise<RawClipSegment[]> => {
    const prompt = buildPrompt({
      maxClips: settings.maxClips,
      minDuration: settings.minDuration,
      maxDuration: settings.maxDuration,
      videoDuration,
      transcriptLines: joined,
      ...(stricter ? { stricter: true } : {}),
    });
    const content = await ollamaService.chat(engine.ollamaUrl, model, prompt, {
      temperature: ANALYZE_CONFIG.temperature,
      signal,
    });
    const candidates = parseCandidates(content);
    onProgress?.(70, `${model} proposed ${candidates.length} candidate${candidates.length === 1 ? '' : 's'}`);
    const filtered = postFilterClips(candidates, settings, videoDuration);
    return filtered;
  };

  let result: RawClipSegment[] = [];
  try {
    result = await attempt(false);
  } catch (e) {
    if (signal?.aborted) throw new CuttikoError('E_CANCELLED');
    if (e instanceof CuttikoError && e.code === 'E_CANCELLED') throw e;
    // One stricter retry on any parse/empty failure.
    result = await attempt(true).catch(() => {
      throw e;
    });
  }

  if (result.length === 0) {
    // Zero after filtering → one stricter retry, then E_NO_CLIPS_FOUND.
    onProgress?.(85, 'No qualifying clips yet — retrying with stricter rules');
    const retry = await attempt(true).catch(() => []);
    if (retry.length === 0) {
      throw new CuttikoError(
        'E_NO_CLIPS_FOUND',
        `candidates=${result.length} after post-filter (minDuration=${settings.minDuration}, maxDuration=${settings.maxDuration})`,
      );
    }
    result = retry;
  }

  onProgress?.(95, `Selected ${result.length} highlight${result.length === 1 ? '' : 's'}`);
  return result;
}

/** Analysis facade (kept for interface parity with services style). */
export const analyzeService = { analyzeTranscript, postFilterClips };
