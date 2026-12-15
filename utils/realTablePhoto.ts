import { keyFromModelLabel, tableCandidates, tableDetector, uncertainDetection, type DetectionClass, type RawDetection, type TableCandidate } from './realTableDetector';
import { FACE_HEIGHT, FACE_WIDTH, possibleDotPair, extendFace, faceCorners, frontRow, hasFourBambooMark, hasSevenBambooMark, printedMark,
  rectifyFace, restoreDotFaces, turnCorners, rowForCrops, fitsOneFace, sideColumn, matchSidePositions } from './realTableFaces';
import { faceInk, matchTableFace, type FaceMatch, type TableSample } from './realTableReferences';

export type Region = 'unassigned' | 'hand' | 'river' | 'ignore';
export interface ReviewedBox extends TableCandidate {
  id: number;
  manual?: boolean;
  region: Region;
  key: string | null;
  reframed?: boolean;
  corrected?: boolean;
  preview: string;
  ink: string;
  corners: ReturnType<typeof faceCorners>;
  mark: string | null;
  secondRead?: RawDetection;
  samePhoto?: FaceMatch;
}

export function photoKey(box: TableCandidate, mark: string | null, secondRead?: RawDetection, classes = 37): string | null {
  const original = keyFromModelLabel(box.label);
  if (!original) return null;
  if (box.alternative && box.confidence - box.alternative.confidence < .06) {
    const other = keyFromModelLabel(box.alternative.label);
    if (mark && (mark === original || mark === other)) return mark;
    const crop = secondRead && secondRead.confidence >= .60 && keyFromModelLabel(secondRead.label);
    return crop && (crop === original || crop === other) ? crop : null;
  }
  // Nano sometimes swaps nine bamboo and five bamboo. Its print heuristic
  // is still offered to the reviewer, but can hurt clear AR42 readings.
  if (classes === 42 && box.confidence >= .55) return original;
  if (mark && (mark === 'm1' || mark === 'z5' || mark === 's9' || box.confidence < .55)) return mark;
  if (secondRead && secondRead.confidence >= .60 && box.confidence < .55) {
    const key = keyFromModelLabel(secondRead.label);
    if (key) return key;
  }
  return box.confidence < .30 ? null : original;
}

/** Resolve only an existing YOLO ambiguity. Neither a single neighbour nor a
 * copied face can propagate its guess to the rest of the photo. */
export function samePhotoMatch(box: TableCandidate, ink: string, clearFaces: TableSample[]): FaceMatch | null {
  if (!box.alternative || !ink) return null;
  const match = matchTableFace(ink, clearFaces);
  if (!match || match.margin === null || match.margin < .10) return null;
  if (![box.label, box.alternative.label].some(label => keyFromModelLabel(label) === match.key)) return null;
  const support = clearFaces.filter(f => f.key === match.key && matchTableFace(ink, [f])?.similarity >= .80);
  return support.length >= 2 ? match : null;
}

function canvasContext(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas unavailable');
  return ctx;
}

function cropSheet() {
  const sheet = canvasContext(640, 640);
  sheet.fillStyle = 'rgb(114, 114, 114)';
  sheet.fillRect(0, 0, 640, 640);
  return sheet;
}

function cropFace(image: ImageData, corners: ReviewedBox['corners'], label: string, ctx: CanvasRenderingContext2D) {
  const crop = rectifyFace(image, corners);
  const bitmap = ctx.createImageData(FACE_WIDTH, FACE_HEIGHT);
  bitmap.data.set(crop);
  ctx.putImageData(bitmap, 0, 0);
  return { corners, preview: ctx.canvas.toDataURL(), ink: faceInk(crop), mark: label ? printedMark(crop, label) : null };
}

export function rotateFace(image: ImageData, box: ReviewedBox) {
  const face = cropFace(image, turnCorners(box.corners), box.label, canvasContext(FACE_WIDTH, FACE_HEIGHT));
  // Turning the crop is independent of the face the user picked, even without a saved set.
  return { ...face, secondRead: undefined, samePhoto: undefined };
}

/** Compare distances in pixels, favouring neighbours at the tapped row's height. */
export function manualBounds(image: { width: number; height: number }, boxes: RawDetection[], x: number, y: number) {
  const { width, height } = image;
  const distance = (b: RawDetection) => Math.hypot(
    ((b.x1+b.x2)/2 - x) * width, ((b.y1+b.y2)/2 - y) * height * 2);
  const near = boxes.slice().sort((a, b) => distance(a) - distance(b))[0];
  const fallback = Math.min(width / 14, height * .25);
  const w = near ? near.x2 - near.x1 : fallback / width;
  const h = near ? near.y2 - near.y1 : fallback * 4 / 3 / height;
  return {
    x1: Math.max(0, x-w/2), y1: Math.max(0, y-h/2),
    x2: Math.min(1, x+w/2), y2: Math.min(1, y+h/2),
  };
}

