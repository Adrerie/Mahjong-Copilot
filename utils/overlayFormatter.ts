import { GameMode } from '../types';
import { TEXT } from '../constants';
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

/** Keep shape-only waits in the breakdown. The short answer shows which wins are confirmed. */
export const waitSummary = (live: AnalysisResult['waitingTiles'], lang: Language,
  name: (tile: Tile) => string = overlayTileText): string => {
  const zh = lang === 'zh';
  const names = (items: typeof live) => items.slice(0, 4).map(w => name(w.tile)).join(' / ') +
    (items.length > 4 ? (zh ? ` 等${items.length}种` : ` (+${items.length - 4})`) : '');
  const prefix = zh ? '等 ' : 'Wait for ';
  if (!live.length) return '';
  if (!live.some(w => w.mcr)) return prefix + names(live);
  const claim = live.filter(w => w.mcr?.claim.eligibility === 'met');
  const drawOnly = live.filter(w => w.mcr?.selfDraw.eligibility === 'met' && w.mcr.claim.eligibility !== 'met');
  const fanRange = (items: typeof live, source: 'selfDraw' | 'claim') => {
    const values = items.map(w => w.mcr![source].confirmedFan);
    const low = Math.min(...values), high = Math.max(...values);
    return (low === high ? String(low) : `${low}–${high}`) + (zh ? '番' : ' fan');
  };
  if (claim.length && drawOnly.length) return (zh ? '点和 ' : 'Claim ') + names(claim) +
    (zh ? ' · 仅自摸 ' : ' · Draw only ') + names(drawOnly);
  if (claim.length) {
    const selfDraw = claim.every(w => w.mcr.selfDraw.eligibility === 'met')
      ? (zh ? ' · 自摸' : ' · Draw ') + fanRange(claim, 'selfDraw') : '';
    return prefix + names(claim) + (zh ? '\n点和' : '\nClaim ') + fanRange(claim, 'claim') + selfDraw;
  }
  if (drawOnly.length) return prefix + names(drawOnly) + (zh ? ' · 仅自摸' : ' · Draw only ') + fanRange(drawOnly, 'selfDraw');
  const score = live.length === 1 && live[0].mcr;
  return prefix + names(live) + (score
    ? (zh ? ` · 自摸${score.selfDraw.confirmedFan}番 / 点和${score.claim.confirmedFan}番待核`
      : ` · Draw ${score.selfDraw.confirmedFan} / claim ${score.claim.confirmedFan}, check 8 fan`)
    : (zh ? ' · 8番待核' : ' · Check 8 fan'));
};

export const improvementExample = (example: NonNullable<AnalysisResult['bestDiscard']>['improvement'],
  lang: Language, name: (tile: Tile) => string = overlayTileText): string => {
  if (!example) return '';
  const { draw, discard, wait, source, confirmedFan } = example;
  return lang === 'zh'
    ? `例如摸${name(draw)}后打${name(discard)}，再${source === 'claim' ? '点和' : '自摸'}${name(wait)}可达${confirmedFan}番`
    : `Example: draw ${name(draw)}, discard ${name(discard)}, then ${source === 'claim' ? 'claim' : 'draw'} ${name(wait)} for ${confirmedFan} fan.`;
};

const suggestionLine = (suggestion: FanSuggestion, lang: Language, winningShape: boolean): string => {
  const complete = winningShape && suggestion.missingTiles.length === 0;
  const label = complete
    ? (lang === 'zh' ? '已构成' : 'formed')
    : (lang === 'zh' ? '潜力' : 'potential');
  return `${suggestion.name}·${label}`;
};

