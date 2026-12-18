/**
 * Electron shell for the photobooth kiosk (macOS).
 *
 * One process runs everything: the camera bridge (server/camera-bridge.js) with
 * the bundled gphoto2, and serves the built kiosk (dist/) on the same origin, so
 * the window just loads http://127.0.0.1:<port>/.
 */
import {
  app,
  BrowserWindow,
  Menu,
  dialog,
  ipcMain,
  powerSaveBlocker,
  shell,
  systemPreferences,
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startCameraBridge } from '../server/camera-bridge.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.join(__dirname, '..');

// Fixed port: the kiosk's settings and sessions live in localStorage, which is
// tied to the origin, so it must stay the same between launches.
const PORT = Number(process.env.PHOTOBOOTH_PORT || 37100);
const WINDOWED = process.env.PHOTOBOOTH_WINDOWED === '1';

// 4R / 4x6 in, in microns, for silent printing.
const PRINT_PAGE_SIZE = { width: 101600, height: 152400 };

let mainWindow = null;
let bridge = null;
let quitting = false;

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

/** Bundled gphoto2 first, then a Homebrew install, then PATH. */
function resolveGphoto2() {
  if (process.env.GPHOTO2_BIN) {
    return { bin: process.env.GPHOTO2_BIN, env: {}, source: 'GPHOTO2_BIN' };
  }
  const bundleDir = app.isPackaged
    ? path.join(process.resourcesPath, 'gphoto2')
    : path.join(APP_ROOT, 'vendor', 'gphoto2');
  const bundledBin = path.join(bundleDir, 'bin', 'gphoto2');
  if (fs.existsSync(bundledBin)) {
    return {
      bin: bundledBin,
      env: {
        CAMLIBS: path.join(bundleDir, 'camlibs'),
        IOLIBS: path.join(bundleDir, 'iolibs'),
      },
      source: 'bundled',
    };
  }
  for (const candidate of ['/usr/local/bin/gphoto2', '/opt/homebrew/bin/gphoto2']) {
    if (fs.existsSync(candidate)) return { bin: candidate, env: {}, source: 'homebrew' };
  }
  return { bin: 'gphoto2', env: {}, source: 'PATH' };
}

function buildMenu(photoDir) {
  const template = [
    { role: 'appMenu' },
    {
      label: 'Photobooth',
      submenu: [
        { label: 'Buka Folder Foto Asli', click: () => shell.openPath(photoDir) },
        { type: 'separator' },
        { label: 'Muat Ulang Kiosk', accelerator: 'CmdOrCtrl+R', click: () => mainWindow?.reload() },
        { role: 'togglefullscreen', label: 'Layar Penuh' },
        { type: 'separator' },
        { role: 'toggleDevTools', label: 'Developer Tools' },
      ],
    },
    { role: 'editMenu' },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow(url) {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 1024,
    minHeight: 700,
    fullscreen: !WINDOWED,
    backgroundColor: '#f9f9f9',
    title: 'Photobooth',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  const origin = new URL(url).origin;

  // Keep the kiosk on its own origin; links elsewhere (e.g. Google Drive) open in the browser.
  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (target === 'about:blank' || target.startsWith(origin)) return { action: 'allow' };
    if (/^https?:/i.test(target)) shell.openExternal(target);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, target) => {
    if (!target.startsWith(origin)) {
      event.preventDefault();
      if (/^https?:/i.test(target)) shell.openExternal(target);
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadURL(url);
}

ipcMain.handle('photobooth:print', (event, options = {}) => {
  return new Promise((resolve) => {
    event.sender.print(
      {
        silent: true,
        printBackground: true,
        margins: { marginType: 'none' },
        pageSize: PRINT_PAGE_SIZE,
        copies: Math.max(1, Number(options.copies) || 1),
      },
      (success, failureReason) => resolve({ success, failureReason: failureReason || null })
    );
  });
});

app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

app.whenReady().then(async () => {
  const gphoto2 = resolveGphoto2();
  const photoDir = process.env.PHOTO_DIR || path.join(app.getPath('pictures'), 'Photobooth');

  try {
    bridge = await startCameraBridge({
      port: PORT,
      gphoto2: gphoto2.bin,
      gphotoEnv: gphoto2.env,
      photoDir,
      captureTarget: process.env.GPHOTO2_CAPTURE_TARGET,
      staticDir: path.join(APP_ROOT, 'dist'),
    });
  } catch (err) {
    dialog.showErrorBox(
      'Photobooth tidak bisa dimulai',
      err.code === 'EADDRINUSE'
        ? `Port ${PORT} sedang dipakai aplikasi lain. Tutup aplikasi itu (misalnya Photobooth lain) lalu buka lagi.`
        : String(err.message || err)
    );
    app.exit(1);
    return;
  }
  console.log(`[photobooth] gphoto2 (${gphoto2.source}): ${gphoto2.bin}`);

  // Webcam fallback needs macOS camera permission; asks once.
  if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('camera') === 'not-determined') {
    systemPreferences.askForMediaAccess('camera').catch(() => {});
  }

  // A kiosk should not dim or sleep while waiting for guests.
  powerSaveBlocker.start('prevent-display-sleep');

  buildMenu(bridge.photoDir);
  createWindow(bridge.url);

  app.on('activate', () => {
    if (!mainWindow) createWindow(bridge.url);
  });
});

app.on('window-all-closed', () => {
  app.quit();
});

// Stop live view cleanly so the camera is not left locked.
app.on('before-quit', (event) => {
  if (quitting || !bridge) return;
  event.preventDefault();
  quitting = true;
  const forceQuit = setTimeout(() => app.exit(0), 4000);
  bridge
    .close()
    .catch(() => {})
    .finally(() => {
      clearTimeout(forceQuit);
      app.quit();
    });
});