export function manualFace(image: ImageData, boxes: ReviewedBox[], x: number, y: number): ReviewedBox {
  const detected = boxes.filter(b => !b.manual && b.region !== 'ignore');
  const bounds = manualBounds(image, detected, x, y);
  const box = { ...bounds, label: '', confidence: 0 };
  const face = cropFace(image, faceCorners(image, box, []), '', canvasContext(FACE_WIDTH, FACE_HEIGHT));
  return { ...box, ...face, manual: true, id: boxes.length, region: 'hand', key: null };
}

/** One extra detector pass is shared across crops. A reread must land in its own grid cell. */
export function readInCell(boxes: RawDetection[], index: number) {
  const x = (index % 8) * 80 + 40, y = Math.floor(index / 8) * 106 + 55;
  const readings = boxes.filter(b => b.x1*640 <= x && b.x2*640 >= x && b.y1*640 <= y && b.y2*640 >= y &&
    Math.abs((b.x1+b.x2)*320 - x) < 17 && Math.abs((b.y1+b.y2)*320 - y) < 25)
    .sort((a, b) => b.confidence - a.confidence);
  const best = readings[0];
  return readings.some(b => b.label !== best.label && best.confidence - b.confidence < .06) ? undefined : best;
}

/** Re-read the whole wide area without cutting it. Require two separate
 * detector boxes and a visual match on both sides before proposing a split. */
function splitDots(box: ReviewedBox, neighbour: ReviewedBox, cell: number, readings: RawDetection[],
                   image: ImageData, tile: CanvasRenderingContext2D) {
  const left = readInCell(readings, cell), right = readInCell(readings, cell+1);
  if (!left || !right || left.label !== '1p' || right.label !== '1p' ||
      Math.min(left.confidence, right.confidence) < .75 || (left.x2-right.x1)*640 > 20) return;
  const mid = (box.x1+box.x2)/2;
  const halves = [left, right].map((r, i) => {
    const part = { ...r, x1: i ? mid : box.x1, x2: i ? box.x2 : mid, y1: box.y1, y2: box.y2 };
    const crop = cropFace(image, faceCorners(image, part, []), part.label, tile);
    return { ...part, ...crop, key: 'p1', reframed: true, id: box.id, region: box.region };
  });
  const reference = [{ key: 'p1', ink: neighbour.ink }];
  if (halves.every(b => (matchTableFace(b.ink, reference)?.similarity ?? 0) >= .80)) return halves;
}

/** Restore normalized coordinates from the padded canvas. Keep out-of-photo
 * coordinates so clipping cannot shift a padding detection onto an edge tile. */
export function unpadDetection(box: RawDetection, width: number, height: number): RawDetection {
  const dx = Math.floor(width / 4), dy = Math.floor(height / 4);
  const x = (v: number) => (v * (width + 2*dx) - dx) / width;
  const y = (v: number) => (v * (height + 2*dy) - dy) / height;
  return { ...box, x1: x(box.x1), x2: x(box.x2), y1: y(box.y1), y2: y(box.y2) };
}

export async function readScaledPhoto(image: ImageData) {
  const { width, height } = image;
  const dx = Math.floor(width / 4), dy = Math.floor(height / 4);
  const ctx = canvasContext(width + 2*dx, height + 2*dy);
  ctx.fillStyle = 'rgb(114, 114, 114)';
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.putImageData(image, dx, dy);
  const result = await tableDetector.detect({ image: ctx.canvas.toDataURL('image/jpeg', .82), reviewPhoto: true });
  return result.detections.map(box => unpadDetection(box, width, height));
}

export function scaledPhotoChoices(target: Pick<RawDetection, 'x1' | 'y1' | 'x2' | 'y2'>,
                                   boxes: RawDetection[]): DetectionClass[] {
  const area = (target.x2-target.x1) * (target.y2-target.y1);
  const choices = new Map<string, DetectionClass>();
  for (const box of boxes) {
    const key = keyFromModelLabel(box.label);
    if (!key || (choices.get(key)?.confidence ?? -1) >= box.confidence) continue;
    const x = (box.x1+box.x2)/2, y = (box.y1+box.y2)/2;
    if (x < target.x1 || x > target.x2 || y < target.y1 || y > target.y2) continue;
    const w = Math.min(target.x2, box.x2) - Math.max(target.x1, box.x1);
    const h = Math.min(target.y2, box.y2) - Math.max(target.y1, box.y1);
    const union = area + (box.x2-box.x1)*(box.y2-box.y1) - w*h;
    if (w > 0 && h > 0 && w*h >= .30 * union) {
      choices.set(key, { label: box.label, confidence: box.confidence });
    }
  }
  return [...choices.values()].sort((a, b) => b.confidence - a.confidence);
}

