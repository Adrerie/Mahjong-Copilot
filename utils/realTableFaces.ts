import type { RawDetection } from './realTableDetector';

type Point = [number, number];
type Quad = [Point, Point, Point, Point];
export interface PhotoPixels { width: number; height: number; data: Uint8ClampedArray }
export const FACE_WIDTH = 48, FACE_HEIGHT = 64;

const cx = (b: RawDetection) => (b.x1 + b.x2) / 2;
const cy = (b: RawDetection) => (b.y1 + b.y2) / 2;
const width = (b: RawDetection) => b.x2 - b.x1;
const height = (b: RawDetection) => b.y2 - b.y1;

/** A position shortcut only. Follow one line, including unreadable slots, and stop at gaps. */
export function frontRow<T extends RawDetection>(boxes: T[]): T[] {
  const sorted = [...boxes].sort((a, b) => cx(a) - cx(b));
  let best: T[] = [];
  let bestScore = 0;
  for (const a of sorted) {
    for (const b of sorted) {
      const dx = cx(b) - cx(a), dy = cy(b) - cy(a);
      // Two neighbours may be slightly staggered. Use farther tiles to
      // estimate the slope too, but only join adjacent faces below.
      if (dx < width(a) * .55 || dx > width(a) * 14 ||
          Math.abs(dy) > height(a) * Math.min(2, .75 * Math.max(1, dx / width(a)))) continue;
      const line = sorted.filter(c =>
        height(c) > height(a) * .6 && height(c) < height(a) * 1.6 &&
        width(c) > width(a) * .52 && width(c) < width(a) * 1.8 &&
        Math.abs(cy(c) - cy(a) - dy / dx * (cx(c) - cx(a))) < height(c) * .32);
      const row: T[] = [];
      for (const c of line) {
        const prev = row.at(-1);
        if (prev && cx(c) - cx(prev) > 2.2 * Math.max(width(prev), width(c))) row.length = 0;
        if (row.length && cx(c) - cx(row.at(-1)!) < width(c) * .4) continue;
        row.push(c);
        if (row.length < 3 || row.length > 14) continue;
        const score = row.reduce((s, r) => s + (r.y2 + height(r)) * (.8 + .2 * r.confidence), 0);
        if (score > bestScore) {
          bestScore = score;
          best = [...row];
        }
      }
    }
  }
  return best;
}

const clamp = (v: number, max: number) => Math.max(0, Math.min(max, v));
const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

/** Keep fragments between the two ends in the crop pass even if the 14-slot shortcut skipped them. */
export function rowForCrops<T extends RawDetection>(boxes: T[], row: T[]): T[] {
  if (row.length < 13 || !row.some(b => b.confidence < .55)) return row;
  const first = row[0], last = row[row.length-1];
  const slope = (cy(last)-cy(first))/(cx(last)-cx(first));
  return boxes.filter(b => row.includes(b) || (cx(b) > cx(first) && cx(b) < cx(last) &&
    Math.abs(cy(b)-cy(first)-slope*(cx(b)-cx(first))) < .32*height(b)))
    .sort((a,b) => cx(a)-cx(b));
}

/** A second detection spanning two complete neighbours must not erase either of them. */
export function fitsOneFace(parts: RawDetection[], row: RawDetection[]): boolean {
  // Splits also shorten the apparent spacing. Use the width of the other faces for scale.
  const typical = median(row.map(width));
  const span = Math.max(...parts.map(b => b.x2))-Math.min(...parts.map(b => b.x1));
  return span < 1.5*typical && parts.every(b => width(b) < typical && width(b)*1.35 <= span);
}

/** Adjacent one-dot tiles sometimes share a single two-dot box. A landscape
 * tile alone is never evidence of a pair. Look for a matching pitch beside it. */
