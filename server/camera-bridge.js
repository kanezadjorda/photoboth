/**
 * Camera bridge: exposes a Canon (or any libgphoto2-supported) camera over HTTP
 * so the browser kiosk can show live view and take full-resolution photos.
 *
 *   GET  /api/camera/status        -> { installed, connected, cameras, liveview, photoDir }
 *   GET  /api/camera/liveview      -> MJPEG stream (multipart/x-mixed-replace), use in <img src>
 *   POST /api/camera/capture       -> { file, url } of the full-resolution JPEG
 *   GET  /api/camera/photos/<file> -> the saved original
 *
 * The camera can only be held by one gphoto2 process at a time, so every camera
 * operation goes through one queue: capture stops live view, shoots, downloads,
 * then live view resumes for whoever is still watching.
 *
 * Requires the gphoto2 command-line tool (macOS: `brew install gphoto2`), or the
 * bundle from scripts/bundle-gphoto2-macos.sh (the Electron app ships one).
 *
 * Run standalone with `npm run camera`, or import startCameraBridge() (Electron).
 *
 * Environment (standalone):
 *   CAMERA_BRIDGE_PORT      port to listen on (default 3001, bound to 127.0.0.1)
 *   PHOTO_DIR               where originals are saved (default ./captures)
 *   GPHOTO2_BIN             gphoto2 executable (default "gphoto2" on PATH)
 *   GPHOTO2_CAPTURE_TARGET  optional capturetarget value, e.g. 0 = internal RAM, 1 = memory card
 */
import express from 'express';
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const IS_MAC = process.platform === 'darwin';

const LIVEVIEW_IDLE_STOP_MS = 3000;
const CAPTURE_TIMEOUT_MS = 30000;
const MAX_FRAME_BUFFER = 16 * 1024 * 1024;

const config = {
  port: 3001,
  host: '127.0.0.1',
  gphoto2: 'gphoto2',
  gphotoEnv: {}, // e.g. CAMLIBS / IOLIBS for a bundled libgphoto2
  photoDir: path.resolve('captures'),
  captureTarget: undefined,
  staticDir: null, // serve the built kiosk (dist/) from the same origin
};

const childEnv = () => ({ ...process.env, ...config.gphotoEnv });

