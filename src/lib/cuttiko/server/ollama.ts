/**
 * Ollama client — the LOCAL LLM engine behind highlight analysis.
 *
 * Talks to a user-run Ollama server (default http://127.0.0.1:11434) over
 * plain HTTP:
 *   - GET  /api/tags  → installed models
 *   - POST /api/chat  → JSON-mode completion (stream disabled)
 *
 * All failures map onto the §15 error codes (E_OLLAMA_OFFLINE / NO_MODEL /
 * OOM / BAD_JSON). No cloud service is involved anywhere.
 *
 * Exports: ollamaService.
 */

import { ANALYZE_CONFIG } from '../shared/presets';
import { CuttikoError } from '../shared/errors';
import type { OllamaModelInfo } from '../shared/types';

/** Strip a trailing slash so url + '/api/...' joins are always well-formed. */
function normalizeUrl(url: string): string {
  const trimmed = url.trim();
  if (!/^https?:\/\//.test(trimmed)) return `http://${trimmed}`;
  return trimmed.replace(/\/+$/, '');
}

/** Cache of the base URL that last answered, so every probe is consistent. */
const g = globalThis as unknown as {
  __cuttikoOllamaBase?: { key: string; base: string; at: number };
};
const BASE_CACHE_TTL_MS = 60_000;

/**
 * Candidate base URLs: the configured URL plus its loopback twin. `localhost`
 * can resolve to ::1 while Ollama binds 127.0.0.1 (and vice versa) — trying
 * both is what makes detection reliable on every OS.
 *
 * @param url Configured base URL.
 * @returns Candidate bases, configured URL first.
 */
function candidateBases(url: string): string[] {
  const base = normalizeUrl(url);
  const out = [base];
  if (/\/\/localhost(?::|\/|$)/i.test(base)) {
    out.push(base.replace(/\/\/localhost/i, '//127.0.0.1'));
  } else if (/\/\/127\.0\.0\.1(?::|\/|$)/.test(base)) {
    out.push(base.replace('//127.0.0.1', '//localhost'));
  }
  return out;
}

/**
 * Probe one base: GET /api/version first (canonical, returns JSON version),
 * then the human root page ("Ollama is running") as fallback.
 *
 * @param base Normalized base URL.
 * @param timeoutMs Per-request timeout.
 * @returns ok + version + first error seen (never throws).
 */
async function pingBase(base: string, timeoutMs: number): Promise<{ ok: boolean; version: string | null; error: string }> {
  let firstError = '';
  for (const p of ['/api/version', '/']) {
    try {
      const res = await fetch(`${base}${p}`, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { accept: 'application/json' },
      });
      if (res.ok) {
        const text = await res.text();
        let version: string | null = null;
        try {
          const body = JSON.parse(text) as { version?: string };
          if (typeof body.version === 'string') version = body.version;
        } catch {
          // Root page returns plain text — scrape the version.
        }
        if (!version) {
          const m = /version[:\s]+([0-9][^\s",}]*)/i.exec(text);
          version = m ? m[1] : null;
        }
        return { ok: true, version, error: '' };
      }
      if (!firstError) firstError = `HTTP ${res.status} from ${base}${p}`;
    } catch (e) {
      if (!firstError) firstError = e instanceof Error ? e.message : String(e);
    }
  }
  return { ok: false, version: null, error: firstError };
}

/** Remember which base answered (60 s cache, keyed by the configured URL). */
function rememberBase(url: string, base: string): void {
  g.__cuttikoOllamaBase = { key: normalizeUrl(url), base, at: Date.now() };
}

/**
 * Resolve the reachable base URL (tries both loopback spellings, 60 s cache).
 *
 * @param url Configured base URL.
 * @returns A working base, or null when nothing answers.
 */
async function resolveBase(url: string): Promise<string | null> {
  const key = normalizeUrl(url);
  const hit = g.__cuttikoOllamaBase;
  if (hit && hit.key === key && Date.now() - hit.at < BASE_CACHE_TTL_MS) return hit.base;
  for (const base of candidateBases(url)) {
    const ping = await pingBase(base, 2500);
    if (ping.ok) {
      rememberBase(url, base);
      return base;
    }
  }
  return null;
}

/** Health probe payload. */
export interface OllamaHealth {
  ok: boolean;
  version: string | null;
  error: string | null;
}

/** Options for a chat completion. */
export interface OllamaChatOptions {
  temperature?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const DEFAULT_CHAT_TIMEOUT_MS = 180_000;

/** Ollama service facade. */
export const ollamaService = {
  normalizeUrl,

  /**
   * Probe the local Ollama server. Tries /api/version then /, and falls back
   * between 127.0.0.1 and localhost when the configured host resolves to the
   * wrong loopback interface (the classic "Ollama is running but Cuttiko
   * says offline" bug).
   *
   * @param url Base URL (unnormalized accepted).
   * @param timeoutMs Probe timeout.
   * @returns Health snapshot; never throws.
   */
  async health(url: string, timeoutMs = 4000): Promise<OllamaHealth> {
    const candidates = candidateBases(url);
    const errors: string[] = [];
    for (const base of candidates) {
      const ping = await pingBase(base, Math.min(timeoutMs, 3000));
      if (ping.ok) {
        rememberBase(url, base);
        return { ok: true, version: ping.version, error: null };
      }
      errors.push(`${base}: ${ping.error}`);
    }
    return { ok: false, version: null, error: errors.join(' · ') };
  },

  /**
   * List models installed in Ollama (GET /api/tags).
   *
   * @param url Base URL (unnormalized accepted).
   * @returns Models sorted by name; empty when unreachable.
   */
  async listModels(url: string): Promise<OllamaModelInfo[]> {
    const base = await resolveBase(url);
    if (!base) return [];
    try {
      const res = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) return [];
      const body = (await res.json()) as { models?: Array<{ name?: string; size?: number }> };
      const models = Array.isArray(body.models) ? body.models : [];
      return models
        .filter((m) => typeof m.name === 'string' && m.name.length > 0)
        .map((m) => ({ name: m.name as string, sizeBytes: typeof m.size === 'number' ? m.size : 0 }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return [];
    }
  },

  /**
   * Run one JSON-mode chat completion against a local Ollama model.
   *
   * @param url Base URL.
   * @param model Model tag (e.g. "llama3.2:3b").
   * @param prompt The full user prompt.
   * @param opts Temperature / timeout / abort signal.
   * @returns The assistant message content.
   * @throws CuttikoError E_OLLAMA_OFFLINE / E_OLLAMA_NO_MODEL / E_OLLAMA_OOM / E_CANCELLED.
   */
  async chat(url: string, model: string, prompt: string, opts: OllamaChatOptions = {}): Promise<string> {
    const base = (await resolveBase(url)) ?? normalizeUrl(url);
    const timeoutSignal = AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_CHAT_TIMEOUT_MS);
    const signal = opts.signal
      ? AbortSignal.any([opts.signal, timeoutSignal])
      : timeoutSignal;

    let res: Response;
    try {
      res = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal,
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: prompt }],
          stream: false,
          format: 'json',
          think: false,
          options: {
            temperature: opts.temperature ?? ANALYZE_CONFIG.temperature,
            num_ctx: 8192,
          },
        }),
      });
    } catch (e) {
      if (opts.signal?.aborted) throw new CuttikoError('E_CANCELLED');
      const msg = e instanceof Error ? e.message : String(e);
      throw new CuttikoError('E_OLLAMA_OFFLINE', `${base}/api/chat failed: ${msg}`);
    }

    const raw = await res.text();
    if (!res.ok) {
      if (opts.signal?.aborted) throw new CuttikoError('E_CANCELLED');
      if (res.status === 404 || /not found/i.test(raw)) {
        throw new CuttikoError('E_OLLAMA_NO_MODEL', `HTTP ${res.status}: ${raw.slice(0, 300)}`);
      }
      if (/memory|oom|kv cache/i.test(raw)) {
        throw new CuttikoError('E_OLLAMA_OOM', raw.slice(0, 300));
      }
      throw new CuttikoError('E_OLLAMA_OFFLINE', `HTTP ${res.status}: ${raw.slice(0, 300)}`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new CuttikoError('E_OLLAMA_BAD_JSON', `unparsable envelope: ${raw.slice(0, 200)}`);
    }
    const content = (parsed as { message?: { content?: string } }).message?.content ?? '';
    if (typeof content !== 'string' || content.trim().length === 0) {
      throw new CuttikoError('E_OLLAMA_BAD_JSON', 'empty message content');
    }
    return content;
  },

  /**
   * Resolve which installed model to use: the configured one when present,
   * else the first installed model.
   *
   * @param url Base URL.
   * @param configured Configured tag ('' = auto).
   * @returns Resolved model tag.
   * @throws CuttikoError E_OLLAMA_OFFLINE / E_OLLAMA_NO_MODEL.
   */
  async resolveModel(url: string, configured: string): Promise<string> {
    const models = await ollamaService.listModels(url);
    if (models.length === 0) {
      const health = await ollamaService.health(url);
      if (!health.ok) {
        throw new CuttikoError('E_OLLAMA_OFFLINE', health.error ?? `no Ollama server at ${url}`);
      }
      throw new CuttikoError('E_OLLAMA_NO_MODEL', 'Ollama is running but no models are installed — run `ollama pull llama3.2`');
    }
    if (configured.length > 0) {
      const exact = models.find((m) => m.name === configured);
      if (exact) return exact.name;
      // Omitting the tag suffix means "latest" in Ollama — try that too.
      const base = configured.split(':')[0];
      const loose = models.find((m) => m.name.split(':')[0] === base);
      if (loose) return loose.name;
      throw new CuttikoError('E_OLLAMA_NO_MODEL', `model "${configured}" not installed (available: ${models.slice(0, 5).map((m) => m.name).join(', ')})`);
    }
    return models[0].name;
  },
};
