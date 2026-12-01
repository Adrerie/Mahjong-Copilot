import { createTile } from '../constants';
import type { AnalysisResult, GameMode, GameState, Language, Tile } from '../types';
import { Suit } from '../types';
import { decodeEntryState, entryStorageKey, planImportedState } from './entryEditing';
import { analyzeGame } from './mahjongLogic';
import { validateGameState } from './inputValidation';
import { recognizeMcrScreenshot, type ScreenshotTile } from './mcrScreenshot';
import { detectTable, handKeysFromDetections } from './realTableDetector';
import {
  formatOverlayAnalysis, renderOverlayPanel, type OverlayPanelText, type OverlayView,
} from './overlayFormatter';
import { pushOverlayText, type OverlayFrame, type OverlayText, overlayUnavailableReason } from './gameOverlay';

export interface OverlayFrameOutcome {
  note: string;
  applied: boolean;
  handSize: number;
  /** Which reader produced the hand: the local model, or the fixed-layout screenshot reader. */
  source?: 'model' | 'screenshot';
  panel?: OverlayPanelText;
  view?: OverlayView;
  state?: GameState;
  result?: AnalysisResult;
}

const suitFromKey = (key: string): Suit | null => {
  const suit = key.charAt(0);
  if (suit === 'm') return Suit.Man;
  if (suit === 'p') return Suit.Pin;
  if (suit === 's') return Suit.Sou;
  if (suit === 'z') return Suit.Zihai;
  return null;
};

/** Recognized slots become tiles only when the key names a real tile; unknown slots stay out. */
export const tilesFromScreenshot = (slots: ScreenshotTile[]): Tile[] => {
  const tiles: Tile[] = [];
  for (const slot of slots) {
    if (!slot.key) continue;
    const suit = suitFromKey(slot.key);
    const value = Number(slot.key.slice(1));
    if (!suit || !Number.isInteger(value) || value < 1 || value > 9) continue;
    tiles.push(createTile(suit, value));
  }
  return tiles;
};

/** Recognized keys become tiles only when the key names a real tile; unknown keys stay out. */
export const tilesFromKeys = (keys: Array<string | null>): Tile[] => {
  const tiles: Tile[] = [];
  for (const key of keys) {
    if (!key) continue;
    const suit = suitFromKey(key);
    const value = Number(key.slice(1));
    if (!suit || !Number.isInteger(value) || value < 1 || value > 9) continue;
    tiles.push(createTile(suit, value));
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
  source?: 'model' | 'screenshot',
): OverlayFrameOutcome => {
  const head = source === 'model' ? '模型识牌' : source === 'screenshot' ? '截图识别' : '识别';
  if (hand.length < 13) {
    return { note: `${head}只得出 ${hand.length} 张手牌，未写入局面`, applied: false, handSize: hand.length, source };
  }
  const base: GameState = entry ?? {
    mode, wallCount: 0, voidSuit: null, hand: [], melds: [], discards: [], winSource: 'unknown',
  };
  const candidate = planImportedState(base, mode, hand, { importMode: 'continue' });
  const errors = validateGameState(candidate, lang);
  if (errors.length) {
    return { note: `${head}结果未通过校验：${errors[0]}`, applied: false, handSize: hand.length, source };
  }
  const result = analyzeGame(candidate, lang);
  const view = formatOverlayAnalysis(result, mode, lang);
  const panel = renderOverlayPanel(view);
  return {
    note: view.headline,
    applied: true,
    handSize: hand.length,
    source,
    panel: { ...panel, expanded: `${head} ${hand.length} 张\n${panel.expanded}` },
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
    // Read the frame with the local model first: it works on any table, not one game's layout.
    let hand: Tile[] = [];
    let source: 'model' | 'screenshot' = 'model';
    const detections = await detectTable(frame.image);
    // Say which stage produced nothing; "处理失败" alone sends people hunting for a crash.
    const detail = detections === null ? '本机模型不可用'
      : detections.length ? `模型 ${detections.length} 框` : '模型 0 框';
    if (detections && detections.length) hand = tilesFromKeys(handKeysFromDetections(detections));
    let fallbackNote = '';
    if (!hand.length) {
      source = 'screenshot';
      try {
        const blob = await (await fetch(frame.image)).blob();
        const file = new File([blob], 'overlay-frame.jpg', { type: blob.type || 'image/jpeg' });
        hand = tilesFromScreenshot(await recognizeMcrScreenshot(file));
      } catch (error) {
        // The fixed-layout reader only knows the 16:10 sample layout; refuse it, don't crash the frame.
        fallbackNote = error instanceof Error ? error.message : String(error);
      }
    }
    const outcome = buildOverlayOutcome(readStoredEntry(context.mode), context.mode, hand, context.lang, source);
    if (!outcome.applied) {
      outcome.note = `${outcome.note} · ${detail}${fallbackNote ? ` · 固定版式：${fallbackNote}` : ''}`;
    }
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

export const overlayFlowUnavailableReason = overlayUnavailableReason;