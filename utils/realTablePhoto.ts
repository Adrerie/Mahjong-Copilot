import { keyFromModelLabel, tableCandidates, tableDetector, uncertainDetection, type RawDetection, type TableCandidate } from './realTableDetector';
import { FACE_HEIGHT, FACE_WIDTH, faceCorners, frontRow, printedMark, rectifyFace, restoreDotFaces, turnCorners } from './realTableFaces';
import { faceInk, matchTableFace, type FaceMatch, type TableSample } from './realTableReferences';

export type Region = 'unassigned' | 'hand' | 'river' | 'ignore';
export interface ReviewedBox extends TableCandidate {
  id: number;
  region: Region;
  key: string | null;
  corrected?: boolean;
  preview: string;
  ink: string;
  corners: ReturnType<typeof faceCorners>;
  mark: string | null;
  secondRead?: RawDetection;
  samePhoto?: FaceMatch;
}

export function photoKey(box: TableCandidate, mark: string | null, secondRead?: RawDetection): string | null {
  const original = keyFromModelLabel(box.label);
  if (!original) return null;
  if (box.alternative && box.confidence - box.alternative.confidence < .06) {
    return mark === original || mark === keyFromModelLabel(box.alternative.label) ? mark : null;
  }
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
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  return ctx;
}

function cropFace(image: ImageData, corners: ReviewedBox['corners'], label: string, ctx: CanvasRenderingContext2D) {
  const crop = rectifyFace(image, corners);
  const bitmap = ctx.createImageData(FACE_WIDTH, FACE_HEIGHT);
  bitmap.data.set(crop);
  ctx.putImageData(bitmap, 0, 0);
  return { corners, preview: ctx.canvas.toDataURL(), ink: faceInk(crop), mark: printedMark(crop, label) };
}

export function rotateFace(image: ImageData, box: ReviewedBox) {
  const face = cropFace(image, turnCorners(box.corners), box.label, canvasContext(FACE_WIDTH, FACE_HEIGHT));
  // Turning the crop is independent of the face the user picked, even without a saved set.
  return { ...face, secondRead: undefined, samePhoto: undefined };
}

/** Only weak photo candidates share one additional pass through the already loaded detector.
 * A reread must land inside its own grid cell. It cannot add boxes or decide their owner. */
export function readInCell(boxes: RawDetection[], index: number) {
  const x = (index % 8) * 80 + 40, y = Math.floor(index / 8) * 106 + 55;
  const readings = boxes.filter(b => b.x1*640 <= x && b.x2*640 >= x && b.y1*640 <= y && b.y2*640 >= y &&
    Math.abs((b.x1+b.x2)*320 - x) < 17 && Math.abs((b.y1+b.y2)*320 - y) < 25)
    .sort((a, b) => b.confidence - a.confidence);
  const best = readings[0];
  return readings.some(b => b.label !== best.label && best.confidence - b.confidence < .06) ? undefined : best;
}

export async function readTablePhoto(file: File) {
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
  const first = await tableDetector.detect({ image: photo, reviewPhoto: true });
  const image = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
  const candidates = restoreDotFaces(image, tableCandidates(first.detections));
  const row = frontRow(candidates);
  const tile = canvasContext(FACE_WIDTH, FACE_HEIGHT);
  const sheet = canvasContext(640, 640);
  sheet.fillStyle = 'rgb(114, 114, 114)';
  sheet.fillRect(0, 0, 640, 640);
  const weak: number[] = [];
  const boxes: ReviewedBox[] = candidates.map((box, id) => {
    const face = cropFace(image, faceCorners(image, box, row), box.label, tile);
    if (box.confidence < .55 && !face.mark && keyFromModelLabel(box.label) && weak.length < 48) {
      const i = weak.length;
      sheet.drawImage(tile.canvas, (i % 8) * 80 + 11, Math.floor(i / 8) * 106 + 14, 58, 82);
      weak.push(id);
    }
    return { ...box, ...face, id, region: 'unassigned', key: photoKey(box, face.mark) };
  });
  let secondMs: number | null = null;
  if (weak.length) {
    try {
      const second = await tableDetector.detect({ image: sheet.canvas.toDataURL() });
      secondMs = second.elapsedMs;
      weak.forEach((id, i) => {
        const box = boxes[id];
        box.secondRead = readInCell(second.detections, i);
        box.key = photoKey(box, box.mark, box.secondRead);
      });
    } catch {
      // The original candidates stay editable even if the optional reread fails.
    }
  }
  const clearFaces = boxes.filter(b => b.key && b.ink && b.confidence >= .55 &&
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
    photo, image, boxes, rowIds: row.map(box => candidates.indexOf(box)),
    elapsedMs: Math.round(performance.now() - start), firstMs: first.elapsedMs, secondMs,
  };
}
