import { FACE_HEIGHT, FACE_WIDTH } from './realTableFaces';

export interface TableSample { key: string; ink: string }
export interface TableSet { name: string; samples: TableSample[] }
export interface FaceMatch { key: string; similarity: number; margin: number | null }
const STORAGE_KEY = 'mahjong-real-table-faces-v1';
const CELLS = 12 * 16;
const isFaceKey = (key: string) => /^(?:[mps][1-9]|z[1-7])$/.test(key);

/** Average coloured ink in a 12×16 grid. Never retain the photo or its metadata. */
export function faceInk(pixels: Uint8ClampedArray): string {
  const ink = new Uint8Array(CELLS * 3);
  let energy = 0;
  for (let y = 0; y < FACE_HEIGHT; y += 4) {
    for (let x = 0; x < FACE_WIDTH; x += 4) {
      for (let channel = 0; channel < 3; channel++) {
        let sum = 0;
        for (let j = 0; j < 4; j++) {
          for (let i = 0; i < 4; i++) {
            sum += Math.max(0, 210 - pixels[((y + j) * FACE_WIDTH + x + i) * 4 + channel]);
          }
        }
        const value = Math.round(sum / 16);
        ink[(y / 4 * 12 + x / 4) * 3 + channel] = value;
        energy += value * value;
      }
    }
  }
  return energy > ink.length * 12 ** 2 ? btoa(String.fromCharCode(...ink)) : '';
}

const similarity = (a: string, b: string) => {
  let aa = 0, bb = 0, dot = 0, reversed = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a.charCodeAt(i), y = b.charCodeAt(i);
    aa += x * x;
    bb += y * y;
    dot += x * y;
    // A tile can be upside down. Reverse cells, keeping RGB in the same order.
    reversed += x * b.charCodeAt(a.length - 3 - i + 2 * (i % 3));
  }
  return aa && bb ? Math.max(dot, reversed) / Math.sqrt(aa * bb) : 0;
};

/** Compare different face names, so two samples of the same tile cannot hide the margin. */
export function matchTableFace(ink: string, samples: TableSample[]): FaceMatch | null {
  if (!ink || !samples.length) return null;
  const face = atob(ink);
  const scores = new Map<string, number>();
  for (const sample of samples) {
    const score = similarity(face, atob(sample.ink));
    if (!scores.has(sample.key) || score > scores.get(sample.key)) scores.set(sample.key, score);
  }
  const [best, second] = [...scores].sort((a, b) => b[1] - a[1]);
  return best ? { key: best[0], similarity: best[1], margin: second ? best[1] - second[1] : null } : null;
}

export function addTableSamples(samples: TableSample[], additions: TableSample[]): TableSample[] {
  const next = [...samples];
  for (const sample of additions) {
    if (!sample.ink || !isFaceKey(sample.key)) continue;
    const previous = next.findIndex(s => s.ink === sample.ink);
    if (previous >= 0) next.splice(previous, 1);
    if (next.filter(s => s.key === sample.key).length >= 3) {
      next.splice(next.findIndex(s => s.key === sample.key), 1);
    }
    next.push(sample);
  }
  return next;
}

export function readTableSets(): TableSet[] {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    if (!Array.isArray(saved)) return [];
    return saved.filter(s => s && typeof s.name === 'string' && Array.isArray(s.samples))
      .map(s => ({ name: s.name, samples: s.samples.filter((item: TableSample) =>
        item && isFaceKey(item.key) && typeof item.ink === 'string' &&
        item.ink.length === CELLS * 4 && /^[A-Za-z0-9+/]+$/.test(item.ink)) }));
  } catch {
    return [];
  }
}

export function saveTableSets(sets: TableSet[]): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sets));
    return true;
  } catch {
    return false;
  }
}
