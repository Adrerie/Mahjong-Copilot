import { GameMode } from '../types';
import type { AnalysisResult, FanSuggestion, Language, Tile } from '../types';
import { TILE_OPTIONS } from './mcrScreenshot';

/** Collapsed panel keeps 2–4 lines; expanded reuses the same analysis, only longer. */
export interface OverlayView {
  headline: string;
  summary: string;
  patternLine: string;
  route: string;
  detailLines: string[];
  warning: string;
}

export interface OverlayPanelText {
  collapsed: string;
  expanded: string;
  warning: string;
}

const suitName: Record<string, string> = { m: '万', p: '筒', s: '条' };

export const overlayTileText = (tile: Tile): string => {
  const option = TILE_OPTIONS.find(item => item.key === `${tile.suit}${tile.value}`);
  return option ? option.name : `${suitName[String(tile.suit)] ?? ''}${tile.value}`;
};

const tileList = (tiles: Tile[], max: number): string => {
  const names = tiles.slice(0, max).map(overlayTileText);
  return names.length ? names.join(' / ') + (tiles.length > max ? ` 等${tiles.length}种` : '') : '';
};

/** A suggestion with未补齐的缺牌 is a direction, not something already构成。 */
const suggestionLine = (suggestion: FanSuggestion, lang: Language): string => {
  const complete = suggestion.missingTiles.length === 0;
  const label = complete
    ? (lang === 'zh' ? '已构成' : 'formed')
    : (lang === 'zh' ? '潜力' : 'potential');
  return `${suggestion.name}·${label}`;
};

const routeLabel = (result: AnalysisResult, mode: GameMode, lang: Language): string => {
  const zh = lang === 'zh';
  const best = result.bestDiscard;
  const strongPattern = result.suggestions.find(item => item.baseFan >= 6 && item.missingTiles.length <= 2);
  if (best && best.ukeireTiles >= 5) return zh ? '路线：牌效率优先' : 'Route: efficiency';
  if (strongPattern) return zh ? '路线：番型潜力优先' : 'Route: pattern value';
  if (mode === GameMode.Sichuan) return zh ? '路线：定缺内求稳' : 'Route: stay inside the void suit';
  return zh ? '路线：平衡' : 'Route: balanced';
};

const joinWarnings = (warnings: string[], max = 2): string => warnings.slice(0, max).join('；');

/**
 * Turns the existing AnalysisResult into overlay text. It never invents probabilities,
 * win rates or EV, and it never shows a discard while only 13 tiles are held.
 */
export const formatOverlayAnalysis = (
  result: AnalysisResult,
  mode: GameMode,
  lang: Language,
): OverlayView => {
  const zh = lang === 'zh';
  const detailLines: string[] = [];
  const warning = joinWarnings(result.warnings ?? []);
  let headline = zh ? '等待识别' : 'Waiting for a frame';
  let summary = '';
  let patternLine = '';
  let route = '';

  const patterns = (result.suggestions ?? []).slice(0, 2).map(item => suggestionLine(item, lang));
  patternLine = patterns.length
    ? (zh ? '牌型：' : 'Pattern: ') + patterns.join(zh ? ' · ' : ' · ')
    : '';

  if (result.status === 'invalid' || result.status === 'incomplete') {
    headline = zh ? '牌数不完整' : 'Hand size is incomplete';
    summary = zh ? '先补全手牌再识别' : 'Complete the hand first';
    if (result.scoreNote) detailLines.push(result.scoreNote);
  } else if (result.isWinning) {
    headline = zh ? '可以和牌' : 'Legal win';
    summary = result.scoreNote ?? '';
    route = routeLabel(result, mode, lang);
  } else if (result.status === 'completeShapeScoreUnverified') {
    headline = zh ? '结构成牌' : 'Winning shape';
    summary = zh ? '起和条件待确认' : 'Win conditions unverified';
    route = routeLabel(result, mode, lang);
  } else if (result.status === 'ready' || result.status === 'deadWait') {
    headline = result.status === 'deadWait'
      ? (zh ? '结构听牌（死叫）' : 'Structural wait (dead)')
      : (zh ? '结构听牌' : 'Structural wait');
    summary = (zh ? '待牌：' : 'Waits: ') + tileList(result.waitingTiles.map(item => item.tile), 5);
    if (mode === GameMode.MCR && !result.isWinning) {
      detailLines.push(zh ? '国标：8番资格仍需核对' : 'MCR: 8-fan eligibility still needs checking');
    }
    route = routeLabel(result, mode, lang);
  } else if (result.bestDiscard) {
    headline = (zh ? '建议：打 ' : 'Discard: ') + overlayTileText(result.bestDiscard.tile);
    const shantenText = result.shanten === null ? '' : `${result.shanten}${zh ? '向听' : '-shanten'}`;
    summary = zh
      ? `${shantenText} · ${result.bestDiscard.ukeireTiles}种${result.bestDiscard.ukeire}张进张`
      : `${shantenText} · ${result.bestDiscard.ukeireTiles} kinds / ${result.bestDiscard.ukeire} tiles`;
    detailLines.push((zh ? '原因：' : 'Why: ') + result.bestDiscard.reason);
    detailLines.push(zh
      ? `效率：${result.bestDiscard.ukeireTiles}种 / ${result.bestDiscard.ukeire}张`
      : `Efficiency: ${result.bestDiscard.ukeireTiles} kinds / ${result.bestDiscard.ukeire} tiles`);
    route = routeLabel(result, mode, lang);
  } else {
    // 13 tiles (or a draw turn without a legal discard set): show draws, never a discard.
    const improving = [...(result.improvingDraws ?? [])]
      .sort((a, b) => Number(Boolean(b.completesHand)) - Number(Boolean(a.completesHand)));
    const waitTiles = improving.filter(item => item.completesHand).map(item => item.tile);
    const improvingTiles = improving.filter(item => !item.completesHand).map(item => item.tile);
    headline = result.shanten === null
      ? (zh ? '13张：牌型待补' : '13 tiles: shape incomplete')
      : `${result.shanten}${zh ? '向听' : '-shanten'}`;
    if (waitTiles.length) {
      summary = (zh ? '待牌：' : 'Waits: ') + tileList(waitTiles, 5);
    } else if (improvingTiles.length) {
      summary = (zh ? '进张：' : 'Draws: ') + tileList(improvingTiles, 4);
    } else if (result.status === 'notReady') {
      summary = zh ? '暂无可改善进张' : 'No improving draw found';
    }
    if (improvingTiles.length && waitTiles.length) {
      detailLines.push((zh ? '有效进张：' : 'Improving: ') + tileList(improvingTiles, 6));
    }
    if (result.improvingDrawsNote) detailLines.push(result.improvingDrawsNote);
    route = routeLabel(result, mode, lang);
  }

  if (result.scoreNote && !detailLines.includes(result.scoreNote) && result.isWinning) {
    detailLines.push(result.scoreNote);
  }
  if (patternLine) detailLines.push(patternLine);
  if (warning) detailLines.push((zh ? '警告：' : 'Warning: ') + warning);

  return { headline, summary, patternLine, route, detailLines, warning };
};

/** Native panel text: collapsed stays short, expanded carries the explanation. */
export const renderOverlayPanel = (view: OverlayView): OverlayPanelText => {
  const collapsed = [view.headline, view.summary, view.route].filter(Boolean).join('\n');
  const expanded = [view.headline, view.summary, view.patternLine, ...view.detailLines]
    .filter(Boolean)
    .join('\n');
  return { collapsed, expanded, warning: view.warning };
};