export function possibleDotPair<T extends RawDetection>(image: Pick<PhotoPixels, 'width' | 'height'>, boxes: T[]) {
  for (const box of boxes) {
    const w = width(box), h = height(box);
    if (box.label !== '2p' || !box.topClasses?.some(c => c.label === '1p') ||
        w * image.width < 1.6 * h * image.height) continue;
    if (boxes.some(b => b !== box && Math.abs(cx(b)-cx(box)) < .5*w && Math.abs(cy(b)-cy(box)) < .4*h)) continue;
    const neighbour = boxes.find(b => b.label === '1p' && b.confidence >= .65 &&
      Math.abs(2*width(b)-w) < .2*w && Math.abs(height(b)-h) < .2*h &&
      Math.abs(cy(b)-cy(box)) < .2*h && Math.abs(Math.abs(cx(b)-cx(box)) - .75*w) < .1*w);
    if (neighbour) return [box, neighbour] as const;
  }
}

/** Both lists run top to bottom. Try each possible insertion without reusing a face. */
export function matchSidePositions(original: RawDetection[], reread: RawDetection[], imageHeight: number, size: number): number[] | undefined {
  const extra = reread.length - original.length;
  if (!original.length || extra < 0 || extra > 1 || !(size > 0 && imageHeight > 0)) return;
  const unit = size / imageHeight;
  for (let i = 1; i < reread.length; i++) {
    const gap = cy(reread[i]) - cy(reread[i-1]);
    if (!(gap >= .3*unit) || (extra && gap > unit)) return;
  }

  let best: number[] | undefined;
  let cost = Infinity;
  for (let skip = extra ? 0 : original.length; skip <= original.length; skip++) {
    if (extra && [reread[skip-1], reread[skip+1]].some(b => b &&
      Math.abs(cy(b)-cy(reread[skip])) <= .5*Math.max(height(b), height(reread[skip])))) continue;
    const indices = original.map((_, i) => i < skip ? i : i+1);
    const distances = indices.map((j, i) => Math.abs(cy(original[i])-cy(reread[j])));
    if (!distances.every(d => d <= .5*unit)) continue;
    const total = distances.reduce((sum, d) => sum+d, 0);
    if (total < cost) {
      best = indices;
      cost = total;
    }
  }
  return best;
}

/** Find a short stack of weak, similarly sized side faces. Exclude the
 * central pile and do not extend a run across gaps or a confident tile. */
export function sideColumn<T extends RawDetection>(image: PhotoPixels, boxes: T[]) {
  const { width: w, height: h, data } = image;
  const sides = boxes.filter(b => Math.abs(cx(b)-.5) > .25 && width(b)*w >= 20);
  let group: T[] = [];
  for (const b of sides) {
    const size = width(b)*w;
    const column = sides.filter(c => Math.abs(cx(b)-cx(c)) < .35*width(b) &&
      Math.abs(width(c)-width(b)) < .25*width(b) && height(c)*h > .4*size && height(c)*h < 1.35*size)
      .sort((a, b) => cy(a)-cy(b));
    if (column.length < 4 || column.length <= group.length || column.some(c => c.confidence >= .6)) continue;
    const span = (cy(column.at(-1)!)-cy(column[0]))*h;
    if (span < 1.5*size || span > 3.5*size ||
        column.some((c, i) => i && (cy(c)-cy(column[i-1]))*h > size)) continue;
    group = column;
  }
  if (!group.length) return;
  const first = group[0], last = group.at(-1)!;
  const top = cy(first)*h, bottom = cy(last)*h, left = cx(first)*w;
  const size = median(group.map(width))*w;
  const lean = (cx(last)*w-left)/(bottom-top);
  if (Math.abs(lean) > .35) return;
  // Project brightness along possible face edges. The clearest changes
  // between successive lines give the tilt, independently of the column axis.
  let slant = 0, best = 0;
  for (let k = -9; k <= 9; k++) {
    let previous = 0, contrast = 0;
    for (let y = top; y < bottom; y++) {
      let total = 0;
      for (let j = -10; j <= 10; j++) {
        const dx = j*size*.04;
        const x0 = Math.round(clamp(left+(y-top)*lean+dx, w-1));
        const y0 = Math.round(clamp(y+dx*k/10, h-1));
        const p = (y0*w+x0)*4;
        total += data[p]+2*data[p+1]+data[p+2];
      }
      if (y > top) contrast += Math.abs(total-previous);
      previous = total;
    }
    if (contrast > best) { slant = k/10; best = contrast; }
  }
  if (!best) return;
  return { group, top, bottom, size, lean, slant, x: (left+cx(last)*w)/2 };
}

