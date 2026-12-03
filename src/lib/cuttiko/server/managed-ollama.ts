/**
 * Managed local Ollama server lifecycle.
 *
 * Cuttiko can RUN the user's Ollama server itself when it was installed
 * system-wide or placed into `.cuttiko/bin/ollama` by the in-app installer:
 *
 *   ollama serve   (env: OLLAMA_MODELS=.cuttiko/models/ollama, OLLAMA_HOST=…)
 *
 * The child process is tracked on globalThis (HMR-safe) and cleaned up on
 * SIGINT/SIGTERM. `ensureRunning` is used by the analysis pipeline and the
 * installer so a model pull never fails just because the server is down.
 *
 * Exports: managedOllama.
 */

import { spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import path from 'path';
import { BIN_DIR, OLLAMA_MODELS_DIR } from '../shared/constants';
import { logger } from './logger';

/** Runtime state of the managed server child. */
interface ManagedState {
  child: ChildProcess | null;
  /** Port the managed server was started on. */
  port: number;
  /** Monotonic start counter (invalidates stale health checks). */
  startedAt: number;
}

const g = globalThis as unknown as { __cuttikoManagedOllama?: ManagedState };
if (!g.__cuttikoManagedOllama) {
  g.__cuttikoManagedOllama = { child: null, port: 11434, startedAt: 0 };
}
const state = g.__cuttikoManagedOllama;

/** Find the ollama binary: PATH first, then .cuttiko/bin. */
async function locateOllamaBinary(): Promise<string | null> {
  const exe = process.platform === 'win32' ? 'ollama.exe' : 'ollama';
  const candidates: string[] = [path.join(BIN_DIR, exe)];
  try {
    const which = await new Promise<string | null>((resolve) => {
      let child;
      try {
        child = spawn('which', [exe], { stdio: ['ignore', 'pipe', 'pipe'] });
      } catch {
        resolve(null);
        return;
      }
      let out = '';
      child.stdout?.on('data', (d: Buffer) => {
        out += d.toString('utf8');
      });
      child.on('error', () => resolve(null));
      child.on('close', () => resolve(out.trim() || null));
    });
    if (which) candidates.push(which.split('\n')[0]);
  } catch {
    // which unavailable — skip.
  }
  for (const c of candidates) {
    try {
      if (fs.existsSync(/*turbopackIgnore: true*/ c)) {
        fs.accessSync(c, fs.constants.X_OK);
        return c;
      }
    } catch {
      // Not usable — try next candidate.
    }
  }
  return null;
}

/** Poll a health endpoint until it answers, with an overall deadline. */
async function waitUntilHealthy(url: string, deadlineMs: number): Promise<boolean> {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return true;
    } catch {
      // Not up yet — keep polling.
    }
    await new Promise((r) => setTimeout(r, 600));
  }
  return false;
}

/** Managed Ollama lifecycle facade. */
export const managedOllama = {
  /**
   * Whether Cuttiko currently owns a running `ollama serve` child.
   */
  isManagedRunning(): boolean {
    return state.child !== null && state.child.exitCode === null && !state.child.killed;
  },

  /** The managed child's PID when running, null otherwise. */
  pid(): number | null {
    return this.isManagedRunning() && state.child ? (state.child.pid ?? null) : null;
  },

  /**
   * Locate the ollama binary without starting anything.
   *
   * @returns Absolute binary path, or null.
   */
  async locateBinary(): Promise<string | null> {
    return locateOllamaBinary();
  },

  /**
   * Start the local Ollama server as a managed child process.
   *
   * @param port Port to bind (parsed from the configured URL; default 11434).
   * @returns true when the server became healthy.
   */
  async start(port = 11434): Promise<boolean> {
    if (this.isManagedRunning()) return true;
    const bin = await locateOllamaBinary();
    if (!bin) return false;

    await fs.promises.mkdir(OLLAMA_MODELS_DIR, { recursive: true }).catch(() => undefined);

    let child: ChildProcess;
    try {
      child = spawn(/*turbopackIgnore: true*/ bin, ['serve'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          OLLAMA_MODELS: OLLAMA_MODELS_DIR,
          OLLAMA_HOST: `127.0.0.1:${port}`,
        },
      });
    } catch (e) {
      logger.warn('managed-ollama: spawn failed', { error: String(e) });
      return false;
    }

    state.child = child;
    state.port = port;
    state.startedAt = Date.now();
    child.on('error', (err) => {
      logger.warn('managed-ollama: child error', { error: err.message });
      if (state.child === child) state.child = null;
    });
    child.on('close', (code) => {
      logger.info('managed-ollama: server exited', { code });
      if (state.child === child) state.child = null;
    });
    child.stdout?.on('data', () => undefined);
    child.stderr?.on('data', () => undefined);

    const healthy = await waitUntilHealthy(`http://127.0.0.1:${port}`, 20_000);
    if (!healthy) {
      logger.warn('managed-ollama: server did not become healthy in 20s');
      return false;
    }
    logger.info('managed-ollama: server healthy', { pid: child.pid, port });
    return true;
  },

  /**
   * Stop the managed server (only the one Cuttiko started).
   */
  stop(): void {
    if (state.child) {
      try {
        state.child.kill('SIGTERM');
      } catch {
        // Already gone.
      }
      state.child = null;
    }
  },

  /**
   * Ensure an Ollama server answers on `baseUrl`: healthy → true; otherwise
   * start a managed server when a binary is available. Best-effort — never
   * throws.
   *
   * @param baseUrl Configured Ollama URL (e.g. http://127.0.0.1:11434).
   * @returns Object describing what happened.
   */
  async ensureRunning(baseUrl: string): Promise<{ ok: boolean; managed: boolean }> {
    let port = 11434;
    try {
      const u = new URL(baseUrl);
      if (u.port) port = Number(u.port);
    } catch {
      // Keep default port.
    }

    // Already healthy (user-run server)?
    try {
      const res = await fetch(baseUrl, { signal: AbortSignal.timeout(2500) });
      if (res.ok) return { ok: true, managed: false };
    } catch {
      // Not reachable — try to start one.
    }

    const started = await managedOllama.start(port);
    return { ok: started, managed: started };
  },
};

/** Kill the managed server when the Node process dies. */
function registerCleanup(): void {
  const cleanup = (): void => {
    if (state.child) {
      try {
        state.child.kill('SIGTERM');
      } catch {
        // Already gone.
      }
    }
  };
  process.once('SIGINT', cleanup);
  process.once('SIGTERM', cleanup);
  process.once('exit', cleanup);
}
registerCleanup();
