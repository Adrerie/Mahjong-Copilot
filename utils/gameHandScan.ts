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
 * Locate the bottom ivory band. Late in a round the river can also span a third of the
 * screen, so bridge short breaks inside printed faces but stop at the gap above the hand.
 */
const scanHandRow = (data: Uint8ClampedArray, width: number, height: number, openMelds: number) => {
  let y0 = -1, y1 = -1;
  for (let y = height - 1; y >= Math.floor(height * 0.6); y--) {
    if (y0 >= 0 && y0 - y > height * 0.04) break;
    let count = 0;
    for (let x = 0; x < width; x++) if (paleAt(data, x, y, width)) count++;
    if (count > width * 0.3) {
      if (y1 < 0) y1 = y;
      y0 = y;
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
  // Keep narrow ivory strips between bamboo strokes on a raised tile. Dropping them
  // before joining seams can split the row in the middle of that tile.
  const raw = runs(on, Math.max(2, Math.round(width * 0.002)));
  if (!raw.length) throw new Error('没在画面底部找到手牌行，请回到牌桌再识别');

  // Above the printed symbols, neighbouring faces have an even strip of ivory with dark seams.
  // A raised tile can interrupt this strip, so use the median of whole-width runs.
  const strip = new Uint8Array(width);
  const wholeFaces: number[] = [];
  const upperRow = y0 + Math.floor(bandHeight * 0.06);
  const radius = Math.min(3, Math.floor(bandHeight * 0.02));
  for (let y = upperRow - radius; y <= upperRow + radius; y++) {
    for (let x = 0; x < width; x++) strip[x] = paleAt(data, x, y, width) ? 1 : 0;
    for (const [left, right] of runs(strip, Math.max(1, Math.round(bandHeight * 0.4)))) {
      const w = right - left + 1;
      if (w <= bandHeight * 0.9) wholeFaces.push(w);
    }
  }
  wholeFaces.sort((a, b) => a - b);
  if (!wholeFaces.length) throw new Error('手牌牌面边界不清，请在牌桌稳定后重试');
  const tileWidth = wholeFaces[Math.floor(wholeFaces.length / 2)];

  // A tile seam is a few pixels wide; anything larger than that is a real gap between groups.
  const groups: Array<[number, number]> = [];
  for (const [a, b] of raw) {
    if (groups.length && a - groups[groups.length - 1][1] <= tileWidth * 0.14) groups[groups.length - 1][1] = b;
    else groups.push([a, b]);
  }

  // A confirmed meld has two upright exposed tiles with green bases below their faces.
  // Ordinary tiles have the green strip above the face, so a fresh deal stays intact.
  let handStart = 0, visible = 0;
  if (openMelds >= 1 && openMelds <= 4 && Number.isInteger(openMelds) && groups.length) {
    const pitch = tileWidth * 1.03;
    const start = groups[0][0];
    const y = y1 - Math.round(bandHeight * .08);
    const greenBase = (x: number) => {
      const p = (y * width + Math.round(x)) * 4;
      return data[p + 1] > 105 && data[p + 1] > data[p] + 30 && data[p + 2] < 50;
    };
    // After a pass, the extra group offered on the preceding frame is absent.
    // Keep the already exposed groups even when the last possible group is missing.
    while (visible < openMelds &&
      [0.5, 1.5, 2.5].filter(offset => greenBase(start + (3 * visible + offset) * pitch)).length >= 2) {
      visible++;
    }
    if (visible) {
      // Recompute the pitch from the first concealed face. A sideways tile changes
      // the exposed group's width enough to shift the first few glyphs.
      const boundary = start + 3 * visible * pitch;
      const radius = Math.round(tileWidth * .25);
      // The first concealed tile may be raised. Its bottom is then empty, but
      // the vertical seam next to the exposed group still marks its left edge.
      handStart = raw.find(([left]) => Math.abs(left - boundary) <= radius)?.[0] ?? 0;
      if (!handStart) {
        for (let x = Math.round(boundary) - radius; x <= boundary + radius && x < width; x++) {
          if (paleAt(data, x, y, width)) { handStart = x; break; }
        }
      }
      if (!handStart) handStart = Math.round(boundary);
    }
  }
  const slots: HandSlot[] = [];
  for (const [groupStart, right] of groups) {
    const left = Math.max(groupStart, handStart);
    const groupWidth = right - left + 1;
    if (groupWidth < tileWidth * 0.6) continue;
    const count = Math.max(1, Math.round(groupWidth / (tileWidth * 1.03)));
    const pitch = groupWidth / count;
    for (let i = 0; i < count; i++) {
      const center = Math.trunc(left + pitch * (i + 0.5));
      // Follow the same face through the lettering of a raised tile to its top edge.
      // The green back above it breaks the scan before any discard farther up the board.
      const margin = Math.floor(tileWidth * 0.4);
      // A white dragon's blue border crosses the entire scan window for a few rows.
      const stroke = Math.ceil(tileWidth * 0.04);
      let top = y0;
      for (let y = y0 - 1; y >= Math.max(0, y0 - bandHeight * 0.7); y--) {
        let pale = 0;
        for (let x = center - margin; x <= center + margin; x++) {
          if (paleAt(data, x, y, width)) pale++;
        }
        if (pale < margin * 0.5) {
          if (top - y > stroke) break;
          continue;
        }
        top = y;
      }
      slots.push({ center, top, width: tileWidth, height: bandHeight });
    }
  }
  return { slots, exposedCount: visible };
};

export const scanHandSlots = (data: Uint8ClampedArray, width: number, height: number, openMelds = 0): HandSlot[] =>
  scanHandRow(data, width, height, openMelds).slots;

/** A full tile-sized hole while a separate drawn tile is visible. */
export const findInteriorHandGap = (slots: HandSlot[], frameWidth?: number): number | null => {
  if (![13, 10, 7, 4].includes(slots.length)) return null;
  const end = slots.length - 1;
  const last = slots[end];
  const drawStep = (last.center - slots[end - 1].center) / last.width;
  // A blinking tile immediately before the draw leaves one extra tile pitch
  // in the draw gap, rather than a hole between two touching tiles.
  const pitch = (slots[end - 1].center - slots[end - 2].center) / last.width;
  if (pitch > 0.9 && pitch < 1.15 && drawStep - pitch >= 1.18 && drawStep - pitch <= 1.7) return end;
  if (drawStep < 1.18 || drawStep > 1.7) return null;
  for (let i = 1; i < end; i++) {
    const step = (slots[i].center - slots[i - 1].center) / slots[i].width;
    if (step > 1.7 && step < 2.4) return i;
  }
  // Each exposed group takes three spaces, including a kong with a stacked tile.
  // The draw is separated, so compare the two margins after removing those spaces.
  if (frameWidth && pitch > 0.9 && pitch < 1.15) {
    const offset = (slots[0].center - (frameWidth - last.center)) / last.width - (13 - slots.length) * pitch;
    if (offset > 0.75 && offset < 1.3) return 0;
  }
  return null;
};

export interface GameHandScan {
  slots: ScreenshotTile[];
  gapIndex: number | null;
  exposedCount: number;
}

/** Dark letterbox bars can contain the floating panel or a small status label. */
const darkMargin = (data: Uint8ClampedArray, start: number, step: number,
  length: number, inward: number, limit: number): number => {
  const inset = Math.floor(length / 4);
  const stride = Math.max(1, Math.floor(length / 160));
  for (let depth = 0; depth < limit; depth++) {
    let content = 0;
    for (let n = inset; n < length - inset; n += stride) {
      const i = 4 * (start + depth * inward + n * step);
      const peak = Math.max(data[i], data[i + 1], data[i + 2]);
      const low = Math.min(data[i], data[i + 1], data[i + 2]);
      if (peak > 64 || peak - low > 12) content += stride;
      if (content > length * 0.10) return depth;
    }
  }
  return limit;
};

export const gameFrameBounds = ({ data, width: w, height: h }: Pick<ImageData, 'data' | 'width' | 'height'>) => {
  const left = darkMargin(data, 0, w, h, 1, Math.floor(w / 2));
  const right = darkMargin(data, w - 1, w, h, -1, Math.floor(w / 2));
  const top = darkMargin(data, 0, 1, w, w, Math.floor(h / 2));
  const bottom = darkMargin(data, w * (h - 1), 1, w, -w, Math.floor(h / 2));
  const width = w - left - right, height = h - top - bottom;
  // Never force an arbitrary app or a cropped photo into the game's aspect ratio.
  if (Math.max(left, right, top, bottom) < 3 || width < 2 || height < 2 ||
      Math.abs(width - 1.6 * height) > 8) return null;
  // JPEG ringing can extend both edges of the board by a few pixels. Keep its
  // measured centre and use the full, unpadded dimension for the exact scale.
  if (!left && !right && top && bottom) {
    const fitted = Math.round(width / 1.6);
    return { left, top: Math.round(top + (height - fitted) / 2), width, height: fitted };
  }
  return { left, top, width, height };
};

export interface PreparedGameFrame {
  canvas: HTMLCanvasElement;
  pixels: ImageData;
}

export const prepareGameFrame = (bitmap: ImageBitmap): PreparedGameFrame => {
  const canvas = document.createElement('canvas');
  const w = canvas.width = SCAN_WIDTH;
  const h = canvas.height = Math.max(1, Math.round(w * bitmap.height / bitmap.width));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('无法读取截图像素');
  ctx.drawImage(bitmap, 0, 0, w, h);
  const pixels = ctx.getImageData(0, 0, w, h);
  const bounds = gameFrameBounds(pixels);
  if (!bounds) return { canvas, pixels };
  const { left, top, width, height } = bounds;
  canvas.height = Math.round(w / 1.6);
  const sx = bitmap.width / w, sy = bitmap.height / h;
  ctx.drawImage(bitmap, left * sx, top * sy, width * sx, height * sy, 0, 0, w, canvas.height);
  return { canvas, pixels: ctx.getImageData(0, 0, w, canvas.height) };
};

export const recognizeGameHand = async (file: File | ImageBitmap | PreparedGameFrame, openMelds = 0): Promise<GameHandScan> => {
  const bitmap = 'canvas' in file ? file : file instanceof File ? await createImageBitmap(file) : file;
  try {
    const frame = 'canvas' in bitmap ? bitmap : prepareGameFrame(bitmap);
    const { canvas, pixels: { data: pixels } } = frame;
    const { slots: geometry, exposedCount } = scanHandRow(pixels, canvas.width, canvas.height, openMelds);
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
        glyph: face.glyph, candidates: face.candidates, preview: thumb.toDataURL('image/jpeg', .78) };
    });
    return { slots, exposedCount, gapIndex: findInteriorHandGap(geometry, canvas.width) };
  } finally {
    if (bitmap !== file && 'close' in bitmap) bitmap.close();
  }
};
