/**
 * Cuttiko desktop shell - Electron main process.
 *
 * Three run modes:
 *   - packaged  : installed/portable app. Spawns the Next.js standalone
 *                 server bundled at resources/standalone/server.js.
 *   - prod      : `electron . --prod` - runs the local production build
 *                 (.next/standalone/server.js) without packaging.
 *   - dev       : `electron .` - connects to `npm run dev` on :3000.
 *
 * All mutable state (DB, uploads, exports, installed engines) lives in the
 * OS user-data directory via CUTTIKO_DATA_DIR / CUTTIKO_DB_FILE so the
 * install folder stays read-only. Server output is kept in a ring buffer
 * and included in every error dialog for fast diagnosis.
 */

const { app, BrowserWindow, Menu, dialog, shell } = require('electron');
const { spawn } = require('child_process');
const http = require('http');
const net = require('net');
const path = require('path');
const fs = require('fs');

const APP_ID = 'app.cuttiko.desktop';
const DEV_SERVER_URL = process.env.CUTTIKO_DEV_SERVER_URL || 'http://localhost:3000';
const SERVER_START_TIMEOUT_MS = 90 * 1000;
const DEV_SERVER_TIMEOUT_MS = 90 * 1000;
const PROBE_INTERVAL_MS = 300;
const PROBE_TIMEOUT_MS = 2000;
const LOG_MAX_BYTES = 5 * 1024 * 1024;
const TAIL_LINES = 60;

const isDev = !app.isPackaged;
const prodFlag = process.argv.includes('--prod') || process.env.CUTTIKO_PROD === '1';
const projectServerEntry = path.join(app.getAppPath(), '.next', 'standalone', 'server.js');
const useEmbeddedServer = app.isPackaged || (prodFlag && fs.existsSync(projectServerEntry));

/** @type {import('child_process').ChildProcess | null} */
let serverProcess = null;
/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {fs.WriteStream | null} */
let serverLog = null;
let serverLogFile = '';
let quitting = false;
/** Ring buffer of the server's last output lines for error dialogs. */
const serverTail = [];

function pushTail(chunk) {
  const text = typeof chunk === 'string' ? chunk : chunk.toString();
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().length === 0) continue;
    serverTail.push(line);
    if (serverTail.length > TAIL_LINES) serverTail.shift();
  }
}

function tailText() {
  return serverTail.length > 0 ? serverTail.join('\n') : '(no server output captured)';
}

function logServer(chunk) {
  const text = typeof chunk === 'string' ? chunk : chunk.toString();
  pushTail(text);
  process.stdout.write(text);
  if (serverLog) {
    try {
      serverLog.write(text);
    } catch {
      // stream may be closed during shutdown - ignore
    }
  }
}

/** Append server output to <userData>/logs/server.log with light rotation. */
function openServerLog() {
  const dir = path.join(app.getPath('userData'), 'logs');
  try {
    fs.mkdirSync(dir, { recursive: true });
    serverLogFile = path.join(dir, 'server.log');
    try {
      if (fs.existsSync(serverLogFile) && fs.statSync(serverLogFile).size > LOG_MAX_BYTES) {
        fs.rmSync(serverLogFile, { force: true });
      }
    } catch {
      // rotation is best-effort
    }
    serverLog = fs.createWriteStream(serverLogFile, { flags: 'a' });
    serverLog.write(`\n===== ${new Date().toISOString()} - Cuttiko server session =====\n`);
  } catch {
    serverLog = null;
    serverLogFile = '(log file unavailable)';
  }
}

/** Pick an ephemeral loopback port for the embedded server. */
function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      srv.close(() => (port > 0 ? resolve(port) : reject(new Error('No free port available'))));
    });
  });
}

/** Single HTTP probe; resolves true on any non-5xx response. */
function probe(url, timeoutMs = PROBE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok) => {
      if (!settled) {
        settled = true;
        resolve(ok);
      }
    };
    try {
      const req = http.get(url, (res) => {
        res.resume();
        done(Boolean(res.statusCode && res.statusCode > 0 && res.statusCode < 500));
      });
      req.setTimeout(timeoutMs, () => {
        req.destroy();
        done(false);
      });
      req.on('error', () => done(false));
    } catch {
      done(false);
    }
  });
}

/** Poll a URL until it answers, the deadline passes, or the server dies. */
async function waitForUrl(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !quitting) {
    if (serverProcess === null && useEmbeddedServer) return false;
    if (await probe(url)) return true;
    await new Promise((r) => setTimeout(r, PROBE_INTERVAL_MS));
  }
  return false;
}

/** Resolve the bundled server entry for the current mode (null = dev). */
function serverEntry() {
  if (!useEmbeddedServer) return null;
  return app.isPackaged
    ? path.join(process.resourcesPath, 'standalone', 'server.js')
    : projectServerEntry;
}

/** First-run: seed the SQLite database from the bundled empty template. */
function ensureDatabase(dataDir, entry) {
  const dbFile = path.join(dataDir, 'cuttiko.db');
  if (!fs.existsSync(dbFile)) {
    const template = path.join(path.dirname(entry), 'prisma-template.db');
    try {
      if (fs.existsSync(template)) {
        fs.copyFileSync(template, dbFile);
        logServer(`[shell] seeded database from template -> ${dbFile}\n`);
      } else {
        logServer('[shell] no prisma-template.db found; server will create the DB file\n');
      }
    } catch (err) {
      logServer(`[shell] failed to seed database: ${err && err.message ? err.message : err}\n`);
    }
  }
  return dbFile;
}