const routeLabel = (result: AnalysisResult, mode: GameMode, lang: Language): string => {
  const zh = lang === 'zh';
  const best = result.bestDiscard;
  if (mode === GameMode.Sichuan && result.suggestions.some(s => s.name === TEXT[lang].huaZhu)) {
    return zh ? '先打完定缺花色' : 'Discard the void suit first';
  }
  if (best?.improvement) return '';
  if (best?.shantenAfter === 0 && mode === GameMode.MCR) return '';
  if (best) return zh ? '路线：牌效率优先' : 'Route: efficiency';
  if (mode === GameMode.Sichuan) return zh ? '路线：保留两门有效牌' : 'Route: keep the two playable suits';
  return '';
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

  const patterns = result.isWinning && mode === GameMode.MCR
    ? result.suggestions.flatMap(item => item.patternDetails).filter(detail => /\(\d+番\)$/.test(detail)).slice(0, 3)
    : result.suggestions.filter(s => s.name !== TEXT[lang].huaZhu).slice(0, 2)
      .map(item => suggestionLine(item, lang, !!result.isWinning));
  patternLine = patterns.length
    ? (zh ? '牌型：' : 'Pattern: ') + patterns.join(' · ')
    : '';

  if (result.status === 'invalid' || result.status === 'incomplete') {
    headline = zh ? '牌数不完整' : 'Hand size is incomplete';
    summary = zh ? '先补全手牌再识别' : 'Complete the hand first';
    if (result.scoreNote) detailLines.push(result.scoreNote);
  } else if (result.isWinning || result.status === 'completeShapeScoreUnverified') {
    headline = zh ? '结构成牌' : 'Winning shape';
    summary = zh ? '起和条件待确认' : 'Win conditions unverified';
    if (result.isWinning && (mode === GameMode.Sichuan || result.mcrEligibility === 'met')) {
      if (!result.contextPending) headline = zh ? '可以和牌' : 'Legal win';
      summary = mode === GameMode.Sichuan
        ? result.suggestions[0]?.scoreText ?? ''
        : (zh ? '已达8番起和线' : '8-fan minimum met');
    } else if (mode === GameMode.MCR) {
      summary = result.mcrEligibility === 'unmet'
        ? (zh ? '不足8番' : 'Below 8 fan')
        : (zh ? '8番起和待核' : '8-fan minimum unverified');
    }
    if (mode === GameMode.MCR && result.scoreEstimate != null) {
      summary += zh ? ` · 已确认${result.scoreEstimate}番` : ` · ${result.scoreEstimate} fan confirmed`;
    }
  } else if (result.status === 'ready' || result.status === 'deadWait') {
    headline = result.status === 'deadWait'
      ? (zh ? '等的牌都已见完' : 'No copies of these waits remain')
      : (zh ? '已听牌' : 'Ready');
    const live = result.waitingTiles.filter(w => w.remaining > 0);
    const meets = live.some(w => w.mcr?.claim.eligibility === 'met' || w.mcr?.selfDraw.eligibility === 'met');
    if (live.length && mode === GameMode.MCR && !meets) {
      headline = zh ? '听牌，先核对 8 番' : 'Check the 8-fan minimum';
    }
    summary = waitSummary(live, lang);
    route = routeLabel(result, mode, lang);
  } else if (result.bestDiscard && !result.improvingDraws) {
    headline = (zh ? '建议：打 ' : 'Discard: ') + overlayTileText(result.bestDiscard.tile);
    const after = result.bestDiscard.shantenAfter ?? result.shanten;
    const shantenText = after == null ? '' : zh ? (after === 0 ? '听牌' : `差${after}步听牌`) : `${after}-shanten`;
    summary = zh
      ? (result.bestDiscard.ukeire ? `${shantenText} · ${result.bestDiscard.ukeireTiles}种未见${result.bestDiscard.ukeire}张` : '没有未见的进张')
      : `${shantenText} · ${result.bestDiscard.ukeireTiles} kinds / ${result.bestDiscard.ukeire} tiles`;
    const live = result.waitingTiles.filter(w => w.remaining > 0);
    if (after === 0 && live.length) summary = waitSummary(live, lang);
    detailLines.push((zh ? '原因：' : 'Why: ') + result.bestDiscard.reason);
    const alt = result.alternativeDiscard;
    const plan = result.bestDiscard.improvement;
    if (plan) {
      // The example is scored for a specific next draw. Other routes are only potential.
      patternLine = '';
      const action = alt?.shantenAfter === 0
        ? (zh ? '原听口8番待核，先改良' : 'Reshape for 8 fan')
        : (zh ? '差1步听牌' : '1-shanten');
      const goal = plan.pattern ? (zh ? ` · ${plan.pattern}方向` : ` · Aim for ${plan.pattern}`) : '';
      summary = action + goal + (zh ? `\n够番进张${plan.kinds}种，未见${plan.copies}张`
        : `\n${plan.kinds} kinds / ${plan.copies} unseen can set up 8 fan`);
      detailLines.push(improvementExample(plan, lang));
    }
    if (alt) detailLines.push(zh
      ? `备选打${overlayTileText(alt.tile)} · ${alt.ukeireTiles}种${alt.ukeire}张 · ${alt.reason}`
      : `Alternative ${overlayTileText(alt.tile)} · ${alt.ukeireTiles} kinds / ${alt.ukeire} tiles · ${alt.reason}`);
    route = routeLabel(result, mode, lang);
  } else {
    // 13 tiles (or a draw turn without a legal discard set): show draws, never a discard.
    const improving = [...(result.improvingDraws ?? [])]
      .sort((a, b) => Number(Boolean(b.completesHand)) - Number(Boolean(a.completesHand)));
    const waitTiles = improving.filter(item => item.completesHand).map(item => item.tile);
    const improvingTiles = improving.filter(item => !item.completesHand).map(item => item.tile);
    headline = result.shanten === null
      ? (zh ? '13张：牌型待补' : '13 tiles: shape incomplete')
      : (zh ? `还差 ${result.shanten} 步听牌` : `${result.shanten}-shanten`);
    if (waitTiles.length) {
      summary = (zh ? '待牌：' : 'Waits: ') + tileList(waitTiles, 5);
    } else if (improvingTiles.length) {
      summary = (zh ? '留意 ' : 'Draws: ') + tileList(improvingTiles, 4);
    } else if (result.status === 'notReady') {
      summary = zh ? '暂无可改善进张' : 'No improving draw found';
    }
    if (improvingTiles.length && waitTiles.length) {
      detailLines.push((zh ? '有效进张：' : 'Improving: ') + tileList(improvingTiles, 6));
    }
    if (result.improvingDrawsNote) detailLines.push(result.improvingDrawsNote);
    route = routeLabel(result, mode, lang);
  }

  if (mode === GameMode.MCR && result.waitingTiles.length && !result.isWinning) {
    const directions = [...new Set(result.waitingTiles.map(w => w.mcr?.pattern).filter(Boolean))];
    if (directions.length) patternLine = (zh ? '番型方向：' : 'Potential: ') + directions.slice(0, 2).join(' / ');
    const format = (f: { confirmedFan: number; eligibility: string }) =>
      `${f.confirmedFan}${zh ? '番' : ' fan'}${f.eligibility === 'met' ? '✓'
        : f.eligibility === 'unverified' ? (zh ? '待核' : '?') : (zh ? '不足' : ' <8')}`;
    for (const { tile, mcr, remaining } of result.waitingTiles) {
      const name = overlayTileText(tile);
      if (!remaining) detailLines.push(name + (zh ? ' 已见完' : ' exhausted'));
      else if (mcr) detailLines.push(zh
        ? `${name} · 未见${remaining}张 · 自摸${format(mcr.selfDraw)} / 点和${format(mcr.claim)}`
        : `${name} · ${remaining} unseen · draw ${format(mcr.selfDraw)} / claim ${format(mcr.claim)}`);
    }
  }
  if (mode === GameMode.MCR && !result.isWinning && result.status !== 'deadWait') {
    const special = result.suggestions.filter(s => s.missingCount != null);
    if (special.length && !result.waitingTiles.length) {
      const first = special[0];
      patternLine = special.map(s => zh ? `${s.name}方向 · ${s.fan}番潜力` : `${s.name} · ${s.fan} fan potential`).join(' / ');
      if (!result.bestDiscard?.improvement && !summary.includes(first.name)) {
        summary += zh ? `\n${first.name}方向 · 还需${first.missingCount}张成牌`
          : `\n${first.name} · ${first.missingCount} more to complete`;
      }
      const missing = first.missingTiles.map(t => zh ? overlayTileText(t) : `${t.value}${t.suit}`);
      if (missing.length) detailLines.push((zh ? '必需牌 ' : 'Required tiles ') + missing.join(' / '));
      detailLines.push(...first.patternDetails.filter(s => !/向听|shanten/.test(s)));
    }
  }
  if (mode === GameMode.Sichuan && result.improvingDrawsNote) {
    headline = zh ? '先打完定缺花色' : 'Clear your void suit first';
    if (route === headline) route = '';
  }
  if (warning) detailLines.push((zh ? '警告：' : 'Warning: ') + warning);

  return { headline, summary, patternLine, route, detailLines, warning };
};