const log = (...args) => console.log(`[camera ${new Date().toISOString()}]`, ...args);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function runGphoto(args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const opts = { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024, env: childEnv() };
    execFile(config.gphoto2, args, opts, (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr || stdout || '')
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(-4)
          .join(' | ');
        const wrapped = new Error(detail || err.message);
        wrapped.code = err.code;
        wrapped.killed = err.killed;
        reject(wrapped);
        return;
      }
      resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

function killQuietly(name) {
  return new Promise((resolve) => {
    execFile('killall', ['-9', name], () => resolve());
  });
}

/**
 * macOS starts its own PTP daemon (ptpcamerad; PTPCamera on older releases)
 * whenever a camera is plugged in, and it claims the USB interface before
 * gphoto2 can. It respawns on its own, so it is killed right before each claim.
 */
async function releaseMacPtpDaemon() {
  if (!IS_MAC) return;
  await killQuietly('ptpcamerad');
  await killQuietly('PTPCamera');
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// One queue for everything that claims the camera.
let cameraQueue = Promise.resolve();
function withCamera(task) {
  const run = cameraQueue.then(task, task);
  cameraQueue = run.catch(() => {});
  return run;
}

// ---------------------------------------------------------------------------
// Live view
// ---------------------------------------------------------------------------

const viewers = new Set();
let lvProc = null;
let lastFrame = null;
let idleStopTimer = null;
let restartTimer = null;
let restartAttempts = 0;

function sendFrame(res, frame) {
  if (res.writableNeedDrain) return; // slow client: drop this frame rather than buffer
  res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`);
  res.write(frame);
  res.write('\r\n');
}

function broadcast(frame) {
  lastFrame = frame;
  for (const res of viewers) sendFrame(res, frame);
}

/** Splits gphoto2's --stdout movie (back-to-back JPEGs) into frames. */
function createFrameParser(onFrame) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      const start = buf.indexOf(Buffer.from([0xff, 0xd8]));
      if (start < 0) {
        buf = buf.subarray(Math.max(0, buf.length - 1));
        return;
      }
      const end = buf.indexOf(Buffer.from([0xff, 0xd9]), start + 2);
      if (end < 0) {
        buf = buf.subarray(start);
        if (buf.length > MAX_FRAME_BUFFER) buf = Buffer.alloc(0);
        return;
      }
      onFrame(Buffer.from(buf.subarray(start, end + 2)));
      buf = buf.subarray(end + 2);
    }
  };
}

function spawnLiveview() {
  const proc = spawn(config.gphoto2, ['--capture-movie', '--stdout'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: childEnv(),
  });
  proc.intentionalStop = false;
  let stderrTail = '';
  let gotFrame = false;

  const parse = createFrameParser((frame) => {
    if (!gotFrame) {
      gotFrame = true;
      restartAttempts = 0;
      log('live view running');
    }
    broadcast(frame);
  });
  proc.stdout.on('data', parse);
  proc.stderr.on('data', (d) => {
    stderrTail = (stderrTail + d.toString()).slice(-600);
  });
  proc.on('error', (err) => log('live view failed to start:', err.message));
  proc.on('exit', (code, signal) => {
    if (lvProc === proc) lvProc = null;
    if (proc.intentionalStop) return;
    log(`live view exited (code ${code}, signal ${signal})`, stderrTail.trim().split('\n').slice(-2).join(' | '));
    scheduleLiveviewRestart();
  });
  lvProc = proc;
}

function scheduleLiveviewRestart() {
  if (viewers.size === 0 || restartTimer) return;
  restartAttempts += 1;
  const wait = Math.min(10000, 1000 * restartAttempts);
  restartTimer = setTimeout(() => {
    restartTimer = null;
    ensureLiveview();
  }, wait);
}

function ensureLiveview() {
  return withCamera(async () => {
    if (lvProc || viewers.size === 0) return;
    await releaseMacPtpDaemon();
    spawnLiveview();
  });
}

/** Must run inside withCamera(). Resolves once the camera is free. */
async function stopLiveviewNow() {
  const proc = lvProc;
  if (!proc) return;
  proc.intentionalStop = true;
  const exited = new Promise((resolve) => proc.once('exit', resolve));
  proc.kill('SIGINT'); // lets gphoto2 switch the camera out of live view cleanly
  const clean = await Promise.race([exited.then(() => true), delay(3000).then(() => false)]);
  if (!clean) {
    proc.kill('SIGKILL');
    await exited;
  }
  if (lvProc === proc) lvProc = null;
}

function stopLiveview() {
  return withCamera(stopLiveviewNow);
}

// ---------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------

function friendlyCaptureError(message) {
  if (/out of focus|focus/i.test(message)) {
    return `Kamera gagal fokus. Pastikan ada objek di depan lensa, cukup cahaya, atau pakai fokus manual. (${message})`;
  }
  if (/could not claim|claim the usb|in use|busy/i.test(message)) {
    return `Kamera sedang dipakai aplikasi lain (Photos, Image Capture, EOS Utility?). Tutup aplikasi itu lalu coba lagi. (${message})`;
  }
  if (/no camera found|could not detect|model not found|unknown model/i.test(message)) {
    return `Kamera tidak terdeteksi. Periksa kabel USB dan pastikan kamera menyala. (${message})`;
  }
  return message;
}

function capturePhoto() {
  return withCamera(async () => {
    await stopLiveviewNow();
    await releaseMacPtpDaemon();

    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const base = `${stamp}-${Math.random().toString(36).slice(2, 7)}`;
    const args = [
      '--capture-image-and-download',
      '--filename',
      path.join(config.photoDir, `${base}.%C`),
      '--force-overwrite',
    ];
    if (config.captureTarget !== undefined && config.captureTarget !== '') {
      args.unshift('--set-config', `capturetarget=${config.captureTarget}`);
    }

    const started = Date.now();
    try {
      await runGphoto(args, CAPTURE_TIMEOUT_MS);
    } catch (err) {
      throw new Error(friendlyCaptureError(err.message));
    }

    const files = (await fs.promises.readdir(config.photoDir)).filter((f) => f.startsWith(base));
    const jpg = files.find((f) => /\.jpe?g$/i.test(f));
    if (!jpg) {
      throw new Error(
        files.length
          ? 'Kamera hanya menyimpan RAW. Ubah kualitas gambar ke JPEG atau RAW+JPEG.'
          : 'Kamera memotret tetapi tidak ada file yang terunduh.'
      );
    }
    log(`captured ${jpg} in ${Date.now() - started} ms`);
    return { file: jpg, url: `/api/camera/photos/${encodeURIComponent(jpg)}` };
  });
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

function parseAutoDetect(stdout) {
  const lines = stdout.split('\n');
  const dash = lines.findIndex((l) => /^-{5,}/.test(l.trim()));
  return lines
    .slice(dash + 1)
    .map((l) => l.match(/^(.*?)\s+((?:usb|ptpip|serial|disk):\S*)\s*$/))
    .filter(Boolean)
    .map((m) => ({ model: m[1].trim(), port: m[2] }));
}

async function getStatus() {
  const status = {
    installed: true,
    connected: false,
    cameras: [],
    liveview: Boolean(lvProc),
    photoDir: config.photoDir,
    error: null,
  };
  try {
    const { stdout } = await runGphoto(['--auto-detect'], 8000);
    status.cameras = parseAutoDetect(stdout);
    status.connected = status.cameras.length > 0;
    if (!status.connected) status.error = 'Tidak ada kamera terhubung lewat USB.';
  } catch (err) {
    if (err.code === 'ENOENT') {
      status.installed = false;
      status.error = `gphoto2 tidak ditemukan (${config.gphoto2}). Jalankan: brew install gphoto2`;
    } else {
      status.error = err.message;
    }
  }
  return status;
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

function createApp() {
  const app = express();

  app.get('/api/camera/status', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await getStatus());
  });

  app.get('/api/camera/liveview', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Pragma: 'no-cache',
      Connection: 'keep-alive',
    });
    viewers.add(res);
    clearTimeout(idleStopTimer);
    if (lvProc && lastFrame) sendFrame(res, lastFrame);
    ensureLiveview();

    req.on('close', () => {
      viewers.delete(res);
      if (viewers.size === 0) {
        clearTimeout(idleStopTimer);
        idleStopTimer = setTimeout(() => {
          if (viewers.size === 0) stopLiveview();
        }, LIVEVIEW_IDLE_STOP_MS);
      }
    });
  });

  app.post('/api/camera/capture', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      res.json(await capturePhoto());
    } catch (err) {
      log('capture failed:', err.message);
      res.status(500).json({ error: err.message });
    } finally {
      if (viewers.size > 0) ensureLiveview();
    }
  });

  app.use('/api/camera/photos', express.static(config.photoDir, { maxAge: '1h' }));

  if (config.staticDir) app.use(express.static(config.staticDir));

  return app;
}

/**
 * Starts the bridge. Resolves once listening.
 * @param {Partial<typeof config>} options
 * @returns {Promise<{url: string, photoDir: string, close: () => Promise<void>}>}
 */
export function startCameraBridge(options = {}) {
  Object.assign(config, options);
  config.photoDir = path.resolve(config.photoDir);
  fs.mkdirSync(config.photoDir, { recursive: true });

  return new Promise((resolve, reject) => {
    const server = createApp().listen(config.port, config.host);
    server.once('error', reject);
    server.once('listening', () => {
      const url = `http://${config.host}:${config.port}`;
      log(`bridge listening on ${url}, gphoto2: ${config.gphoto2}, saving photos to ${config.photoDir}`);
      getStatus().then((s) => {
        if (!s.installed) log(s.error);
        else if (s.connected) log('camera detected:', s.cameras.map((c) => c.model).join(', '));
        else log('no camera detected yet:', s.error);
      });

      const close = async () => {
        for (const res of viewers) res.end();
        viewers.clear();
        clearTimeout(idleStopTimer);
        clearTimeout(restartTimer);
        await stopLiveview().catch(() => {});
        await new Promise((r) => {
          server.close(() => r());
          server.closeAllConnections?.();
        });
      };
      resolve({ url, photoDir: config.photoDir, close });
    });
  });
}

// Standalone: `node server/camera-bridge.js` / `npm run camera`
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const bridge = await startCameraBridge({
    port: Number(process.env.CAMERA_BRIDGE_PORT || 3001),
    gphoto2: process.env.GPHOTO2_BIN || 'gphoto2',
    photoDir: process.env.PHOTO_DIR || 'captures',
    captureTarget: process.env.GPHOTO2_CAPTURE_TARGET,
  });
  const shutdown = async () => {
    log('shutting down');
    setTimeout(() => process.exit(0), 3000).unref();
    await bridge.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
