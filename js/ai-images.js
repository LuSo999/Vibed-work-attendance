// Obrázky pro AI import: načtení se správnou orientací (EXIF), výřez a zmenšení na JPEG.
// Výřez je v poměrných souřadnicích 0–1 vůči orientovanému obrázku, takže nezávisí na
// velikosti náhledu ani na rozlišení fotky.

/** Delší strana posílaného obrázku. Screenshoty a fotky monitoru potřebují čitelné drobné číslice. */
export const MAX_SIDE = 2000;
export const MAX_IMAGES = 10;
export const FULL_CROP = Object.freeze({ x: 0, y: 0, w: 1, h: 1 });
const MIN_CROP = 0.05;

/** Načte soubor jako ImageBitmap otočený podle EXIF (fotky z mobilu). */
export async function loadImage(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch { /* starší prohlížeč – níže přes <img> */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

const sizeOf = (src) => ({ w: src.width ?? src.naturalWidth, h: src.height ?? src.naturalHeight });

/** Omezí výřez do obrázku a na minimální velikost. */
export function clampCrop({ x, y, w, h }) {
  const cw = Math.min(1, Math.max(MIN_CROP, w));
  const ch = Math.min(1, Math.max(MIN_CROP, h));
  return {
    x: Math.min(1 - cw, Math.max(0, x)),
    y: Math.min(1 - ch, Math.max(0, y)),
    w: cw,
    h: ch,
  };
}

export const isFullCrop = (c) => c.x <= 0.001 && c.y <= 0.001 && c.w >= 0.999 && c.h >= 0.999;

/**
 * Vyřízne oblast z originálních pixelů a teprve pak zmenší (zachová čitelnost).
 * @returns {Promise<{ mediaType: 'image/jpeg', data: string, width: number, height: number }>}
 */
export async function renderForAi(source, crop = FULL_CROP, maxSide = MAX_SIDE) {
  const { w: iw, h: ih } = sizeOf(source);
  const c = clampCrop(crop);
  const sx = Math.round(c.x * iw);
  const sy = Math.round(c.y * ih);
  const sw = Math.max(1, Math.round(c.w * iw));
  const sh = Math.max(1, Math.round(c.h * ih));
  const scale = Math.min(1, maxSide / Math.max(sw, sh));
  const width = Math.round(sw * scale);
  const height = Math.round(sh * scale);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; // průhledné PNG → bílé pozadí v JPEG
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, width, height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
  const data = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  return { mediaType: 'image/jpeg', data, width, height };
}

/** Malý náhled (data URL) pro mřížku obrázků. */
export async function thumbnail(source, crop = FULL_CROP) {
  const r = await renderForAi(source, crop, 320);
  return `data:${r.mediaType};base64,${r.data}`;
}

/** Plný náhled orientovaného obrázku pro editor výřezu (object URL, uvolnit přes revoke). */
export async function previewUrl(source) {
  const { w, h } = sizeOf(source);
  const scale = Math.min(1, 1600 / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  return URL.createObjectURL(blob);
}