/** Spawn the Next.js standalone server via Electron's Node runtime. */
function startServer(port) {
  const entry = serverEntry();
  if (!entry || !fs.existsSync(entry)) {
    throw new Error(
      entry
        ? `Bundled server entry not found: ${entry}`
        : 'No embedded server configured'
    );
  }
  const dataDir = app.getPath('userData');
  const dbFile = ensureDatabase(dataDir, entry);

  // Strip NODE_OPTIONS so host-side flags cannot break the child runtime.
  const { NODE_OPTIONS, ...restEnv } = process.env;

  const child = spawn(process.execPath, [entry], {
    cwd: dataDir,
    env: {
      ...restEnv,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      PORT: String(port),
      HOSTNAME: '127.0.0.1',
      CUTTIKO_DESKTOP: '1',
      CUTTIKO_DATA_DIR: dataDir,
      CUTTIKO_DB_FILE: dbFile,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  child.stdout && child.stdout.on('data', (d) => logServer(d));
  child.stderr && child.stderr.on('data', (d) => logServer(d));
  child.on('error', (err) => logServer(`[shell] server error: ${err && err.message ? err.message : err}\n`));
  child.on('exit', (code, signal) => {
    logServer(`[shell] server exited (code=${code === null ? '' : code} signal=${signal || ''})\n`);
    if (serverProcess === child) serverProcess = null;
    if (!quitting && mainWindow && !mainWindow.isDestroyed()) {
      dialog.showErrorBox(
        'Cuttiko',
        `The Cuttiko backend stopped unexpectedly (exit ${code === null ? signal || 'unknown' : code}).\n\nLast server output:\n${tailText()}\n\nLog file:\n${serverLogFile}`
      );
      app.quit();
    }
  });

  logServer(`[shell] embedded server starting on 127.0.0.1:${port} (${app.isPackaged ? 'packaged' : 'prod build'})\n`);
  return child;
}

/** Terminate the embedded server and close the log stream. */
function stopServer() {
  quitting = true;
  const child = serverProcess;
  serverProcess = null;
  if (child && child.exitCode === null && !child.killed) {
    try {
      child.kill();
    } catch {
      // already gone
    }
  }
  if (serverLog) {
    try {
      serverLog.end();
    } catch {
      // ignore
    }
    serverLog = null;
  }
}

/** Window icon (unpacked copy so Chromium can read it outside asar). */
function appIconPath() {
  const p = path.join(__dirname, '..', 'build', 'icon.png');
  return p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
}

function createWindow(url) {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    show: false,
    title: 'Cuttiko',
    autoHideMenuBar: true,
    ...(process.platform === 'linux' ? { icon: appIconPath() } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (mainWindow) mainWindow.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//i.test(target)) shell.openExternal(target);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('did-fail-load', (_event, code, desc, failedUrl) => {
    if (!quitting && code !== -3) {
      dialog.showErrorBox(
        'Cuttiko',
        `Failed to load the app UI (${code} ${desc}).\nURL: ${failedUrl}\n\nLast server output:\n${tailText()}\n\nLog file:\n${serverLogFile}`
      );
    }
  });

  if (isDev && !useEmbeddedServer) {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }

  mainWindow.loadURL(url).catch((err) => {
    dialog.showErrorBox('Cuttiko', `Could not load ${url}: ${err && err.message ? err.message : err}`);
    app.quit();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

async function bootstrap() {
  Menu.setApplicationMenu(null);
  app.setAppUserModelId(APP_ID);

  if (!useEmbeddedServer) {
    // Dev mode: wait for the Next.js dev server.
    const ready = await waitForUrl(DEV_SERVER_URL, DEV_SERVER_TIMEOUT_MS);
    if (!ready) {
      dialog.showErrorBox(
        'Cuttiko - development',
        `The Next.js dev server is not reachable at ${DEV_SERVER_URL}.\n\nStart it first:\n  npm run dev\n\nThen run: npm run electron:dev\n\n(To run the production build without packaging, use: npm run electron:start)`
      );
      app.quit();
      return;
    }
    createWindow(DEV_SERVER_URL);
    return;
  }

  let port;
  try {
    port = await pickFreePort();
  } catch (err) {
    dialog.showErrorBox('Cuttiko', `Could not allocate a local port: ${err && err.message ? err.message : err}`);
    app.quit();
    return;
  }

  openServerLog();
  try {
    serverProcess = startServer(port);
  } catch (err) {
    dialog.showErrorBox(
      'Cuttiko',
      `Failed to launch the built-in server:\n${err && err.message ? err.message : err}\n\nLast server output:\n${tailText()}\n\nLog file:\n${serverLogFile}`
    );
    app.quit();
    return;
  }

  const ready = await waitForUrl(`http://127.0.0.1:${port}`, SERVER_START_TIMEOUT_MS);
  if (!ready) {
    const earlyExit = serverProcess === null;
    stopServer();
    dialog.showErrorBox(
      'Cuttiko',
      earlyExit
        ? `The built-in server exited before becoming ready.\n\nLast server output:\n${tailText()}\n\nLog file:\n${serverLogFile}`
        : `The built-in server did not become ready within ${Math.round(SERVER_START_TIMEOUT_MS / 1000)}s.\n\nLast server output:\n${tailText()}\n\nLog file:\n${serverLogFile}`
    );
    app.quit();
    return;
  }

  createWindow(`http://127.0.0.1:${port}`);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(bootstrap).catch((err) => {
    dialog.showErrorBox('Cuttiko', `Startup failed: ${err && err.message ? err.message : err}`);
    app.quit();
  });
}

app.on('before-quit', () => stopServer());

app.on('window-all-closed', () => app.quit());

app.on('activate', () => {
  if (!mainWindow && !useEmbeddedServer && app.isReady()) createWindow(DEV_SERVER_URL);
});