/**
 * A touching row has a measurable pitch, even when the detector's bounding rectangles overlap.
 * Follow it to remove roll, then locate the two sloping seams on the light tile surface.
 */
export function faceCorners(image: PhotoPixels, box: RawDetection, row: RawDetection[]): Quad {
  const { width: w, height: h, data } = image;
  const x = cx(box) * w, y = cy(box) * h;
  const bw = width(box) * w, bh = height(box) * h;
  const inRow = row.includes(box);
  const first = row[0], last = row.at(-1);
  const angle = inRow ? Math.atan2((cy(last) - cy(first)) * h, (cx(last) - cx(first)) * w) : 0;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const pitch = inRow ? median(row.slice(1).map((b, i) =>
    Math.hypot((cx(b) - cx(row[i])) * w, (cy(b) - cy(row[i])) * h))) : bw;
  const fw = Math.min(bw, Math.max(bw * .58, pitch));
  const fh = Math.max(bh * .58, (bh - fw * Math.abs(sin)) / Math.max(.6, cos));
  const point = (u: number, v: number): Point => [x + u * cos - v * sin, y + u * sin + v * cos];
  const light = (u: number, v: number) => {
    const [px, py] = point(u, v);
    const offset = (Math.round(clamp(py, h - 1)) * w + Math.round(clamp(px, w - 1))) * 4;
    return (data[offset] + 2 * data[offset + 1] + data[offset + 2]) / 4;
  };
  const seam = (side: number): [number, number] => {
    const edge = side * fw * .5;
    let best = 10, start = edge, end = edge;
    // Measure along each candidate line, not one dark stroke in the middle of a character.
    for (let shift = -2; shift <= 2; shift++) {
      for (let slope = -5; slope <= 5; slope++) {
        const mid = edge + shift * fw * .045, skew = slope * fw * .06;
        let score = -Math.abs(shift) * 3 - Math.abs(slope);
        let support = 0;
        for (let i = -5; i <= 5; i++) {
          const u = mid + skew * i / 6, v = fh * i / 12;
          const contrast = light(u - side * fw * .055, v) - light(u, v);
          score += Math.min(65, Math.max(-25, contrast)) / 11;
          if (contrast > 10) support++;
        }
        if (support >= 6 && score > best) {
          best = score;
          start = mid - skew;
          end = mid + skew;
        }
      }
    }
    return [start, end];
  };
  const [lt, lb] = seam(-1), [rt, rb] = seam(1);
  const reliable = Math.min(rt - lt, rb - lb) > fw * .7 && Math.abs(rt - lt - rb + lb) < fw * .35;
  const quad: Quad = reliable
    ? [point(lt, -fh / 2), point(rt, -fh / 2), point(rb, fh / 2), point(lb, fh / 2)]
    : [point(-fw / 2, -fh / 2), point(fw / 2, -fh / 2), point(fw / 2, fh / 2), point(-fw / 2, fh / 2)];
  // A foreshortened row may be wider than tall. Only turn isolated landscape tiles.
  return !inRow && bw > bh * 1.5 ? turnCorners(quad) : quad;
}

export const turnCorners = ([a, b, c, d]: Quad): Quad => [d, a, b, c];

/** Include a third row of strokes if the detector only enclosed two. */
export function extendFace(quad: Quad): Quad {
  const extend = ([x, y]: Point, [u, v]: Point): Point => [x+(x-u)/3, y+(y-v)/3];
  const [a, b, c, d] = quad;
  return [extend(a, d), extend(b, c), extend(c, b), extend(d, a)];
}

/** A close-up four of dots can produce two wide detections, one per pair of pips.
 * Use the tile immediately above for scale, and require the actual ink in both
 * halves. A second box or an empty space alone never supplies the missing half. */
