/**
 * Cuttiko desktop preload - exposes a minimal, safe bridge so the web UI
 * can detect that it runs inside the desktop shell.
 */

const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('cuttikoDesktop', {
  isDesktop: true,
  platform: process.platform,
  electron: process.versions.electron,
});