/** Native panel text: collapsed stays short, expanded carries the explanation. */
export const renderOverlayPanel = (view: OverlayView): OverlayPanelText => {
  const collapsed = [view.headline, view.summary].filter(Boolean).join('\n');
  const expanded = [view.headline, view.summary, view.patternLine, view.route, ...view.detailLines]
    .filter(Boolean)
    .join('\n');
  return { collapsed, expanded, warning: view.warning };
};

/** A photo only accounts for confirmed visible tiles. The 13-tile draw list may be truncated. */
export const formatPhotoPanel = (
  result: AnalysisResult, mode: GameMode, lang: Language, riverCount: number,
) => {
  const zh = lang === 'zh';
  const view = formatOverlayAnalysis(result, mode, lang);
  if (result.isWinning) {
    view.headline = zh ? '结构成牌' : 'Winning shape';
    view.route = zh ? '和牌张与来源待核对' : 'Check winning tile and source';
  }
  view.headline = (zh ? '实拍 · ' : 'Photo · ') + view.headline;
  const observation = zh ? `已核对牌河 ${riverCount} 张，牌墙和摸打历史未知。`
    : `${riverCount} discards checked. Wall count and play history unknown.`;
  view.detailLines.unshift(observation);
  if (result.status === 'ready' || result.status === 'deadWait' || result.status === 'notReady') {
    const limit = zh ? '张数为可见牌以外的未见上限' : 'Counts are unseen upper bounds';
    if (result.bestDiscard && !result.improvingDraws) {
      view.headline = (zh ? '实拍 · 若轮到你，打 ' : 'Photo · If your turn, discard ') +
        overlayTileText(result.bestDiscard.tile);
    }
    view.detailLines.push(limit);
  }
  return { ...renderOverlayPanel(view), observation };
};
