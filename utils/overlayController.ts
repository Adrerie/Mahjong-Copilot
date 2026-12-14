import { createTile } from '../constants';
import type { AnalysisResult, GameMode, GameState, Language, Tile } from '../types';
import { decodeEntryState, entryStorageKey, planImportedState } from './entryEditing';
import { analyzeGame } from './mahjongLogic';
import { validateGameState } from './inputValidation';
import { TILE_OPTIONS, type ScreenshotTile } from './mcrScreenshot';
import { storeVerifiedGameGlyphs } from './gameTileFaces';
import { recognizeGameHand } from './gameHandScan';
import { detectTable, handKeysFromDetections } from './realTableDetector';
import {
  formatOverlayAnalysis, overlayTileText, renderOverlayPanel, type OverlayPanelText, type OverlayView,
} from './overlayFormatter';
import { pushOverlayText, type OverlayFrame, type OverlayText, overlayUnavailableReason } from './gameOverlay';

/** Which reader produced the hand: the game's own tile row, or the photo model. */
export type OverlaySource = 'game' | 'model';

export interface HandGap {
  /** Position between visible faces. Undefined awaits confirmation; null means the gap is empty. */
  index: number;
  face?: string | null;
}

export interface OverlayFrameOutcome {
  note: string;
  applied: boolean;
  handSize: number;
  source?: OverlaySource;
  /** Every slot the game reader found, unknown faces included, so the user can correct them. */
  slots?: ScreenshotTile[];
  gap?: HandGap;
  panel?: OverlayPanelText;
  view?: OverlayView;
  state?: GameState;
  result?: AnalysisResult;
}

/** Recognized slots become tiles only when the key names a real tile; unknown slots stay out. */
export const tilesFromScreenshot = (slots: ScreenshotTile[]): Tile[] => tilesFromKeys(slots.map(s => s.key));

/** Recognized keys become tiles only when the key names a real tile; unknown keys stay out. */
export const tilesFromKeys = (keys: Array<string | null>): Tile[] => {
  const tiles: Tile[] = [];
  for (const key of keys) {
    const option = TILE_OPTIONS.find(tile => tile.key === key);
    if (option) tiles.push(createTile(option.suit, option.value));
  }
  return tiles;
};

export const readStoredEntry = (mode: GameMode): GameState | null => {
  try {
    return decodeEntryState(localStorage.getItem(entryStorageKey(mode)), mode);
  } catch {
    return null;
  }
};

/**
 * Pure part of the overlay flow: one recognized hand becomes a validated state plus the
 * overlay text. Fewer than 13 tiles never produces a discard and never enters the state.
 */
export const buildOverlayOutcome = (
  entry: GameState | null,
  mode: GameMode,
  hand: Tile[],
  lang: Language,
  source?: OverlaySource,
  slots?: ScreenshotTile[],
  gap?: HandGap,
): OverlayFrameOutcome => {
  const head = source === 'model' ? '模型识牌' : source === 'game' ? '牌桌识别' : '识别';
  const pending = (note: string): OverlayFrameOutcome => ({
    note, applied: false, handSize: hand.length, source, slots, gap,
  });
  if (slots?.length && hand.length !== slots.length) {
    return pending(`识出 ${hand.length}/${slots.length} 张，请核对未识别的牌面`);
  }
  if (gap && gap.face === undefined) {
    return pending(`可见 ${hand.length} 张，第 ${gap.index} 张后有空位。请再点悬浮球或回主界面确认。`);
  }
  if (gap?.face) {
    const [extra] = tilesFromKeys([gap.face]);
    if (!extra) return pending('请重新选择空位处的牌面');
    hand = [...hand.slice(0, gap.index), extra, ...hand.slice(gap.index)];
  }
  if (hand.length < 13) {
    return pending(`${head}只得出 ${hand.length} 张手牌，未写入局面`);
  }
  const base: GameState = entry ?? {
    mode, wallCount: null, voidSuit: null, hand: [], melds: [], discards: [], winSource: 'unknown',
  };
  // YOLO can be a fallback for a game frame. Only a new photo starts a fresh position.
  const candidate = planImportedState(base, mode, hand, { importMode: 'continue' });
  const errors = validateGameState(candidate, lang);
  if (errors.length) {
    return pending(`${head}结果未通过校验：${errors[0]}`);
  }
  const result = analyzeGame(candidate, lang);
  const view = formatOverlayAnalysis(result, mode, lang);
  const panel = renderOverlayPanel(view);
  return {
    note: view.headline,
    applied: true,
    handSize: hand.length,
    source,
    slots,
    gap,
    panel: { ...panel, expanded: `${head} ${hand.length} 张：${hand.map(overlayTileText).join(' ')}\n${panel.expanded}` },
    view,
    state: candidate,
    result,
  };
};