export function restoreDotFaces<T extends RawDetection>(image: PhotoPixels, boxes: T[]): T[] {
  const parts = new Set<T>();
  const restored = new Map<T, T>();
  for (const box of boxes) {
    const w = width(box), h = height(box);
    if (!/^[1-9]p$/.test(box.label) || box.confidence >= .55 || w*image.width < 1.2*h*image.height) continue;
    const aligned = (b: T) => Math.abs(cx(b)-cx(box)) < .16*w && Math.abs(width(b)-w) < .2*w;
    const above = boxes.find(b => aligned(b) && Math.abs(b.y2-box.y1) < .32*h &&
      height(b) > 1.4*h && height(b) < 2.3*h);
    if (!above) continue;
    const lower = boxes.find(b => aligned(b) && Math.abs(b.y1-box.y2) < .2*h &&
      height(b) > .6*h && height(b) < 1.3*h && /^[1-9]p$/.test(b.label));
    const y2 = lower?.y2 ?? box.y1 + height(above)*1.08;
    if (y2 > 1 || y2-box.y1 < 1.55*h) continue;
    const whole = { ...box, y2 };
    const pixels = rectifyFace(image, faceCorners(image, whole, []));
    if (!fourPips(pixels)) continue;
    restored.set(box, whole);
    if (lower) parts.add(lower);
  }
  return boxes.filter(b => !parts.has(b)).map(b => restored.get(b) ?? b);
}

function fourPips(pixels: Uint8ClampedArray) {
  const rows = new Uint8Array(FACE_HEIGHT), cols = new Uint8Array(FACE_WIDTH);
  const ink = [0, 0, 0, 0];
  for (let y = 8; y < 60; y++) for (let x = 4; x < 44; x++) {
    const i = (y*FACE_WIDTH+x)*4;
    if (pixels[i]+pixels[i+1]+pixels[i+2] > 420) continue;
    rows[y]++;
    cols[x]++;
    ink[(x >= 24 ? 1 : 0) + (y >= 34 ? 2 : 0)]++;
  }
  return ink.every(n => n >= 85 && n <= 235) &&
    rows.subarray(27, 42).filter(n => n < 3).length >= 5 &&
    cols.subarray(19, 29).some(n => n <= 7) &&
    cols.subarray(6, 19).some(n => n > 18) && cols.subarray(29, 42).some(n => n > 18);
}

const redInkAt = (pixels: Uint8ClampedArray, i: number) =>
  pixels[i]-pixels[i+1] > 35 && pixels[i]-pixels[i+2] > 25;

/** Four and six bamboo share the two outer columns. Only four has a wide
 * unprinted lane down the middle of both halves of the upright face. */
export function hasFourBambooMark(pixels: Uint8ClampedArray) {
  for (const top of [5, 37]) {
    const ink = new Uint8Array(FACE_WIDTH);
    for (let y = top; y < top+22; y++) for (let x = 6; x < 42; x++) {
      const i = 4*(y*FACE_WIDTH+x);
      if (pixels[i] + 2*pixels[i+1] + pixels[i+2] < 720) ink[x]++;
    }
    if (ink.subarray(21, 27).some(n => n > 4) ||
        ink.subarray(6, 20).filter(n => n > 10).length < 4 ||
        ink.subarray(28, 42).filter(n => n > 10).length < 4) return false;
  }
  return true;
}

/** Only used to settle competing six/seven bamboo readings. Accept either orientation. */
export function hasSevenBambooMark(pixels: Uint8ClampedArray) {
  const bands = [0, 0, 0];
  for (let y = 0; y < FACE_HEIGHT; y++) for (let x = 14; x < 34; x++) {
    if (redInkAt(pixels, (y*FACE_WIDTH+x)*4)) bands[Math.floor(3*y/FACE_HEIGHT)]++;
  }
  return Math.max(bands[0], bands[2]) >= 40 && Math.min(bands[0], bands[2]) + bands[1] < 10;
}

