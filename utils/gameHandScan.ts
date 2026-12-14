/**
 * Hand-row reader for a game screen (as opposed to a photo of a real table).
 *
 * The 13-Tiles layout keeps 13 hand tiles in one touching row at the bottom plus a separated
 * draw on the right, so the row is found by pixel geometry instead of by absolute coordinates:
 * that survives any screen size, and a raised (held) tile is handled by measuring its own top.
 * A gap inside the row is reported separately so it cannot silently become a 13-tile analysis.
 */
import type { ScreenshotTile } from './mcrScreenshot';
import { loadVerifiedGameGlyphs, readGameTileFace } from './gameTileFaces';

/** Frames are scaled to this width before scanning; tile size is then comparable across devices. */
export const SCAN_WIDTH = 1600;

export interface HandSlot {
  center: number;
  top: number;
  width: number;
  height: number;
}

const paleAt = (data: Uint8ClampedArray, x: number, y: number, width: number): boolean => {
  const i = (y * width + x) * 4;
  const r = data[i], g = data[i + 1], b = data[i + 2];
  // The same ivory face looks cream in screencap and amber in MediaProjection JPEGs.
  // A muted blue channel distinguishes both from the saturated green backs and yellow UI.
  return r > 125 && g > 110 && b > 75 && g < r * 1.13 && b > r * 0.43;
};

const runs = (on: Uint8Array, minLength: number): Array<[number, number]> => {
  const out: Array<[number, number]> = [];
  let start = -1;
  for (let x = 0; x < on.length; x++) {
    if (on[x] && start < 0) start = x;
    else if (!on[x] && start >= 0) {
      if (x - start >= minLength) out.push([start, x - 1]);
      start = -1;
    }
  }
  if (start >= 0 && on.length - start >= minLength) out.push([start, on.length - 1]);
  return out;
};

/**
 * Locate every hand tile in one decoded frame. The bottom band is the only row range where a
 * third of the pixels are tile ivory; touching tiles are separated by their dark side seams.
 */
export const scanHandSlots = (data: Uint8ClampedArray, width: number, height: number): HandSlot[] => {
  let y0 = -1, y1 = -1;
  for (let y = Math.floor(height * 0.6); y < height; y++) {
    let count = 0;
    for (let x = 0; x < width; x++) if (paleAt(data, x, y, width)) count++;
    if (count > width * 0.3) {
      if (y0 < 0) y0 = y;
      y1 = y;
    }
  }
  if (y0 < 0) throw new Error('没在画面底部找到手牌行，请回到牌桌再识别');
  const bandHeight = y1 - y0 + 1;

  const columns = new Int32Array(width);
  for (let x = 0; x < width; x++) {
    let count = 0;
    for (let y = y0; y <= y1; y++) if (paleAt(data, x, y, width)) count++;
    columns[x] = count;
  }
  const on = new Uint8Array(width);
  for (let x = 0; x < width; x++) on[x] = columns[x] > bandHeight * 0.25 ? 1 : 0;
  const raw = runs(on, Math.max(4, Math.round(width * 0.005)));
  if (!raw.length) throw new Error('没在画面底部找到手牌行，请回到牌桌再识别');

  // Above the printed symbols, neighbouring faces have an even strip of ivory with dark seams.
  // A raised tile can interrupt this strip, so use the median of whole-width runs.
  const upperRow = y0 + Math.floor(bandHeight * 0.06);
  const strip = new Uint8Array(width);
  for (let x = 0; x < width; x++) strip[x] = paleAt(data, x, upperRow, width) ? 1 : 0;
  const wholeFaces = runs(strip, Math.max(1, Math.round(bandHeight * 0.4)))
    .map(([left, right]) => right - left + 1)
    .filter(w => w <= bandHeight * 0.9).sort((a, b) => a - b);
  if (!wholeFaces.length) throw new Error('手牌牌面边界不清，请在牌桌稳定后重试');
  const tileWidth = wholeFaces[Math.floor(wholeFaces.length / 2)];

  // A tile seam is a few pixels wide; anything larger than that is a real gap between groups.
  const groups: Array<[number, number]> = [];
  for (const [a, b] of raw) {
    if (groups.length && a - groups[groups.length - 1][1] <= tileWidth * 0.14) groups[groups.length - 1][1] = b;
    else groups.push([a, b]);
  }

  const slots: HandSlot[] = [];
  for (const [left, right] of groups) {
    const groupWidth = right - left + 1;
    if (groupWidth < tileWidth * 0.6) continue;
    const count = Math.max(1, Math.round(groupWidth / (tileWidth * 1.03)));
    const pitch = groupWidth / count;
    for (let i = 0; i < count; i++) {
      const center = Math.trunc(left + pitch * (i + 0.5));
      // Follow the same face through the lettering of a raised tile to its top edge.
      // The green back above it breaks the scan before any discard farther up the board.
      const margin = Math.floor(tileWidth * 0.4);
      let top = y0;
      for (let y = y0 - 1; y >= Math.max(0, y0 - bandHeight * 0.7); y--) {
        let pale = 0;
        for (let x = center - margin; x <= center + margin; x++) {
          if (paleAt(data, x, y, width)) pale++;
        }
        if (pale < margin * 0.5) break;
        top = y;
      }
      slots.push({ center, top, width: tileWidth, height: bandHeight });
    }
  }
  return slots;
};

/** A full tile-sized hole inside the touching row while a separate drawn tile is visible. */
export const findInteriorHandGap = (slots: HandSlot[]): number | null => {
  if (slots.length !== 13) return null;
  const last = slots[12];
  const drawStep = (last.center - slots[11].center) / last.width;
  if (drawStep < 1.18 || drawStep > 1.7) return null;
  for (let i = 1; i < 12; i++) {
    const step = (slots[i].center - slots[i - 1].center) / slots[i].width;
    if (step > 1.7 && step < 2.4) return i;
  }
  return null;
};

export interface GameHandScan {
  slots: ScreenshotTile[];
  gapIndex: number | null;
}

export const recognizeGameHand = async (file: File | ImageBitmap): Promise<GameHandScan> => {
  const bitmap = file instanceof File ? await createImageBitmap(file) : file;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = SCAN_WIDTH;
    canvas.height = Math.max(1, Math.round(SCAN_WIDTH * bitmap.height / bitmap.width));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('无法读取截图像素');
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const geometry = scanHandSlots(pixels, canvas.width, canvas.height);
    const verified = loadVerifiedGameGlyphs();
    const thumb = document.createElement('canvas');
    thumb.width = 96;
    thumb.height = 145;
    const tctx = thumb.getContext('2d');
    if (!tctx) throw new Error('无法创建预览');
    const slots = geometry.map((slot, index) => {
      const face = readGameTileFace(pixels, canvas.width, slot, verified);
      tctx.drawImage(canvas, slot.center - Math.floor(slot.width / 2), slot.top,
        slot.width, slot.height, 0, 0, thumb.width, thumb.height);
      return { index, key: face.key, suggested: face.key, distance: face.distance,
        glyph: face.glyph, preview: thumb.toDataURL('image/jpeg', .78) };
    });
    return { slots, gapIndex: findInteriorHandGap(geometry) };
  } finally {
    if (bitmap !== file) bitmap.close();
  }
};