/** Keep neighbouring faces together in the free bottom strip of an existing crop pass. */
function paintRow(sheet: CanvasRenderingContext2D, photo: HTMLCanvasElement, row: RawDetection[]) {
  const center = (b: RawDetection) => ({
    x: (b.x1+b.x2)*photo.width/2, y: (b.y1+b.y2)*photo.height/2,
  });
  const start = center(row[0]), end = center(row.at(-1)!);
  const dx = end.x-start.x, dy = end.y-start.y;
  const span = Math.hypot(dx, dy);
  // Leave room for tiles at either end that a split box may have pushed out of the selection.
  const scale = 620 / (span + 4*span/(row.length-1));
  sheet.save();
  sheet.beginPath();
  sheet.rect(0, 532, 640, 106);
  sheet.clip();
  sheet.translate(320, 585);
  sheet.scale(scale, scale*1.4);
  sheet.rotate(-Math.atan2(dy, dx));
  sheet.translate(-(start.x+end.x)/2, -(start.y+end.y)/2);
  const transform = sheet.getTransform();
  sheet.drawImage(photo, 0, 0);
  sheet.restore();
  return (box: RawDetection) => transform.transformPoint(center(box));
}

/** Use the spare strip above the front row. The inverse transform keeps
 * the tilted corners for the crop and the face centre for tap targets. */
function paintColumn(sheet: CanvasRenderingContext2D, photo: HTMLCanvasElement, image: ImageData, boxes: ReviewedBox[]) {
  const column = sideColumn(image, boxes);
  if (!column) return;
  const { x, top, bottom, size, lean, slant, group } = column;
  const sy = (x > image.width/2 ? 80 : -80)/size, sx = sy*4/3;
  sheet.save();
  sheet.beginPath();
  sheet.rect(4, 428, 632, 98);
  sheet.clip();
  sheet.translate(320, 477);
  sheet.transform(-slant*sx, -sy, sx, lean*sy, 0, 0);
  sheet.translate(-x, -(top+bottom)/2);
  const inverse = sheet.getTransform().inverse();
  sheet.drawImage(photo, 0, 0);
  sheet.restore();
  const point = (u: number, v: number): [number, number] => {
    const p = inverse.transformPoint({ x: u*640, y: v*640 });
    return [p.x, p.y];
  };
  return { group, top, bottom, size, point };
}

function reviewColumn(column: NonNullable<ReturnType<typeof paintColumn>>, detections: RawDetection[],
                      image: ImageData, tile: CanvasRenderingContext2D, boxes: ReviewedBox[], rowIds: number[]) {
  const { group, top, bottom, size, point } = column;
  const hand = rowIds.map(i => boxes[i]);
  if (group.some(b => !boxes.includes(b) || hand.includes(b))) return;
  const other = boxes.filter(b => !group.includes(b));
  const reads: ReviewedBox[] = [];
  for (const b of tableCandidates(detections)) {
    const key = keyFromModelLabel(b.label);
    if (!key || b.confidence < .60 || uncertainDetection(b) || Math.abs((b.y1+b.y2)*320-477) > 16) continue;
    const [x, y] = point((b.x1+b.x2)/2, (b.y1+b.y2)/2);
    if (y < top-.5*size || y > bottom+.5*size) continue;
    const corners: ReviewedBox['corners'] = [point(b.x1,b.y1), point(b.x2,b.y1), point(b.x2,b.y2), point(b.x1,b.y2)];
    const w = Math.abs(corners[3][0]-corners[0][0]), h = Math.abs(corners[1][1]-corners[0][1]);
    if (w < .65*size || w > 1.25*size || h < .2*size || h > size ||
        corners.some(([u,v]) => u < 0 || v < 0 || u >= image.width || v >= image.height)) continue;
    if (other.some(o => x >= o.x1*image.width && x <= o.x2*image.width && y >= o.y1*image.height && y <= o.y2*image.height)) return;
    reads.push({ ...b, ...cropFace(image, corners, b.label, tile),
      x1: (x-w/2)/image.width, x2: (x+w/2)/image.width, y1: (y-h/2)/image.height, y2: (y+h/2)/image.height,
      key, reframed: true, region: 'unassigned', id: 0 });
  }
  // Preserve every original position. A separate missed face remains
  // unassigned and marked for review, never added to the front hand.
  reads.sort((a, b) => a.y1+a.y2-b.y1-b.y2);
  const matched = matchSidePositions(group, reads, image.height, size);
  if (!matched) return;
  group.forEach((b, i) => { boxes[b.id] = { ...reads[matched[i]], id: b.id }; });
  const missed = reads.find((_, i) => !matched.includes(i));
  if (missed) boxes.push({ ...missed, id: boxes.length });
}

