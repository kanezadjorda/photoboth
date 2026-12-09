/**
 * Client for the local DSLR camera bridge (server/camera-bridge.js).
 * Requests go to /api/camera, which Vite proxies to the bridge.
 */

const BASE = '/api/camera';

export function liveviewUrl(nonce = Date.now()) {
  return `${BASE}/liveview?t=${nonce}`;
}

/**
 * @returns {Promise<{installed: boolean, connected: boolean, cameras: {model: string, port: string}[], error: string|null}>}
 */
export async function getCameraStatus() {
  let res;
  try {
    res = await fetch(`${BASE}/status`, { cache: 'no-store' });
  } catch {
    throw new Error('Server kamera tidak berjalan. Jalankan: npm run camera');
  }
  if (!res.ok) {
    throw new Error(
      res.status === 502 || res.status === 504 || res.status === 404
        ? 'Server kamera tidak berjalan. Jalankan: npm run camera'
        : `Server kamera error (HTTP ${res.status})`
    );
  }
  return res.json();
}

/**
 * Shoots a photo on the camera and returns where the saved original is served.
 * @returns {Promise<{file: string, url: string}>}
 */
export async function captureWithCamera() {
  const res = await fetch(`${BASE}/capture`, { method: 'POST', cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Gagal memotret (HTTP ${res.status})`);
  return data;
}

/**
 * Loads the full-resolution original and returns a JPEG data URL scaled so its
 * long edge is at most maxEdge. The original stays on disk in PHOTO_DIR; the
 * session keeps this smaller copy, which is still more than a 300 DPI slot needs.
 */
export function loadPhotoAsDataUrl(url, { maxEdge = 1920, mirror = false, quality = 0.92 } = {}) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.round(img.naturalWidth * scale);
      const h = Math.round(img.naturalHeight * scale);
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas tidak tersedia'));
        return;
      }
      if (mirror) {
        ctx.translate(w, 0);
        ctx.scale(-1, 1);
      }
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => reject(new Error('Foto dari kamera gagal dimuat'));
    img.src = url;
  });
}
