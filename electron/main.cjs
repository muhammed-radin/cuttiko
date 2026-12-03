/**
 * Cuttiko desktop shell - Electron main process.
 *
 * Production: launches the Next.js standalone server (bundled into
 * resources/standalone by electron-builder `extraResources`) as a Node
 * child process on a free 127.0.0.1 port, then opens a BrowserWindow
 * pointed at it. All mutable state (DB, uploads, exports, installed
 * engines) lives in the OS user-data directory via CUTTIKO_DATA_DIR /
 * CUTTIKO_DB_FILE so the install folder stays read-only.
 *
 * Development: expects `npm run dev` on http://localhost:3000 and just
 * opens a window against it (override with CUTTIKO_DEV_SERVER_URL).
 */

const { app, BrowserWindow, Menu, dialog, shell } = require('electron');
const { spawn } = require('child_process');
const http = require('http');
const net = require('net');
const path = require('path');
const fs = require('fs');

const APP_ID = 'app.cuttiko.desktop';
const DEV_SERVER_URL = process.env.CUTTIKO_DEV_SERVER_URL || 'http://localhost:3000';
const SERVER_START_TIMEOUT_MS = 120 * 1000;
const DEV_SERVER_TIMEOUT_MS = 60 * 1000;
const PROBE_INTERVAL_MS = 300;
const PROBE_TIMEOUT_MS = 2000;
const LOG_MAX_BYTES = 5 * 1024 * 1024;

const isDev = !app.isPackaged;

/** @type {import('child_process').ChildProcess | null} */
let serverProcess = null;
/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {fs.WriteStream | null} */
let serverLog = null;
let serverLogFile = '';
let quitting = false;

function logServer(chunk) {
  const text = typeof chunk === 'string' ? chunk : chunk.toString();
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

/** Poll a URL until it answers or the deadline passes. */
async function waitForUrl(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !quitting) {
    if (await probe(url)) return true;
    await new Promise((r) => setTimeout(r, PROBE_INTERVAL_MS));
  }
  return false;
}

/** First-run: seed the SQLite database from the bundled empty template. */
function ensureDatabase(dataDir) {
  const dbFile = path.join(dataDir, 'cuttiko.db');
  if (!fs.existsSync(dbFile)) {
    const template = path.join(process.resourcesPath, 'standalone', 'prisma-template.db');
    try {
      if (fs.existsSync(template)) {
        fs.copyFileSync(template, dbFile);
        logServer(`[shell] seeded database from template -> ${dbFile}\n`);
      }
    } catch (err) {
      logServer(`[shell] failed to seed database: ${err && err.message ? err.message : err}\n`);
    }
  }
  return dbFile;
}

/** Spawn the bundled Next.js standalone server via Electron's Node runtime. */
function startServer(port) {
  const entry = path.join(process.resourcesPath, 'standalone', 'server.js');
  if (!fs.existsSync(entry)) {
    throw new Error(`Bundled server entry not found: ${entry}`);
  }
  const dataDir = app.getPath('userData');
  const dbFile = ensureDatabase(dataDir);

  const child = spawn(process.execPath, [entry], {
    cwd: dataDir,
    env: {
      ...process.env,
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
    if (!quitting && app.isReady()) {
      dialog.showErrorBox(
        'Cuttiko',
        `The Cuttiko backend stopped unexpectedly (exit ${code === null ? signal || 'unknown' : code}).\n\nLog file:\n${serverLogFile}`
      );
      app.quit();
    }
  });

  logServer(`[shell] bundled server starting on 127.0.0.1:${port}\n`);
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
        `Failed to load the app UI (${code} ${desc}).\nURL: ${failedUrl}\n\nLog file:\n${serverLogFile}`
      );
    }
  });

  if (isDev) {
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

  if (isDev) {
    const ready = await waitForUrl(DEV_SERVER_URL, DEV_SERVER_TIMEOUT_MS);
    if (!ready) {
      dialog.showErrorBox(
        'Cuttiko - development',
        `The Next.js dev server is not reachable at ${DEV_SERVER_URL}.\n\nStart it first:\n  npm run dev\n\nThen run: npm run electron:dev`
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
  let child;
  try {
    child = startServer(port);
  } catch (err) {
    dialog.showErrorBox(
      'Cuttiko',
      `Failed to launch the built-in server:\n${err && err.message ? err.message : err}\n\nLog file:\n${serverLogFile}`
    );
    app.quit();
    return;
  }
  serverProcess = child;

  const ready = await waitForUrl(`http://127.0.0.1:${port}`, SERVER_START_TIMEOUT_MS);
  if (!ready) {
    stopServer();
    dialog.showErrorBox(
      'Cuttiko',
      `The built-in server did not become ready within ${Math.round(SERVER_START_TIMEOUT_MS / 1000)}s.\n\nLog file:\n${serverLogFile}`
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
  if (!mainWindow && isDev && app.isReady()) createWindow(DEV_SERVER_URL);
});