/**
 * Every frame must say something on the overlay, including the failures. A frame that only
 * updates the in-app note looks exactly like a dead button once the user is inside the game.
 */
export const overlayTextForOutcome = (outcome: OverlayFrameOutcome): OverlayText =>
  outcome.panel ?? { collapsed: outcome.note, expanded: outcome.note, warning: '' };

let busy = false;

export interface OverlayFlowContext {
  mode: GameMode;
  lang: Language;
  onOutcome?: (outcome: OverlayFrameOutcome) => void;
}

/** Handles one captured frame. A second tap while a frame is still running is ignored. */
export const handleOverlayFrame = async (
  frame: OverlayFrame,
  context: OverlayFlowContext,
): Promise<OverlayFrameOutcome | null> => {
  if (busy) return null;
  busy = true;
  try {
    const blob = await (await fetch(frame.image)).blob();
    const file = new File([blob], 'overlay-frame.jpg', { type: blob.type || 'image/jpeg' });
    // The overlay only ever runs on the game's own screen, so read that screen directly: the
    // tile row is fixed by the layout, while the photo model was trained on real tables.
    let slots: ScreenshotTile[] = [];
    let gap: HandGap | undefined;
    let scanError = '';
    try {
      const scan = await recognizeGameHand(file);
      slots = scan.slots;
      if (scan.gapIndex !== null) gap = { index: scan.gapIndex };
    } catch (error) {
      scanError = error instanceof Error ? error.message : String(error);
    }
    let hand = tilesFromScreenshot(slots);
    let source: OverlaySource = 'game';
    // Say which stage produced nothing; "处理失败" alone sends people hunting for a crash.
    let detail = scanError ? `牌桌扫描：${scanError}` : '';
    if (!slots.length) {
      // No tile row at all: fall back to the model, which is the only reader that is not layout-bound.
      source = 'model';
      const detections = await detectTable(frame.image);
      const modelDetail = detections === null ? '本机模型不可用'
        : detections.length ? `模型 ${detections.length} 框` : '模型 0 框';
      detail = detail ? `${detail} · ${modelDetail}` : modelDetail;
      if (detections?.length) hand = tilesFromKeys(handKeysFromDetections(detections));
    }
    const outcome = buildOverlayOutcome(readStoredEntry(context.mode), context.mode, hand, context.lang, source, slots, gap);
    if (!outcome.applied && detail) outcome.note += ` · ${detail}`;
    await pushOverlayText(overlayTextForOutcome(outcome));
    context.onOutcome?.(outcome);
    return outcome;
  } catch (error) {
    const outcome: OverlayFrameOutcome = {
      note: `这一帧处理失败：${String(error)}`,
      applied: false,
      handSize: 0,
    };
    await pushOverlayText({ collapsed: outcome.note, expanded: outcome.note, warning: '' });
    context.onOutcome?.(outcome);
    return outcome;
  } finally {
    busy = false;
  }
};

/**
 * The user fixed the flagged faces. Remember them on-device and re-run the same slots, so the
 * next frame of this game is recognized without another correction. Never a re-scan, never a guess.
 */
export const confirmOverlaySlots = async (
  slots: ScreenshotTile[],
  context: OverlayFlowContext,
  gap?: HandGap,
): Promise<OverlayFrameOutcome> => {
  const outcome = buildOverlayOutcome(
    readStoredEntry(context.mode), context.mode, tilesFromScreenshot(slots), context.lang, 'game', slots, gap,
  );
  if (outcome.applied) storeVerifiedGameGlyphs(slots);
  await pushOverlayText(overlayTextForOutcome(outcome));
  context.onOutcome?.(outcome);
  return outcome;
};

export const overlayFlowUnavailableReason = overlayUnavailableReason;