/** Distinct printed marks on a rectified physical face. These are deliberately
 * narrow cues, not a replacement for the detector's 34-class vocabulary. */
export function printedMark(pixels: Uint8ClampedArray, label: string): string | null {
  const w = FACE_WIDTH;
  const red = (i: number) => redInkAt(pixels, i);
  if (/^[1-9]p$/.test(label) && fourPips(pixels)) return 'p4';
  if (label === '5s' || label === '9s') {
    // Five bamboo has only one red stick in the centre. On a nine the
    // red column continues between two darker columns across three rows.
    const bands = [0, 0, 0], sides = [0, 0];
    for (let y = 5; y < 59; y++) for (let x = 2; x < 46; x++) {
      const i = (y*w+x)*4;
      if (x >= 8 && x < 40 && red(i)) bands[Math.floor((y-5)/18)]++;
      if ((x < 16 || x >= 32) && !red(i) && pixels[i]+pixels[i+1]+pixels[i+2] < 500) {
        sides[x < 16 ? 0 : 1]++;
      }
    }
    if (bands.every(n => n >= 35) && sides.every(n => n >= 85)) return 's9';
  }
  if (/^[1-9]m$/.test(label)) {
    // A long thin 一 above a red 萬. Skip the numeric index on Western sets.
    let redInk = 0;
    const levels = new Uint8Array(32);
    for (let y = 32; y < 56; y++) for (let x = 10; x < 38; x++) {
      if (red((y*w+x)*4)) redInk++;
    }
    for (let x = 17; x < 33; x++) {
      let runs = 0, thickness = 0, last = 0, prev = false;
      for (let y = 7; y < 30; y++) {
        const i = (y*w+x)*4;
        const dark = pixels[i] < 155 && pixels[i+1] < 165 && !red(i);
        if (dark && !prev) runs++;
        if (dark) { thickness++; last = y; }
        prev = dark;
      }
      if (runs === 1 && thickness <= 5) levels[Math.round(last - (thickness-1)/2)]++;
    }
    // Both sides of 八 also give one run per column. Require one nearly level bar.
    if (redInk >= 100 && levels.subarray(0, levels.length - 3).some((n, y) =>
      n + levels[y+1] + levels[y+2] + levels[y+3] >= 10)) return 'm1';
  }
  // A printed white dragon needs four straight blue edges AND an empty light centre.
  // An unmarked pale tile or the back of a tile supplies no such evidence.
  const rows = new Uint8Array(FACE_HEIGHT), cols = new Uint8Array(w);
  let blank = 0;
  for (let y = 2; y < 62; y++) for (let x = 1; x < 47; x++) {
    const i = (y*w+x)*4;
    const r = pixels[i], g = pixels[i+1], b = pixels[i+2];
    if (x >= 18 && x < 30 && y >= 24 && y < 40 && r+g+b > 540) blank++;
    if (r < 145 && g < 155 && b > r+10) {
      if (x >= 10 && x < 38) rows[y]++;
      if (y >= 12 && y < 52) cols[x]++;
    }
  }
  if (blank > 180 && rows.subarray(2, 21).some(v => v >= 23) && rows.subarray(43, 62).some(v => v >= 23)
      && cols.subarray(1, 18).some(v => v >= 32) && cols.subarray(30, 47).some(v => v >= 32)) return 'z5';
  return hasBambooChevrons(pixels) ? 's8' : null;
}

/** Some physical sets draw eight bamboo as two opposing chevrons (W over M).
 * In each quadrant the *inner* strokes run along one diagonal. A dot or a red 萬
 * may match one diagonal, but should not dominate all four quadrants. */
