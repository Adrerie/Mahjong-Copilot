/**
 * Shared bridge to the on-device ONNX table detector, plus a game-independent way to read a
 * hand out of raw detections. Nothing here knows about a specific game or screenshot layout.
 */
import { Capacitor, registerPlugin } from '@capacitor/core';

export interface DetectionClass {
  label: string;
  confidence: number;
}

export interface RawDetection extends DetectionClass {
  topClasses?: DetectionClass[];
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
  detect(input: { image: string; reviewPhoto?: boolean }): Promise<{ detections: RawDetection[]; elapsedMs: number; classes?: number }>;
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
  return match && !(match[2] === 'z' && Number(match[1]) > 7) ? `${match[2]}${match[1]}` : null;
};

const usable = (box: RawDetection): boolean =>
  Number.isFinite(box.x1) && Number.isFinite(box.y1) && Number.isFinite(box.x2) &&
  Number.isFinite(box.y2) && box.x2 > box.x1 && box.y2 > box.y1;

export interface TableCandidate extends RawDetection {
  alternative?: RawDetection;
}

export const uncertainDetection = (box: TableCandidate) =>
  box.confidence < .30 || !!(box.alternative && box.confidence - box.alternative.confidence < .06);

/** Class-specific NMS can return two names for the very same physical tile. */
export const tableCandidates = (boxes: RawDetection[]): TableCandidate[] => {
  const kept: TableCandidate[] = [];
  for (const box of boxes.filter(usable).sort((a, b) => b.confidence - a.confidence)) {
    const clash = kept.find(other => {
      const w = Math.max(0, Math.min(box.x2, other.x2) - Math.max(box.x1, other.x1));
      const h = Math.max(0, Math.min(box.y2, other.y2) - Math.max(box.y1, other.y1));
      const areaA = (box.x2 - box.x1) * (box.y2 - box.y1);
      const areaB = (other.x2 - other.x1) * (other.y2 - other.y1);
      const centered = Math.abs(box.x1 + box.x2 - other.x1 - other.x2) < .5 * Math.min(box.x2-box.x1, other.x2-other.x1)
        && Math.abs(box.y1 + box.y2 - other.y1 - other.y2) < .5 * Math.min(box.y2-box.y1, other.y2-other.y1);
      // A number and its 萬 can also be reported as nested, off-centre boxes.
      const fragment = areaA < areaB * .6 && w * h > areaA * .92;
      return fragment || w * h > .55 * (areaA + areaB - w * h) || (centered && w * h > .8 * Math.min(areaA, areaB));
    });
    if (!clash) kept.push({ ...box });
    else if (box.label !== clash.label && !clash.alternative &&
      (box.x2-box.x1)*(box.y2-box.y1) >= .6 * (clash.x2-clash.x1)*(clash.y2-clash.y1)) {
      clash.alternative = box;
    }
  }
  return kept;
};

/**
 * The player's hand is the bottom row of tiles. Detections are grouped by bottom edge so a
 * river row higher up the frame is never mixed into the hand, without any per-game coordinates.
 */
export const handKeysFromDetections = (detections: RawDetection[]): string[] => {
  const tiles = tableCandidates(detections);
  if (!tiles.length) return [];
  const bottom = Math.max(...tiles.map(box => box.y2));
  const heights = tiles.map(box => box.y2 - box.y1).sort((a, b) => a - b);
  const medianHeight = heights[Math.floor(heights.length / 2)];
  // Native detections use 0–1 coordinates. An eight-pixel minimum swallowed the entire table.
  const tolerance = medianHeight * 0.6;
  const row = tiles.filter(box => Math.abs(box.y2 - bottom) <= tolerance);
  if (row.some(box => !keyFromModelLabel(box.label) || uncertainDetection(box))) return [];
  return row.sort((a, b) => a.x1 - b.x1)
    .map(box => keyFromModelLabel(box.label))
    .filter((key): key is string => key !== null);
};
