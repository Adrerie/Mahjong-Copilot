/**
 * Shared bridge to the on-device ONNX table detector, plus a game-independent way to read a
 * hand out of raw detections. Nothing here knows about a specific game or screenshot layout.
 */
import { Capacitor, registerPlugin } from '@capacitor/core';

export interface RawDetection {
  label: string;
  confidence: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface DetectorStatus {
  available: boolean;
  reason?: string;
  classes?: number;
}

export interface DetectorBridge {
  status(): Promise<DetectorStatus>;
  detect(input: { image: string }): Promise<{ detections: RawDetection[]; elapsedMs: number }>;
}

export const tableDetector = registerPlugin<DetectorBridge>('RealTableDetector');

export const detectorUnavailableReason = (): string | null =>
  Capacitor.getPlatform() === 'android' ? null : '模型识牌只在 Android 版可用';

export const readDetectorStatus = async (): Promise<DetectorStatus> => {
  const reason = detectorUnavailableReason();
  if (reason) return { available: false, reason };
  try {
    return await tableDetector.status();
  } catch (error) {
    return { available: false, reason: String(error) };
  }
};

/** Model read of one frame. Returns null instead of throwing: the caller may fall back. */
export const detectTable = async (image: string): Promise<RawDetection[] | null> => {
  if (detectorUnavailableReason()) return null;
  try {
    const result = await tableDetector.detect({ image });
    return Array.isArray(result?.detections) ? result.detections : null;
  } catch {
    return null;
  }
};

/** `"1m"`/`"5z"` → `"m1"`/`"z5"`, the key form used by TILE_OPTIONS; null for anything else. */
export const keyFromModelLabel = (label: string): string | null => {
  const match = /^([1-9])([mpsz])$/.exec(label.trim());
  return match ? `${match[2]}${match[1]}` : null;
};

const usable = (box: RawDetection): boolean =>
  Number.isFinite(box.x1) && Number.isFinite(box.y1) && Number.isFinite(box.x2) &&
  Number.isFinite(box.y2) && box.x2 > box.x1 && box.y2 > box.y1;

/** Same tile detected twice: keep the more confident box. */
const dedupe = (boxes: RawDetection[]): RawDetection[] => {
  const kept: RawDetection[] = [];
  for (const box of [...boxes].sort((a, b) => b.confidence - a.confidence)) {
    const clash = kept.some(other => {
      const w = Math.max(0, Math.min(box.x2, other.x2) - Math.max(box.x1, other.x1));
      const h = Math.max(0, Math.min(box.y2, other.y2) - Math.max(box.y1, other.y1));
      const overlap = w * h;
      const smaller = Math.min((box.x2 - box.x1) * (box.y2 - box.y1), (other.x2 - other.x1) * (other.y2 - other.y1));
      return smaller > 0 && overlap / smaller > 0.55;
    });
    if (!clash) kept.push(box);
  }
  return kept;
};

/**
 * The player's hand is the bottom row of tiles. Detections are grouped by bottom edge so a
 * river row higher up the frame is never mixed into the hand, without any per-game coordinates.
 */
export const handKeysFromDetections = (detections: RawDetection[]): string[] => {
  const tiles = dedupe(detections.filter(box => usable(box) && keyFromModelLabel(box.label) !== null));
  if (!tiles.length) return [];
  const bottom = Math.max(...tiles.map(box => box.y2));
  const heights = tiles.map(box => box.y2 - box.y1).sort((a, b) => a - b);
  const medianHeight = heights[Math.floor(heights.length / 2)];
  const tolerance = Math.max(8, medianHeight * 0.6);
  const row = tiles.filter(box => Math.abs(box.y2 - bottom) <= tolerance);
  return row.sort((a, b) => a.x1 - b.x1)
    .map(box => keyFromModelLabel(box.label))
    .filter((key): key is string => key !== null);
};