function reviewRow(
  boxes: ReviewedBox[], detections: RawDetection[], project: ReturnType<typeof paintRow>,
  image: ImageData, tile: CanvasRenderingContext2D, originalRow: RawDetection[],
) {
  const points = boxes.map(project);
  const fragments = new Set<ReviewedBox>();
  const joined = new Set<ReviewedBox>();
  const inspectSevens = new Set<ReviewedBox>();
  for (const read of tableCandidates(detections)) {
    const key = keyFromModelLabel(read.label);
    if (!key || read.confidence < .60 || Math.abs((read.y1+read.y2)*320 - 585) > 25) continue;
    const hits = boxes.filter((b, i) => {
      const { x, y } = points[i];
      return !fragments.has(b) && !joined.has(b) && keyFromModelLabel(b.label) &&
        x >= read.x1*640 && x <= read.x2*640 && y >= read.y1*640 && y <= read.y2*640;
    });
    const box = hits[0];
    if (hits.length === 1) {
      // A tight crop of seven bamboo can miss the red stick above the six green ones.
      if (box.label === '6s' && (read.label === '7s' || read.alternative?.label === '7s')) inspectSevens.add(box);
      if (box.secondRead || box.mark || box.key === key || !box.topClasses?.some(c => c.label === read.label)) continue;
      box.secondRead = read;
      // A second view that still sees the original name leaves the decision to the user.
      if (!uncertainDetection(read) && read.alternative?.label !== box.label &&
          read.confidence - box.confidence >= .06) box.key = key;
    } else if (hits.length > 1 && !uncertainDetection(read)) {
      const xs = hits.map(b => points[b.id].x);
      if (Math.max(...xs)-Math.min(...xs) > .7*(read.x2-read.x1)*640) continue;
      const left = Math.min(...hits.map(b => b.x1)), right = Math.max(...hits.map(b => b.x2));
      if (!fitsOneFace(hits, originalRow)) continue;
      Object.assign(box, { x1: left, x2: right,
        y1: Math.min(...hits.map(b => b.y1)), y2: Math.max(...hits.map(b => b.y2)),
        label: read.label, confidence: read.confidence, key, secondRead: read, alternative: undefined, topClasses: undefined });
      joined.add(box);
      for (const other of hits.slice(1)) fragments.add(other);
    }
  }
  if (!fragments.size && !inspectSevens.size) return;
  const kept = boxes.filter(b => !fragments.has(b));
  const row = frontRow(kept.filter(b => keyFromModelLabel(b.label)));
  if (fragments.size) {
    // The new pitch also changes the crops of the two end tiles.
    for (const b of new Set([...row, ...joined])) Object.assign(b, cropFace(image, faceCorners(image, b, row), b.label, tile));
  }
  for (const b of inspectSevens) {
    if (!row.includes(b) || joined.has(b)) continue;
    const wider = extendFace(b.corners);
    if (hasSevenBambooMark(rectifyFace(image, wider))) {
      Object.assign(b, cropFace(image, wider, b.label, tile), { key: 's7', mark: 's7' });
    }
  }
  kept.forEach((b, id) => { b.id = id; });
  return { boxes: kept, rowIds: row.map(b => b.id) };
}

