import { createTile } from '../constants';
import { GameMode, type AnalysisResult, type GameState, type Language, type Meld, type Tile } from '../types';
import { decodeEntryState, entryStorageKey, planImportedState } from './entryEditing';
import { analyzeGame } from './mahjongLogic';
import { validateGameState } from './inputValidation';
import { TILE_OPTIONS, type ScreenshotTile } from './mcrScreenshot';
import { storeVerifiedGameGlyphs } from './gameTileFaces';
import { prepareGameFrame, recognizeGameHand } from './gameHandScan';
import { compareHandSnapshots, type HandDelta } from './gameSnapshot';
import { readGameRiver, rememberRiver, type RiverSlot } from './gameRiver';
import { suggestRiverCheck } from './riverReview';
import { readGameClaim } from './gameClaim';
import { readVisibleMelds } from './gameOpenMeld';
import { analyzeClaim, type GameClaim } from './claimAnalyzer';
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
  lang?: Language;
  river?: RiverSlot[];
  /** Only these discards could change the current wait warning. */
  riverCheck?: RiverSlot[];
  visibleMelds?: Meld[];
  claimOptions?: Meld[];
  meldOptions?: Meld[];
  needsMeld?: boolean;
  previous?: GameState | null;
  change?: HandDelta;
  resynced?: boolean;
}

export interface OverlayReview {
  river?: RiverSlot[];
  confirmedDiscard?: string;
  newRound?: boolean;
  claim?: GameClaim;
  confirmedMeld?: Meld;
  exposedCount?: number;
  visibleMelds?: Meld[];
  meldOptions?: Meld[];
  needsMeld?: boolean;
}

const tileKey = (tile: Tile) => `${tile.suit}${tile.value}`;
const sameMelds = (left: Meld[], right: Meld[]) => {
  const labels = (groups: Meld[]) => groups.map(m =>
    [m.type, m.kongKind, ...m.tiles.map(tileKey).sort()].join(':')).sort();
  if (left.length !== right.length) return false;
  const other = labels(right);
  return labels(left).every((s, i) => s === other[i]);
};
const tileName = (key: string, lang: Language) => lang === 'zh'
  ? TILE_OPTIONS.find(t => t.key === key)?.name ?? key : key;

// Claim options keep the original hand tiles by reference. Only offer a shortcut
// for an exposed group if those exact face counts left the hand. The offered
// tile itself was never in the hand, even if its face matches a concealed pair.
const matchingMeldOptions = (before: Tile[], after: Tile[], options: Meld[]) => {
  const delta = compareHandSnapshots(before.map(tileKey), after.map(tileKey));
  return options.filter(meld => {
    const remaining = delta.removed.slice();
    for (const tile of meld.tiles) {
      if (!before.includes(tile)) continue;
      const index = remaining.indexOf(tileKey(tile));
      if (index < 0) return false;
      remaining.splice(index, 1);
    }
    // One discard may already have followed the call. Only a kong can also
    // have a replacement draw before the next observation.
    return remaining.length <= 1 && delta.added.length <= Number(meld.type === 'gang');
  });
};

