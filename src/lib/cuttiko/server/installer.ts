/**
 * Engine installer service — "Install via Cuttiko".
 *
 * Downloads official engine binaries/models from their upstream release
 * hosts (GitHub releases / HuggingFace / ollama.com) into the Cuttiko
 * workspace and wires them into the local engine discovery paths:
 *
 *   ffmpeg          → .cuttiko/bin/ffmpeg(.exe) + ffprobe
 *   ytdlp           → .cuttiko/bin/yt-dlp(.exe)
 *   whisper-bin     → .cuttiko/bin/whisper-cli (Windows prebuilt zip,
 *                     Linux/macOS guided build from source via git+cmake)
 *   whisper-model   → .cuttiko/models/ggml-*.bin (HuggingFace)
 *   ollama-server   → .cuttiko/bin/ollama (linux/macOS) or launches
 *                     OllamaSetup.exe (Windows)
 *   ollama-model    → `POST /api/pull` against the LOCAL Ollama server
 *
 * One install runs at a time; progress is broadcast on the `engine:install`
 * socket event; cancel is supported end-to-end (abort + child kill).
 *
 * Exports: installerService.
 */

import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import type { ReadableStream as NodeWebReadableStream } from 'stream/web';
import { decompress as zstdDecompress } from 'fzstd';
import { BIN_DIR, INSTALL_STAGING_DIR, MODELS_DIR, EVENT_NAMES } from '../shared/constants';
import { CuttikoError } from '../shared/errors';
import {
  INSTALL_TARGETS,
  OLLAMA_MODEL_CHOICES,
  WHISPER_MODEL_CHOICES,
  whisperModelUrl,
} from '../shared/installer';
import { emitEvent, ProgressThrottle } from './emitter';
import { logger } from './logger';
import { asCuttikoError } from '../shared/errors';
import { managedOllama } from './managed-ollama';
import { ollamaService } from './ollama';
import { settingsService } from './settings';
import { engineService } from './engine';
import type { EngineConfig, AppSettings } from '../shared/types';
import type { InstallTarget, InstallTaskState, SetupStatus } from '../shared/installer';

const WHISPER_CPP_VERSION = 'v1.8.2';
const OLLAMA_ASSET_BASE = 'https://github.com/ollama/ollama/releases/latest/download';

/** Spawn a short-lived helper command, collecting combined output. */
function runCmd(
  bin: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<{ code: number; output: string }> {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(bin, args, { cwd: opts.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      reject(e);
      return;
    }
    let out = '';
    let settled = false;
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          child.kill('SIGKILL');
        }, opts.timeoutMs)
      : null;
    const onAbort = (): void => {
      child.kill('SIGKILL');
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', (d: Buffer) => {
      out += d.toString('utf8');
    });
    child.stderr?.on('data', (d: Buffer) => {
      out += d.toString('utf8');
    });
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      reject(e);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ code: code ?? 1, output: out.slice(-2000) });
    });
  });
}

/** mkdir -p wrapper that never throws. */
async function ensureDir(dir: string): Promise<void> {
  await fs.promises.mkdir(dir, { recursive: true }).catch(() => undefined);
}

/** chmod 0o755 on POSIX; no-op on Windows. */
async function makeExecutable(p: string): Promise<void> {
  if (process.platform !== 'win32') {
    await fs.promises.chmod(p, 0o755).catch(() => undefined);
  }
}

/**
 * Download one URL to a file with byte-accurate progress.
 *
 * @param url Source URL (redirects are followed).
 * @param dest Absolute destination path.
 * @param opts Progress callback (received, total) and abort signal.
 */