export function hasBambooChevrons(pixels: Uint8ClampedArray): boolean {
  const w = FACE_WIDTH, h = FACE_HEIGHT;
  const gray = new Uint8Array(w * h), hist = new Uint16Array(256);
  for (let i = 0; i < gray.length; i++) {
    gray[i] = (pixels[i*4] + pixels[i*4+1] + pixels[i*4+2]) / 3;
    hist[gray[i]]++;
  }
  let paper = 255, n = 0;
  while (paper > 0 && (n += hist[paper]) < w*h*.18) paper--;
  const columns = new Float32Array(w), rows = new Float32Array(h);
  let total = 0;
  for (let y = 2; y < h-2; y++) for (let x = 2; x < w-2; x++) {
    const ink = Math.max(0, paper - gray[y*w+x] - 18);
    columns[x] += ink;
    rows[y] += ink;
    total += ink;
  }
  if (total < 5*w*h) return false;
  const edge = (mass: Float32Array, fraction: number) => {
    let sum = 0;
    return mass.findIndex(v => (sum += v) >= fraction * total);
  };
  const x0 = edge(columns, .04), x1 = edge(columns, .96);
  const y0 = edge(rows, .04), y1 = edge(rows, .96);
  if (x1-x0 < 20 || y1-y0 < 30) return false;
  const aligned = [0, 0, 0, 0], energy = [1000, 1000, 1000, 1000];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const u = (2*x-x0-x1)/(x1-x0), v = (2*y-y0-y1)/(y1-y0);
    if (Math.abs(u) <= .03 || Math.abs(u) >= .67 || Math.abs(v) <= .06 || Math.abs(v) >= .82) continue;
    const q = (u > 0 ? 2 : 0) + (v > 0 ? 1 : 0), i = y*w+x;
    const gx = gray[i+1]-gray[i-1], gy = gray[i+w]-gray[i-w];
    aligned[q] += Math.sign(u*v) * 2*gx*gy;
    energy[q] += gx*gx + gy*gy;
  }
  return aligned.every((value, q) => value > energy[q] * .55);
}

/** Inverse projective mapping from the unit square to the detected four corners. */
export function rectifyFace(image: PhotoPixels, [a, b, c, d]: Quad): Uint8ClampedArray {
  const { data, width: w, height: h } = image;
  const sx = a[0] - b[0] + c[0] - d[0], sy = a[1] - b[1] + c[1] - d[1];
  const bx = b[0] - c[0], by = b[1] - c[1], dx = d[0] - c[0], dy = d[1] - c[1];
  const det = bx * dy - dx * by;
  const g = det ? (sx * dy - dx * sy) / det : 0;
  const k = det ? (bx * sy - sx * by) / det : 0;
  const out = new Uint8ClampedArray(FACE_WIDTH * FACE_HEIGHT * 4);
  const hist = new Uint16Array(256);
  let p = 0;
  for (let j = 0; j < FACE_HEIGHT; j++) {
    const v = (j + .5) / FACE_HEIGHT;
    for (let i = 0; i < FACE_WIDTH; i++) {
      const u = (i + .5) / FACE_WIDTH;
      const scale = 1 / (1 + g * u + k * v);
      const x = clamp(((1-u-v)*a[0] + (1+g)*u*b[0] + (1+k)*v*d[0]) * scale, w - 1);
      const y = clamp(((1-u-v)*a[1] + (1+g)*u*b[1] + (1+k)*v*d[1]) * scale, h - 1);
      const left = Math.floor(x), top = Math.floor(y), fx = x-left, fy = y-top;
      const n = (top * w + left) * 4, right = left + 1 < w ? 4 : 0, below = top + 1 < h ? 4*w : 0;
      for (let ch = 0; ch < 3; ch++) {
        const m = n + ch;
        out[p + ch] = (1-fy) * ((1-fx)*data[m] + fx*data[m+right]) +
          fy * ((1-fx)*data[m+below] + fx*data[m+below+right]);
      }
      hist[(out[p] + 2*out[p+1] + out[p+2]) >> 2]++;
      out[p+3] = 255;
      p += 4;
    }
  }
  // Estimate the light face below specular highlights. Preserve coloured ink and faint strokes.
  let white = 255, n = 0;
  while (white > 80 && (n += hist[white]) < FACE_WIDTH * FACE_HEIGHT * .14) white--;
  for (let i = 0; i < out.length; i++) if (i % 4 !== 3) out[i] *= 245 / white;
  return out;
}