export function overlayChangeText(outcome: OverlayFrameOutcome, lang: Language) {
  const zh = lang === 'zh';
  if (outcome.resynced) return zh ? '已按本帧重建，未沿用旧牌河' : 'Rebuilt from this frame without previous discards';
  const delta = outcome.change;
  if (!delta) return '';
  if (delta.kind === 'draw') return (zh ? '手牌多一张' : 'Added ') + tileName(delta.added[0], lang);
  if (delta.kind === 'discard') return (zh ? '手牌少一张' : 'Removed ') + tileName(delta.removed[0], lang);
  if (delta.kind === 'ambiguous') return zh ? '画面间有换牌，未推断摸打' : 'Tiles changed between frames. No actions inferred.';
  return '';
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
 * overlay text. Only confirmed melds count towards a shorter concealed hand.
 */
export const buildOverlayOutcome = (
  entry: GameState | null,
  mode: GameMode,
  hand: Tile[],
  lang: Language,
  source?: OverlaySource,
  slots?: ScreenshotTile[],
  gap?: HandGap,
  review: OverlayReview = {},
  unchangedResult?: AnalysisResult,
): OverlayFrameOutcome => {
  const head = source === 'model' ? '模型识牌' : source === 'game' ? '牌桌识别' : '识别';
  const pending = (note: string): OverlayFrameOutcome => ({
    note, applied: false, handSize: hand.length, source, slots, gap, previous: entry, river: review.river,
    visibleMelds: review.visibleMelds, meldOptions: review.meldOptions, needsMeld: review.needsMeld,
  });
  const recorded = review.newRound ? [] : entry?.melds ?? [];
  const exposed = review.visibleMelds?.length ? review.visibleMelds : recorded;
  const melds = review.confirmedMeld ? [...exposed, review.confirmedMeld] : exposed;
  const meldCount = melds.length;
  if (!hand.length) {
    // A menu can split into a row of pale rectangles. Only offer correction
    // if the row could form a hand on its own or with the recorded melds.
    if (slots?.length && ([13, 14].includes(slots.length) || [13, 14].includes(slots.length + 3 * meldCount))) {
      return pending(lang === 'zh' ? '没看清牌面，点这里核对或重新识别' : 'Tap here to check the tiles or scan again.');
    }
    return {
      note: lang === 'zh' ? '没看到手牌，进入牌桌后再点「识」' : 'Open the table and tap again when your hand is visible.',
      applied: false, handSize: 0, source, previous: entry,
    };
  }
  if (slots?.length && hand.length !== slots.length) {
    const positions = slots.filter(s => !s.key).map(s => s.index+1).join('、');
    return pending(lang === 'zh' ? `请点这里，确认第 ${positions} 张牌` : `Tap to check tile ${positions}`);
  }
  if (gap && gap.face === undefined) {
    if (gap.index === 0) return pending(lang === 'zh' ? '最左侧有空位，点这里确认' : 'Tap to check the leftmost gap');
    return pending(lang === 'zh' ? `第 ${gap.index} 张后有空位，点这里确认` : `Tap to check the gap after tile ${gap.index}`);
  }
  if (gap?.face) {
    const [extra] = tilesFromKeys([gap.face]);
    if (!extra) return pending('请重新选择空位处的牌面');
    hand = [...hand.slice(0, gap.index), extra, ...hand.slice(gap.index)];
  }
  // A visible base confirms the layout, not the identity of a previous round's meld.
  if (review.exposedCount && !review.visibleMelds?.length && !review.confirmedMeld &&
      !review.newRound && entry?.hand.length && [13, 14].includes(hand.length + 3 * review.exposedCount) &&
      compareHandSnapshots(entry.hand.map(tileKey), hand.map(tileKey), review.exposedCount).added.length > 1) {
    return {
      ...pending(lang === 'zh' ? '手牌已变化，请重新核对副露' : 'Hand changed. Check the exposed groups again.'),
      previous: null, meldOptions: undefined, needsMeld: review.exposedCount === 1,
    };
  }
  if (hand.length + 3 * meldCount < 13) {
    if (review.meldOptions?.length || review.needsMeld) {
      const meldOptions = entry && review.meldOptions && matchingMeldOptions(entry.hand, hand, review.meldOptions);
      return { ...pending(lang === 'zh' ? '点这里确认吃碰杠' : 'Tap to confirm your meld'), meldOptions, needsMeld: true };
    }
    return pending(lang === 'zh' ? `只得出 ${hand.length} 张手牌，请核对吃碰杠或再点一次`
      : 'Check your melds or return to the game and tap again.');
  }
  if (mode === GameMode.MCR && hand.length + 3 * meldCount === 14 &&
      (review.claim?.key || review.claim?.actions.some(action => action === 'chi' || action === 'pong'))) {
    return pending(lang === 'zh' ? '桌面来牌与手牌张数不符，请重新识别' : 'Offered tile conflicts with the hand size. Scan again.');
  }
  const base: GameState = entry ?? {
    mode, wallCount: null, voidSuit: null, hand: [], melds: [], discards: [], winSource: 'unknown',
  };
  const change = base.hand.length ? compareHandSnapshots(base.hand.map(tileKey), hand.map(tileKey), meldCount) : undefined;
  // A pong upgraded to a kong can also remove one concealed tile. Never replay it as a discard.
  if (change?.kind === 'discard' && !sameMelds(melds, base.melds)) change.kind = 'ambiguous';
  // An unrelated hand is useful to analyse but must not inherit another round's pool or win facts.
  const resynced = !!review.newRound || (!!review.visibleMelds?.length && !!change && change.added.length > 1) ||
    (hand.length >= 13 && (!!base.melds.length ||
    !!change && (change.added.length > 1 || change.removed.length > 1)));
  const selected = review.river?.filter(slot => slot.included && slot.key) ?? [];
  const confirmed = !resynced && !selected.length && change?.kind === 'discard' &&
    review.confirmedDiscard === change.removed[0]
    ? base.hand.find(tile => tileKey(tile) === change.removed[0]) : undefined;
  const candidate = planImportedState(base, mode, hand, {
    importMode: resynced ? 'replace' : 'continue',
    visibleRiver: selected.length ? tilesFromScreenshot(selected) : undefined,
    confirmedDiscard: confirmed,
  });
  if (review.confirmedMeld || review.visibleMelds?.length) candidate.melds = melds;
  if (resynced) candidate.wallCount = null;
  const errors = validateGameState(candidate, lang);
  if (errors.length) {
    return pending(errors[0]);
  }
  const result = unchangedResult ?? analyzeGame(candidate, lang);
  const view = formatOverlayAnalysis(result, mode, lang);
  const outcome: OverlayFrameOutcome = {
    note: view.headline,
    applied: true,
    lang,
    handSize: hand.length,
    source,
    slots,
    gap,
    river: review.river, visibleMelds: review.visibleMelds, previous: entry, change: confirmed ? undefined : change, resynced,
    view,
    state: candidate,
    result,
  };
  const changeText = overlayChangeText(outcome, lang);
  const confirmedCount = candidate.discards.length;
  if (source === 'game' && confirmedCount && confirmedCount < (review.river?.length ?? 0) && !result.isWinning) {
    view.summary += lang === 'zh' ? `\n仅扣已核对的${confirmedCount}张弃牌` : `\nOnly ${confirmedCount} discards counted`;
  } else if (source === 'game' && !confirmedCount && !result.isWinning && review.river?.length) {
    const reviewWaits = suggestRiverCheck(result, review.river, lang);
    if (reviewWaits) {
      outcome.riverCheck = reviewWaits.slots;
      view.detailLines.unshift((lang === 'zh' ? '仅按手牌：' : 'Hand only: ') + view.headline + ' · ' + view.summary);
      view.headline = outcome.note = reviewWaits.headline;
      view.summary = reviewWaits.summary;
    } else {
      view.summary += lang === 'zh' ? '\n未扣牌河，点此核对' : '\nTap to include discards';
    }
  }
  if (review.claim && mode === GameMode.MCR && hand.length + meldCount * 3 === 13) {
    const [tile] = tilesFromKeys([review.claim.key]);
    const decision = tile && analyzeClaim(candidate, result, tile, review.claim.actions, lang);
    view.detailLines.unshift(view.headline + ' · ' + view.summary);
    view.headline = outcome.note = decision?.headline ?? (lang === 'zh' ? '请核对桌面来牌' : 'Check the offered tile');
    view.summary = decision?.summary ?? (lang === 'zh' ? '看清牌面后再选操作' : 'Check the tile before calling');
    view.patternLine = view.route = '';
    outcome.claimOptions = decision?.options;
  } else if (review.claim?.actions.includes('kong') && !review.claim.key && !result.isWinning && mode === GameMode.MCR) {
    const four = hand.filter((tile, i) => hand.findIndex(t => tileKey(t) === tileKey(tile)) === i &&
      hand.filter(t => tileKey(t) === tileKey(tile)).length === 4);
    const upgrades = candidate.melds.filter(m => m.type === 'pong' && hand.some(t => tileKey(t) === tileKey(m.tiles[0])));
    if (four.length || upgrades.length) {
      outcome.claimOptions = four.map(tile => ({
        type: 'gang', id: 'concealed-' + tile.id, kongKind: 'concealed',
        tiles: hand.filter(t => tileKey(t) === tileKey(tile)),
      }));
      view.detailLines.unshift(view.headline + ' · ' + view.summary);
      const labels = [
        ...four.map(t => (lang === 'zh' ? '可暗杠 ' : 'Concealed kong ') + overlayTileText(t)),
        ...upgrades.map(m => (lang === 'zh' ? '可补杠 ' : 'Added kong ') + overlayTileText(m.tiles[0])),
      ];
      view.headline = outcome.note = labels.join(' / ');
      view.summary = lang === 'zh' ? '先选操作，杠后按补牌重算' : 'Recheck after the replacement draw';
    }
  }
  const riverText = lang === 'zh' ? `已计入 ${confirmedCount} 张弃牌` : `${confirmedCount} confirmed discards`;
  const meldText = candidate.melds.length
    ? (lang === 'zh' ? '已计入' + candidate.melds.map(m => m.type === 'chi' ? '吃' + m.tiles.map(overlayTileText).join(' ')
      : (m.type === 'pong' ? '碰' : '杠') + overlayTileText(m.tiles[0])).join('、') : `${candidate.melds.length} recorded melds`) : '';
  const turn = result.bestDiscard && (lang === 'zh' ? '轮到你出牌时参考' : 'For your discard turn only');
  view.detailLines.push(...[changeText, riverText, meldText, turn].filter(Boolean));
  const panel = renderOverlayPanel(view);
  outcome.panel = { ...panel, expanded: `${head} ${hand.length} 张：${hand.map(overlayTileText).join(' ')}\n${panel.expanded}` };
  return outcome;
};

/**
 * Every frame must say something on the overlay, including the failures. A frame that only
 * updates the in-app note looks exactly like a dead button once the user is inside the game.
 */
export const overlayTextForOutcome = (outcome: OverlayFrameOutcome): OverlayText =>
  outcome.panel ?? { collapsed: outcome.note, expanded: outcome.note, warning: '' };

let unnumberedFrameBusy = false;

export interface OverlayFlowContext {
  mode: GameMode;
  lang: Language;
  previous?: GameState | null;
  last?: OverlayFrameOutcome | null;
  onOutcome?: (outcome: OverlayFrameOutcome) => void;
}

/** The native service expires numbered requests, including any late JS replies. */
export const handleOverlayFrame = async (
  frame: OverlayFrame,
  context: OverlayFlowContext,
): Promise<OverlayFrameOutcome | null> => {
  if (!frame.frameId && unnumberedFrameBusy) return null;
  if (!frame.frameId) unnumberedFrameBusy = true;
  try {
    const blob = await (await fetch(frame.image)).blob();
    // The overlay only ever runs on the game's own screen, so read that screen directly: the
    // tile row is fixed by the layout, while the photo model was trained on real tables.
    let slots: ScreenshotTile[] = [];
    let gap: HandGap | undefined;
    let river: RiverSlot[] = [];
    let claim: GameClaim | undefined;
    let visibleMelds: Meld[] | undefined;
    let meldOptions: Meld[] | undefined;
    let needsMeld = false;
    let exposedCount = 0;
    const last = context.last;
    const prior = last?.state ?? context.previous;
    try {
      const bitmap = await createImageBitmap(blob);
      try {
        const framePixels = prepareGameFrame(bitmap);
        if (context.mode === GameMode.MCR) {
          claim = readGameClaim(framePixels);
          const observed = readVisibleMelds(framePixels);
          if (observed.length) visibleMelds = observed;
        }
        // The scan only skips groups with the exposed base geometry. A possible
        // action on the last frame is a choice to review, never a recorded call.
        const known = prior?.melds.length ?? 0;
        const scan = await recognizeGameHand(framePixels, context.mode === GameMode.MCR ? 4 : known);
        slots = scan.slots;
        exposedCount = scan.exposedCount;
        if (!visibleMelds && scan.exposedCount === known + 1 && [13, 14].includes(slots.length + scan.exposedCount * 3)) {
          needsMeld = true;
          meldOptions = last?.claimOptions;
        }
        if (scan.gapIndex !== null) gap = { index: scan.gapIndex };
        if (context.mode === GameMode.MCR && slots.some(s => s.key) && (!gap || frame.retryOf)) {
          river = readGameRiver(framePixels);
        }
      } finally {
        bitmap.close();
      }
    } catch {
      // A hidden or cropped row can still be retried with a manual capture.
    }
    // A selected tile can disappear or show a partial face during the draw animation.
    // Never reconstruct it from the last hand.
    // The service owns the one pending retry and cancels it when sharing or review stops.
    const unknown = slots.filter(s => !s.key).length;
    const unclearFace = frame.automatic && unknown > 0 && unknown < slots.length && (unknown === 1 || exposedCount > 0);
    if ((gap || unclearFace) && frame.frameId && !frame.retryOf) {
      const note = gap
        ? (context.lang === 'zh' ? '正在重看空位…' : 'Checking the gap…')
        : (context.lang === 'zh' ? '正在重看牌面…' : 'Checking the tile…');
      if (await pushOverlayText({ collapsed: note, expanded: note, warning: '' },
        { frameId: frame.frameId, retryGap: true })) return null;
    }
    let hand = tilesFromScreenshot(slots);
    let source: OverlaySource = 'game';
    if (!slots.length && !frame.automatic && !frame.retryOf) {
      // No tile row at all: fall back to the model, which is the only reader that is not layout-bound.
      source = 'model';
      const detections = await detectTable(frame.image);
      if (detections?.length) hand = tilesFromKeys(handKeysFromDetections(detections));
    }
    const unchanged = last?.state?.mode === context.mode && last.lang === context.lang &&
      (!visibleMelds || sameMelds(visibleMelds, last.state.melds)) && !needsMeld &&
      !gap && slots.length === hand.length &&
      last.state.hand.length === hand.length && hand.every((t, i) => tileKey(t) === tileKey(last.state!.hand[i]));
    // Keep an unconfirmed 14→13 change available while the same 13 tiles are still shown.
    const previous = unchanged && last?.change?.kind === 'discard' ? last.previous :
      last?.state ?? context.previous;
    const outcome = buildOverlayOutcome(previous === undefined ? readStoredEntry(context.mode) : previous,
      context.mode, hand, context.lang, source, slots, gap, { river, claim, visibleMelds, meldOptions, needsMeld, exposedCount },
      unchanged ? last.result : undefined);
    if (!await pushOverlayText(overlayTextForOutcome(outcome), { frameId: frame.frameId, pauseAuto: !outcome.applied })) return null;
    context.onOutcome?.(outcome);
    return outcome;
  } catch {
    const outcome: OverlayFrameOutcome = {
      note: '这一帧未能读取，请回到牌桌后再点悬浮球。',
      applied: false,
      handSize: 0,
    };
    if (!await pushOverlayText(overlayTextForOutcome(outcome), { frameId: frame.frameId, pauseAuto: true })) return null;
    context.onOutcome?.(outcome);
    return outcome;
  } finally {
    if (!frame.frameId) unnumberedFrameBusy = false;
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
  review: OverlayReview = {},
): Promise<OverlayFrameOutcome> => {
  const outcome = buildOverlayOutcome(
    context.previous === undefined ? readStoredEntry(context.mode) : context.previous,
    context.mode, tilesFromScreenshot(slots), context.lang, 'game', slots, gap, review,
  );
  if (outcome.applied) {
    storeVerifiedGameGlyphs(slots);
    const selected = review.river?.filter(s => s.included && s.key) ?? [];
    if (selected.length) rememberRiver(selected);
    outcome.previous = outcome.state;
    outcome.change = undefined;
  }
  await pushOverlayText(overlayTextForOutcome(outcome), { pauseAuto: true });
  context.onOutcome?.(outcome);
  return outcome;
};

export const overlayFlowUnavailableReason = overlayUnavailableReason;