async function downloadFile(
  url: string,
  dest: string,
  opts: {
    onProgress?: (received: number, total: number | null) => void;
    signal?: AbortSignal;
  },
): Promise<void> {
  let res: Response;
  try {
    res = await fetch(url, {
      signal: opts.signal,
      redirect: 'follow',
      headers: { 'user-agent': 'Cuttiko/1.0 (engine installer)' },
    });
  } catch (e) {
    if (opts.signal?.aborted) throw new CuttikoError('E_CANCELLED');
    throw new CuttikoError('E_DOWNLOAD_FAILED', `${url}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!res.ok || !res.body) {
    throw new CuttikoError('E_DOWNLOAD_FAILED', `${url}: HTTP ${res.status}`);
  }

  const totalHeader = res.headers.get('content-length');
  const total = totalHeader ? Number(totalHeader) : null;
  await ensureDir(path.dirname(dest));
  const file = fs.createWriteStream(dest);
  let received = 0;

  try {
    const nodeStream = Readable.fromWeb(res.body as unknown as NodeWebReadableStream<Uint8Array>);
    for await (const chunk of nodeStream) {
      if (opts.signal?.aborted) throw new CuttikoError('E_CANCELLED');
      const buf = chunk as Buffer;
      received += buf.length;
      file.write(buf);
      opts.onProgress?.(received, Number.isFinite(total) ? total : null);
    }
    await new Promise<void>((resolve, reject) => {
      file.end(() => resolve());
      file.on('error', reject);
    });
  } catch (e) {
    file.destroy();
    await fs.promises.rm(dest, { force: true }).catch(() => undefined);
    throw e;
  }
}

/**
 * Extract an archive into destDir (archive is deleted afterwards).
 * Supports .zip / .tar.xz / .tar.gz / .tgz / .tar.zst / .tar.
 */
async function extractArchive(archivePath: string, destDir: string, signal?: AbortSignal): Promise<void> {
  const lower = archivePath.toLowerCase();
  await ensureDir(destDir);

  if (lower.endsWith('.zip')) {
    if (process.platform === 'win32') {
      const { code, output } = await runCmd(
        'powershell.exe',
        ['-NoProfile', '-Command', `Expand-Archive -Force -LiteralPath '${archivePath}' -DestinationPath '${destDir}'`],
        { signal, timeoutMs: 300_000 },
      );
      if (code !== 0) throw new CuttikoError('E_EXTRACT_FAILED', `Expand-Archive: ${output}`);
      return;
    }
    const { code, output } = await runCmd('unzip', ['-o', archivePath, '-d', destDir], {
      signal,
      timeoutMs: 300_000,
    });
    if (code !== 0) {
      // Fall back to bsdtar, which also reads zip archives.
      const tar = await runCmd('tar', ['-xf', archivePath, '-C', destDir], { signal, timeoutMs: 300_000 });
      if (tar.code !== 0) throw new CuttikoError('E_EXTRACT_FAILED', `unzip: ${output || tar.output}`);
    }
    return;
  }

  if (lower.endsWith('.tar.zst') || lower.endsWith('.tzst')) {
    // Pure-JS zstd decompress → plain tar → extract. Works without a
    // system zstd binary (Linux user machines often lack one).
    try {
      const zipped = await fs.promises.readFile(archivePath);
      const tarBytes = zstdDecompress(new Uint8Array(zipped));
      const tarPath = archivePath.replace(/\.zst$/i, '').replace(/\.tar$/, '') + '.tar';
      await fs.promises.writeFile(tarPath, tarBytes);
      await extractArchive(tarPath, destDir, signal);
      await fs.promises.rm(tarPath, { force: true }).catch(() => undefined);
    } catch (e) {
      if (e instanceof CuttikoError) throw e;
      throw new CuttikoError('E_EXTRACT_FAILED', `zstd decompress: ${e instanceof Error ? e.message : String(e)}`);
    }
    return;
  }

  if (lower.endsWith('.tar.xz') || lower.endsWith('.txz')) {
    const { code, output } = await runCmd('tar', ['-xJf', archivePath, '-C', destDir], {
      signal,
      timeoutMs: 600_000,
    });
    if (code !== 0) throw new CuttikoError('E_EXTRACT_FAILED', `tar -xJf: ${output}`);
    return;
  }

  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz') || lower.endsWith('.tar')) {
    const { code, output } = await runCmd('tar', ['-xf', archivePath, '-C', destDir], {
      signal,
      timeoutMs: 600_000,
    });
    if (code !== 0) throw new CuttikoError('E_EXTRACT_FAILED', `tar: ${output}`);
    return;
  }

  throw new CuttikoError('E_EXTRACT_FAILED', `unsupported archive format: ${path.basename(archivePath)}`);
}

/**
 * Recursively find files matching `names` under root (breadth-first), and
 * copy them into destDir.
 *
 * @param root Directory to scan.
 * @param matches Predicate on the file name.
 * @param destDir Copy destination.
 * @returns Absolute paths of the copied files.
 */
async function findAndCopy(root: string, matches: (name: string) => boolean, destDir: string): Promise<string[]> {
  const copied: string[] = [];
  const stack: string[] = [root];
  let guard = 0;
  while (stack.length > 0 && guard < 4000) {
    guard += 1;
    const dir = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        stack.push(full);
      } else if (e.isFile() && matches(e.name)) {
        await ensureDir(destDir);
        await fs.promises.copyFile(full, path.join(destDir, e.name));
        await makeExecutable(path.join(destDir, e.name));
        copied.push(path.join(destDir, e.name));
      }
    }
  }
  return copied;
}

/** Check that a command exists on PATH and can run (e.g. `cmake --version`). */
async function toolAvailable(bin: string, versionArgs: string[] = ['--version']): Promise<boolean> {
  try {
    const { code } = await runCmd(bin, versionArgs, { timeoutMs: 8000 });
    return code === 0;
  } catch {
    return false;
  }
}

/** Install one target. Each function returns the human result detail. */
type InstallFn = (ctx: {
  signal: AbortSignal;
  report: (percent: number | null, detail: string, received?: number, total?: number | null) => void;
}) => Promise<string>;

const INSTALLERS: Record<InstallTarget, InstallFn> = {
  // ── ffmpeg ─────────────────────────────────────────────────────────
  ffmpeg: async ({ signal, report }) => {
    const platform = process.platform;
    const win = platform === 'win32' && process.arch === 'x64';
    const linuxX64 = platform === 'linux' && process.arch === 'x64';
    const linuxArm = platform === 'linux' && process.arch === 'arm64';
    if (platform === 'darwin') {
      throw new CuttikoError(
        'E_INSTALL_UNSUPPORTED',
        'Automatic ffmpeg install is not supported on macOS — run `brew install ffmpeg` (manual setup).',
      );
    }
    if (!win && !linuxX64 && !linuxArm) {
      throw new CuttikoError('E_INSTALL_UNSUPPORTED', `No prebuilt ffmpeg for ${platform}/${process.arch}`);
    }
    const asset = win
      ? 'ffmpeg-master-latest-win64-gpl.zip'
      : linuxArm
        ? 'ffmpeg-master-latest-linuxarm64-gpl.tar.xz'
        : 'ffmpeg-master-latest-linux64-gpl.tar.xz';
    const url = `https://github.com/BtbN/FFmpeg-Builds/releases/latest/download/${asset}`;
    const archive = path.join(INSTALL_STAGING_DIR, asset);
    report(null, `Downloading ${asset} (static build, ~90 MB)…`);
    await downloadFile(url, archive, {
      signal,
      onProgress: (r, t) => report(t ? Math.round((r / t) * 100) : null, 'Downloading ffmpeg…', r, t),
    });
    report(null, 'Extracting…');
    await extractArchive(archive, INSTALL_STAGING_DIR, signal);
    await fs.promises.rm(archive, { force: true }).catch(() => undefined);

    const exeExt = platform === 'win32' ? '.exe' : '';
    const copied = await findAndCopy(
      INSTALL_STAGING_DIR,
      (n) => n === `ffmpeg${exeExt}` || n === `ffprobe${exeExt}`,
      BIN_DIR,
    );
    await cleanupStaging();
    if (copied.length < 2) {
      throw new CuttikoError('E_INSTALL_FAILED', `archive did not contain ffmpeg/ffprobe (found ${copied.length})`);
    }
    return `ffmpeg + ffprobe installed to ${BIN_DIR}`;
  },

  // ── yt-dlp ─────────────────────────────────────────────────────────
  ytdlp: async ({ signal, report }) => {
    let asset: string;
    if (process.platform === 'win32') asset = 'yt-dlp.exe';
    else if (process.platform === 'darwin') asset = 'yt-dlp_macos';
    else if (process.arch === 'arm64') asset = 'yt-dlp_linux_aarch64';
    else asset = 'yt-dlp_linux';
    const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${asset}`;
    const dest = path.join(BIN_DIR, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
    report(null, `Downloading ${asset} (~40 MB)…`);
    await downloadFile(url, dest, {
      signal,
      onProgress: (r, t) => report(t ? Math.round((r / t) * 100) : null, 'Downloading yt-dlp…', r, t),
    });
    await makeExecutable(dest);
    // Verify it runs.
    const probe = await runCmd(dest, ['--version'], { signal, timeoutMs: 20_000 }).catch(() => ({ code: 1, output: '' }));
    if (probe.code !== 0) {
      throw new CuttikoError('E_INSTALL_FAILED', `downloaded yt-dlp failed to run: ${probe.output}`);
    }
    return `yt-dlp ${probe.output.trim().split('\n')[0]} installed to ${dest}`;
  },

  // ── whisper.cpp binary ─────────────────────────────────────────────
  'whisper-bin': async ({ signal, report }) => {
    if (process.platform === 'win32') {
      const url = `https://github.com/ggml-org/whisper.cpp/releases/download/${WHISPER_CPP_VERSION}/whisper-bin-x64.zip`;
      const archive = path.join(INSTALL_STAGING_DIR, 'whisper-bin-x64.zip');
      report(null, `Downloading whisper.cpp ${WHISPER_CPP_VERSION} prebuilt (Windows x64)…`);
      await downloadFile(url, archive, {
        signal,
        onProgress: (r, t) => report(t ? Math.round((r / t) * 100) : null, 'Downloading whisper.cpp…', r, t),
      });
      report(null, 'Extracting…');
      await extractArchive(archive, INSTALL_STAGING_DIR, signal);
      await fs.promises.rm(archive, { force: true }).catch(() => undefined);
      const copied = await findAndCopy(
        INSTALL_STAGING_DIR,
        (n) => n === 'whisper-cli.exe' || (n.endsWith('.dll') && !n.startsWith('test')),
        BIN_DIR,
      );
      await cleanupStaging();
      if (!copied.some((p) => p.endsWith('whisper-cli.exe'))) {
        throw new CuttikoError('E_INSTALL_FAILED', 'zip did not contain whisper-cli.exe');
      }
      return `whisper-cli installed to ${BIN_DIR}`;
    }

    // Linux/macOS: guided build from source (git clone + cmake).
    report(null, 'Checking build prerequisites (git, cmake, C compiler)…');
    const [git, cmake, cc] = await Promise.all([
      toolAvailable('git'),
      toolAvailable('cmake'),
      toolAvailable('cc') || toolAvailable('gcc') || toolAvailable('clang'),
    ]);
    const missing = [!git && 'git', !cmake && 'cmake', !cc && 'a C compiler (gcc/clang)'].filter(Boolean);
    if (missing.length > 0) {
      throw new CuttikoError(
        'E_INSTALL_FAILED',
        `Cannot build whisper.cpp — missing ${missing.join(', ')}. ` +
          (process.platform === 'darwin'
            ? 'Install with `brew install git cmake` and retry, or use manual setup.'
            : 'Install with `sudo apt install git cmake build-essential` and retry, or use manual setup.'),
      );
    }

    const srcDir = path.join(INSTALL_STAGING_DIR, 'whisper.cpp');
    await fs.promises.rm(srcDir, { recursive: true, force: true }).catch(() => undefined);
    report(null, `Cloning whisper.cpp ${WHISPER_CPP_VERSION}…`);
    const clone = await runCmd(
      'git',
      ['clone', '--depth', '1', '--branch', WHISPER_CPP_VERSION, 'https://github.com/ggml-org/whisper.cpp', srcDir],
      { signal, timeoutMs: 300_000 },
    );
    if (clone.code !== 0) throw new CuttikoError('E_INSTALL_FAILED', `git clone failed: ${clone.output}`);

    report(null, 'Configuring (cmake)…');
    const cfg = await runCmd(
      'cmake',
      ['-B', 'build', '-DCMAKE_BUILD_TYPE=Release', '-DWHISPER_BUILD_TESTS=OFF', '-DWHISPER_BUILD_BENCHMARKS=OFF', '-DGGML_OPENMP=OFF', '-DBUILD_SHARED_LIBS=OFF'],
      { cwd: srcDir, signal, timeoutMs: 180_000 },
    );
    if (cfg.code !== 0) throw new CuttikoError('E_INSTALL_FAILED', `cmake configure failed: ${cfg.output}`);

    report(null, `Building whisper-cli (${Math.max(2, os.cpus().length)} cores — a few minutes)…`);
    const build = await runCmd(
      'cmake',
      ['--build', 'build', '--target', 'whisper-cli', '--config', 'Release', '-j', String(Math.max(2, os.cpus().length))],
      { cwd: srcDir, signal, timeoutMs: 900_000 },
    );
    if (build.code !== 0) throw new CuttikoError('E_INSTALL_FAILED', `build failed: ${build.output}`);

    const suffix = '';
    const copied = await findAndCopy(srcDir, (n) => n === `whisper-cli${suffix}`, BIN_DIR);
    await fs.promises.rm(srcDir, { recursive: true, force: true }).catch(() => undefined);
    if (copied.length === 0) throw new CuttikoError('E_INSTALL_FAILED', 'built binary whisper-cli not found');
    return `whisper-cli installed to ${copied[0]}`;
  },

  // ── whisper ggml model ─────────────────────────────────────────────
  'whisper-model': async ({ signal, report }) => {
    const choice = WHISPER_MODEL_CHOICES.find((m) => m.file === installOptions.whisperModelFile);
    const file = choice?.file ?? 'ggml-base.bin';
    const label = choice?.label ?? file;
    const dest = path.join(/*turbopackIgnore: true*/ MODELS_DIR, file);
    report(null, `Downloading whisper ${label} model (${choice?.sizeLabel ?? '…'})…`);
    await downloadFile(whisperModelUrl(file), dest, {
      signal,
      onProgress: (r, t) => report(t ? Math.round((r / t) * 100) : null, `Downloading ${file}…`, r, t),
    });
    return `${file} installed to ${dest}`;
  },

  // ── Ollama server ──────────────────────────────────────────────────
  'ollama-server': async ({ signal, report }) => {
    const platform = process.platform;
    const darwin = platform === 'darwin';
    const linuxArm = platform === 'linux' && process.arch === 'arm64';

    if (platform === 'win32') {
      const url = `${OLLAMA_ASSET_BASE}/OllamaSetup.exe`;
      const dest = path.join(BIN_DIR, 'OllamaSetup.exe');
      report(null, 'Downloading OllamaSetup.exe (~700 MB)…');
      await downloadFile(url, dest, {
        signal,
        onProgress: (r, t) => report(t ? Math.round((r / t) * 100) : null, 'Downloading Ollama installer…', r, t),
      });
      report(null, 'Launching the Ollama installer — finish the setup wizard to continue.');
      try {
        const child = spawn(dest, [], { detached: true, stdio: 'ignore' });
        child.unref();
      } catch (e) {
        throw new CuttikoError('E_INSTALL_FAILED', `could not launch installer: ${String(e)}`);
      }
      return 'Ollama installer launched — finish the wizard, then click Re-check.';
    }

    if (darwin) {
      const url = `${OLLAMA_ASSET_BASE}/Ollama-darwin.zip`;
      const archive = path.join(INSTALL_STAGING_DIR, 'Ollama-darwin.zip');
      report(null, 'Downloading Ollama.app (~700 MB)…');
      await downloadFile(url, archive, {
        signal,
        onProgress: (r, t) => report(t ? Math.round((r / t) * 100) : null, 'Downloading Ollama…', r, t),
      });
      report(null, 'Extracting…');
      await extractArchive(archive, INSTALL_STAGING_DIR, signal);
      await fs.promises.rm(archive, { force: true }).catch(() => undefined);
      const app = await findAppBundle(INSTALL_STAGING_DIR);
      if (!app) throw new CuttikoError('E_INSTALL_FAILED', 'Ollama.app not found in the archive');
      report(null, 'Launching Ollama.app…');
      const open = await runCmd('open', [app], { signal, timeoutMs: 30_000 });
      if (open.code !== 0) throw new CuttikoError('E_INSTALL_FAILED', `could not launch Ollama.app: ${open.output}`);
      await cleanupStaging();
      return 'Ollama launched — it serves on 127.0.0.1:11434. Click Re-check.';
    }

    // Linux: tar.zst into .cuttiko/bin + managed serve.
    const asset = linuxArm ? 'ollama-linux-arm64.tar.zst' : 'ollama-linux-amd64.tar.zst';
    const url = `${OLLAMA_ASSET_BASE}/${asset}`;
    const archive = path.join(INSTALL_STAGING_DIR, asset);
    report(null, `Downloading Ollama for Linux (${asset}, ~1.3 GB — this takes a while)…`);
    await downloadFile(url, archive, {
      signal,
      onProgress: (r, t) => report(t ? Math.round((r / t) * 100) : null, 'Downloading Ollama…', r, t),
    });
    report(null, 'Decompressing (zstd) + extracting…');
    await extractArchive(archive, INSTALL_STAGING_DIR, signal);
    await fs.promises.rm(archive, { force: true }).catch(() => undefined);
    const copied = await findAndCopy(INSTALL_STAGING_DIR, (n) => n === 'ollama', BIN_DIR);
    await cleanupStaging();
    if (copied.length === 0) throw new CuttikoError('E_INSTALL_FAILED', 'archive did not contain the ollama binary');
    report(null, 'Starting local Ollama server…');
    const ok = await managedOllama.start(11434);
    if (!ok) logger.warn('installer: managed ollama did not become healthy (user can start it later)');
    return `ollama installed to ${copied[0]}${ok ? ' and server started' : ' — start it from Setup'}`;
  },

  // ── Ollama model pull ──────────────────────────────────────────────
  'ollama-model': async ({ signal, report }) => {
    const settings = await settingsService.all();
    const baseUrl = settings.engines.ollamaUrl;
    report(null, 'Ensuring the local Ollama server is running…');
    const running = await managedOllama.ensureRunning(baseUrl);
    if (!running.ok) {
      throw new CuttikoError(
        'E_OLLAMA_OFFLINE',
        `No Ollama server at ${baseUrl} — install Ollama first (Setup → Ollama) or run \`ollama serve\`.`,
      );
    }

    const choice = OLLAMA_MODEL_CHOICES.find((m) => m.tag === installOptions.ollamaModelTag);
    const tag = choice?.tag ?? 'llama3.2:3b';
    report(0, `Pulling ${tag} via local Ollama (${choice?.sizeLabel ?? '…'})…`);

    let res: Response;
    try {
      res = await fetch(`${ollamaService.normalizeUrl(baseUrl)}/api/pull`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: tag, stream: true }),
        signal,
      });
    } catch (e) {
      if (signal.aborted) throw new CuttikoError('E_CANCELLED');
      throw new CuttikoError('E_DOWNLOAD_FAILED', `pull request failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '');
      throw new CuttikoError('E_DOWNLOAD_FAILED', `Ollama pull HTTP ${res.status}: ${text.slice(0, 200)}`);
    }

    // NDJSON progress stream.
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let lastPercent = -1;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (signal.aborted) {
        try {
          await reader.cancel();
        } catch {
          // Stream already closed.
        }
        throw new CuttikoError('E_CANCELLED');
      }
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line.length === 0) continue;
        let msg: {
          status?: string;
          total?: number;
          completed?: number;
          error?: string;
        };
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.error) throw new CuttikoError('E_DOWNLOAD_FAILED', `Ollama pull: ${msg.error}`);
        if (typeof msg.total === 'number' && typeof msg.completed === 'number' && msg.total > 0) {
          const pct = Math.round((msg.completed / msg.total) * 100);
          if (pct !== lastPercent) {
            lastPercent = pct;
            report(pct, `Pulling ${tag} — ${pct}%`, msg.completed, msg.total);
          }
        } else if (msg.status) {
          report(null, msg.status);
        }
        if (msg.status === 'success') {
          // Auto-select the model when none is configured yet.
          if (settings.engines.ollamaModel.length === 0) {
            await settingsService
              .update({ engines: { ollamaModel: tag } } as unknown as Partial<AppSettings>)
              .catch(() => undefined);
          }
          return `${tag} pulled into the local Ollama model store`;
        }
      }
    }
    throw new CuttikoError('E_INSTALL_FAILED', 'pull stream ended without a success marker');
  },
};

/** Look for `*.app` bundles under root (macOS). */
async function findAppBundle(root: string): Promise<string | null> {
  const stack: string[] = [root];
  let guard = 0;
  while (stack.length > 0 && guard < 2000) {
    guard += 1;
    const dir = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory() && e.name.endsWith('.app')) return full;
      if (e.isDirectory()) stack.push(full);
    }
  }
  return null;
}

/** Remove leftover staging artifacts. */
async function cleanupStaging(): Promise<void> {
  await fs.promises.rm(INSTALL_STAGING_DIR, { recursive: true, force: true }).catch(() => undefined);
}

const g = globalThis as unknown as {
  __cuttikoInstaller?: {
    task: InstallTaskState | null;
    abort: AbortController | null;
    options: { whisperModelFile?: string; ollamaModelTag?: string };
  };
};
if (!g.__cuttikoInstaller) {
  g.__cuttikoInstaller = { task: null, abort: null, options: {} };
}
const inst = g.__cuttikoInstaller;
let installOptions = inst.options;

/** One-per-second-ish throttled progress broadcaster. */
const throttle = new ProgressThrottle(10);

/**
 * Map an install failure onto an actionable next step (better error
 * management for the Setup page — the user always knows what to try next).
 *
 * @param err The failure as a CuttikoError.
 * @returns A short hint, or '' when the message is already self-explanatory.
 */
function installHint(err: import('../shared/errors').CuttikoError): string {
  const text = `${err.code} ${err.message} ${err.debug ?? ''}`;
  if (/EACCES|EPERM|permission denied/i.test(text)) return 'Fix the folder permissions for .cuttiko, or use Manual install.';
  if (/ENOSPC|no space left/i.test(text)) return 'Free up disk space or pick a smaller model, then retry.';
  if (/ENOTFOUND|ECONNREFUSED|EAI_AGAIN|ETIMEDOUT|fetch failed|network/i.test(text)) return 'Check your internet connection and retry — or use Manual install.';
  if (/checksum|integrity/i.test(text)) return 'The download was corrupted — retry; if it keeps failing, download the file manually.';
  if (/unsupported|platform/i.test(text)) return 'Automatic install is not available on this system — use Manual install.';
  if (/cmake|make|compiler|build tools/i.test(text)) return 'Building from source needs cmake plus a compiler — Manual install lists the exact commands.';
  return 'Retry, or use Manual install to set it up yourself.';
}

/** Installer facade. */
export const installerService = {
  /**
   * Current install task snapshot (or null).
   */
  current(): InstallTaskState | null {
    return inst.task;
  },

  /**
   * Start installing one target. Rejects when another install is busy or
   * the target is unknown.
   *
   * @param target Install target.
   * @param options Target-specific options (model file / tag).
   * @returns The initial task state.
   * @throws CuttikoError E_INSTALL_BUSY / E_INVALID_PAYLOAD.
   */
  async start(
    target: InstallTarget,
    options: { whisperModelFile?: string; ollamaModelTag?: string } = {},
  ): Promise<InstallTaskState> {
    if (inst.task && inst.task.status === 'running') {
      throw new CuttikoError('E_INSTALL_BUSY', `an install of "${inst.task.target}" is already running`);
    }
    if (!INSTALL_TARGETS.some((t) => t.target === target)) {
      throw new CuttikoError('E_INVALID_PAYLOAD', `unknown install target: ${String(target)}`);
    }
    installOptions = options;
    inst.options = options;
    const abort = new AbortController();
    inst.abort = abort;

    const task: InstallTaskState = {
      target,
      status: 'running',
      percent: null,
      detail: 'Preparing…',
      receivedBytes: 0,
      totalBytes: null,
      updatedAt: new Date().toISOString(),
    };
    inst.task = task;
    throttle.flush(EVENT_NAMES.installProgress, task);
    logger.info('installer: start', { target });

    // Run async; caller polls / listens to events.
    void INSTALLERS[target]({
      signal: abort.signal,
      report: (percent, detail, received, total) => {
        task.percent = percent;
        task.detail = detail;
        task.receivedBytes = received ?? task.receivedBytes;
        task.totalBytes = total ?? task.totalBytes;
        task.updatedAt = new Date().toISOString();
        throttle.offer(EVENT_NAMES.installProgress, { ...task });
      },
    })
      .then(async (detail) => {
        task.status = 'done';
        task.percent = 100;
        task.detail = detail;
        task.resultPath = detail;
        task.updatedAt = new Date().toISOString();
        engineService.invalidate();
        throttle.flush(EVENT_NAMES.installProgress, { ...task });
        // Push fresh engine availability to every screen instantly.
        emitEvent(EVENT_NAMES.engineStatus, { reason: 'install-done', target });
        logger.info('installer: done', { target, detail });
      })
      .catch(async (e) => {
        const cancelled = e instanceof CuttikoError && e.code === 'E_CANCELLED';
        const err = asCuttikoError(e);
        task.status = cancelled ? 'cancelled' : 'error';
        task.percent = null;
        if (cancelled) {
          task.error = 'Installation cancelled.';
          task.detail = 'Installation cancelled.';
        } else {
          // Actionable message: friendly cause + hint + technical detail.
          const hint = installHint(err);
          task.error = [err.message, hint].filter(Boolean).join(' — ') + (err.debug ? `\n${err.debug}` : '');
          task.detail = 'Installation failed.';
        }
        task.updatedAt = new Date().toISOString();
        engineService.invalidate();
        throttle.flush(EVENT_NAMES.installProgress, { ...task });
        emitEvent(EVENT_NAMES.engineStatus, { reason: cancelled ? 'install-cancelled' : 'install-error', target });
        logger.warn('installer: failed', { target, error: task.error });
      });

    return { ...task };
  },

  /**
   * Cancel the running install (kill children, abort downloads).
   */
  cancel(): InstallTaskState | null {
    if (inst.abort && inst.task?.status === 'running') {
      inst.abort.abort();
      return { ...inst.task, detail: 'Cancelling…' };
    }
    return inst.task;
  },

  /**
   * Granular setup probe used by the Setup page.
   */
  async setupStatus(): Promise<SetupStatus> {
    const settings = await settingsService.all();
    const cfg = settings.engines;
    const status = await engineService.status(true);
    const sys = await engineService.detailProbe(cfg);

    const platform =
      process.platform === 'linux' || process.platform === 'darwin' || process.platform === 'win32'
        ? (process.platform as 'linux' | 'darwin' | 'win32')
        : 'other';

    return {
      ffmpeg: sys.ffmpeg,
      ffprobe: sys.ffprobe,
      ytdlp: sys.ytdlp,
      whisperBin: sys.whisperBin,
      whisperModel: sys.whisperModel,
      ollama: {
        ...sys.ollama,
        url: ollamaService.normalizeUrl(cfg.ollamaUrl),
        // Health-based (NOT status.llm): "running but no models yet" must
        // still show the SERVER step as Running so the model step guides next.
        reachable: sys.ollama.found,
        models: sys.ollama.models,
        binaryPresent: sys.ollama.binaryPresent,
        binaryPath: sys.ollama.binaryPath,
        managedRunning: managedOllama.isManagedRunning(),
      },
      platform: { os: platform, arch: process.arch },
      checkedAt: new Date().toISOString(),
    };
  },
};