export async function readTablePhoto(file: File, preview?: (photo: string) => void) {
  const start = performance.now();
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const ctx = canvasContext(Math.max(1, Math.round(bitmap.width*scale)), Math.max(1, Math.round(bitmap.height*scale)));
  try {
    ctx.drawImage(bitmap, 0, 0, ctx.canvas.width, ctx.canvas.height);
  } finally {
    bitmap.close();
  }
  const photo = ctx.canvas.toDataURL('image/jpeg', .82);
  preview?.(photo);
  const firstRead = tableDetector.detect({ image: photo, reviewPhoto: true });
  const image = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
  const first = await firstRead;
  const candidates = restoreDotFaces(image, tableCandidates(first.detections));
  const faces = candidates.filter(b => !/^[1-4][FS]$/.test(b.label));
  const row = frontRow(faces);
  const cropRow = first.classes === 42 ? rowForCrops(faces, row) : row;
  let rowIds = row.map(box => candidates.indexOf(box));
  const tile = canvasContext(FACE_WIDTH, FACE_HEIGHT);
  const weak: number[] = [];
  let sheet: CanvasRenderingContext2D | undefined;
  let boxes: ReviewedBox[] = [];
  for (const [id, box] of candidates.entries()) {
    const face = cropFace(image, faceCorners(image, box, cropRow), box.label, tile);
    const needsCrop = (box.confidence < .55 || uncertainDetection(box)) && !face.mark;
    // A clear front hand should not wait for small tiles in the distance.
    if (needsCrop && (row.length < 13 || cropRow.includes(box)) && keyFromModelLabel(box.label) && weak.length < 48) {
      sheet ??= cropSheet();
      const i = weak.length;
      sheet.drawImage(tile.canvas, (i % 8) * 80 + 11, Math.floor(i / 8) * 106 + 14, 58, 82);
      weak.push(id);
    }
    boxes.push({ ...box, ...face, id, region: 'unassigned', key: photoKey(box, face.mark, undefined, first.classes) });
  }
  let secondMs: number | null = null;
  const [wide, neighbour] = first.classes === 42 && row.length < 13 && weak.length <= 38
    ? possibleDotPair(image, boxes) ?? [] : [];
  const cell = Math.ceil(weak.length / 2) * 2;
  if (wide && neighbour) {
    sheet ??= cropSheet();
    sheet.drawImage(ctx.canvas, wide.x1*image.width, wide.y1*image.height,
      (wide.x2-wide.x1)*image.width, (wide.y2-wide.y1)*image.height,
      (cell%8)*80, Math.floor(cell/8)*106+7, 160, 96);
  }
  if (sheet) {
    try {
      const usedCells = wide ? cell+2 : weak.length;
      const column = first.classes === 42 && usedCells <= 32 && row.length >= 6
        ? paintColumn(sheet, ctx.canvas, image, boxes.filter(b => !rowIds.includes(b.id) && keyFromModelLabel(b.label))) : null;
      const project = first.classes === 42 && usedCells <= 40 && row.length >= 6
        ? paintRow(sheet, ctx.canvas, row) : null;
      const second = await tableDetector.detect({ image: sheet.canvas.toDataURL() });
      secondMs = second.elapsedMs;
      weak.forEach((id, i) => {
        const box = boxes[id];
        box.secondRead = readInCell(second.detections, i);
        box.key = photoKey(box, box.mark, box.secondRead, first.classes);
      });
      if (project) {
        const reviewed = reviewRow(boxes, second.detections, project, image, tile, row);
        if (reviewed) ({ boxes, rowIds } = reviewed);
      }
      if (wide && neighbour && boxes.includes(wide) && boxes.includes(neighbour)) {
        const halves = splitDots(wide, neighbour, cell, second.detections, image, tile);
        if (halves) {
          boxes[wide.id] = halves[0];
          boxes.push({ ...halves[1], id: boxes.length });
          rowIds = frontRow(boxes.filter(b => keyFromModelLabel(b.label))).map(b => b.id);
        }
      }
      if (column) reviewColumn(column, second.detections, image, tile, boxes, rowIds);
    } catch {
      // The original candidates stay editable even if the optional reread fails.
    }
  }
  if (first.classes === 42) for (const id of rowIds) {
    const b = boxes[id];
    if (b.confidence < .55 && b.label === '6s' && (!b.key || b.key === 's6') &&
        b.topClasses?.some(c => c.label === '4s') && hasFourBambooMark(rectifyFace(image, b.corners))) {
      b.mark = b.key = 's4';
    }
  }
  const clearFaces = boxes.filter(b => !b.reframed && b.key && b.ink && b.confidence >= .55 &&
    !uncertainDetection(b) && b.key === keyFromModelLabel(b.label));
  for (const box of boxes) {
    if (box.key) continue;
    const match = samePhotoMatch(box, box.ink, clearFaces);
    if (match) {
      box.samePhoto = match;
      box.key = match.key;
    }
  }
  return {
    photo, image, boxes, rowIds,
    elapsedMs: Math.round(performance.now() - start), firstMs: first.elapsedMs, secondMs,
  };
}
