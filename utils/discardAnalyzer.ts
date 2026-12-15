/**
 * 弃牌分析模块
 * - 计算最优弃牌
 * - 进张计算
 */

import { Tile, Meld, Language, GameMode, Suit, type AnalysisResult } from '../types';
import { getUniqueTiles, tileToIndex, indexToTile } from './tileHelpers';
import { calculateShanten, calculateWaitingTiles } from './shantenCalculator';
import { nearbySequencePattern } from './mcrAnalyzer';

type WaitScore = NonNullable<AnalysisResult['waitingTiles'][number]['mcr']>;
type Improvement = NonNullable<AnalysisResult['bestDiscard']>['improvement'];

interface WaitValue {
  eligibleCopies: number;
  claimCopies: number;
  drawFan: number;
  claimFan: number;
}

interface DiscardOption extends WaitValue {
  tile: Tile;
  shanten: number;
  ukeire: number; // 进张总数 (所有有效牌的剩余张数之和)
  ukeireTiles: number; // 进张种类数
  waitingTiles: Tile[]; // 打出后的听牌列表
  improving: Tile[];
}

const emptyValue = (): WaitValue => ({ eligibleCopies: 0, claimCopies: 0, drawFan: 0, claimFan: 0 });

// Actual confirmed fan by source, accumulated over unseen copies. No assumed draw/claim odds.
const countWait = (value: WaitValue, score: WaitScore | boolean, copies: number) => {
  if (typeof score === 'boolean') {
    if (score) value.eligibleCopies += copies;
    return;
  }
  const claim = score.claim.eligibility === 'met', draw = score.selfDraw.eligibility === 'met';
  if (claim || draw) value.eligibleCopies += copies;
  if (claim) {
    value.claimCopies += copies;
    value.claimFan += copies * score.claim.confirmedFan;
  }
  if (draw) value.drawFan += copies * score.selfDraw.confirmedFan;
};

const compareWaits = (a: WaitValue, b: WaitValue) =>
  b.eligibleCopies - a.eligibleCopies || b.claimCopies - a.claimCopies ||
  b.drawFan - a.drawFan || b.claimFan - a.claimFan;

const without = (hand: Tile[], tile: Tile) => {
  const rest = hand.slice();
  rest.splice(hand.indexOf(tile), 1);
  return rest;
};

type ScoreWait = (before: Tile[], wait: Tile, discarded: Tile, firstDiscard?: Tile) => WaitScore | boolean;

// Compare one-shanten discards one draw ahead. For a given draw
// only the best subsequent discard counts, even when several ways to reach tenpai exist.
const followUp = (option: DiscardOption, hand: Tile[], melds: Meld[], used: number[], score: ScoreWait) => {
  const kept = without(hand, option.tile);
  const nextDiscards = getUniqueTiles(kept);
  const total = emptyValue();
  let copies = 0, kinds = 0;
  let example: Improvement;
  let exampleValue = emptyValue();
  for (const draw of option.improving) {
    const drawIndex = tileToIndex(draw);
    const drawCopies = 4 - used[drawIndex];
    let best = emptyValue();
    for (const discard of nextDiscards) {
      const before = without(kept, discard).concat(draw);
      const value = emptyValue();
      let finish: Improvement;
      for (const wait of calculateWaitingTiles(before, melds, GameMode.MCR)) {
        const index = tileToIndex(wait);
        const remaining = 4 - used[index] - Number(index === drawIndex);
        if (remaining <= 0) continue;
        const result = score(before, wait, discard, option.tile);
        if (typeof result === 'boolean') continue;
        countWait(value, result, remaining);
        const source = result.claim.eligibility === 'met' ? 'claim' : 'selfDraw';
        const { eligibility, confirmedFan } = result[source];
        if (eligibility === 'met' && (!finish || confirmedFan > finish.confirmedFan)) {
          finish = { draw, discard, wait, source, confirmedFan, pattern: result.pattern, copies: 0, kinds: 0 };
        }
      }
      if (!finish || compareWaits(value, best) >= 0) continue;
      best = value;
      if (compareWaits(value, exampleValue) < 0) {
        exampleValue = value;
        example = finish;
      }
    }
    if (!best.eligibleCopies) continue;
    kinds++;
    copies += drawCopies;
    // Count distinct live draw/wait pairs. The first drawn copy is already excluded above.
    total.eligibleCopies += drawCopies * best.eligibleCopies;
    total.claimCopies += drawCopies * best.claimCopies;
    total.drawFan += drawCopies * best.drawFan;
    total.claimFan += drawCopies * best.claimFan;
  }
  return { option, total, improvement: example && { ...example, copies, kinds } };
};

// 计算最优弃牌
export const calculateBestDiscard = (
  hand: Tile[], 
  melds: Meld[], 
  discards: Tile[], 
  lang: Language,
  mode: GameMode = GameMode.MCR,
  voidSuit: Suit | null = null,
  scoreWait?: ScoreWait,
  wallCount: number | null = null,
) => {
  if (hand.length === 0) return undefined;
  
  const zh = lang === 'zh';
  
  // 只有14张牌时才需要计算弃牌
  if (hand.length + melds.length * 3 !== 14) return undefined;
  
  const uniqueTiles = getUniqueTiles(hand);
  const mustDiscardVoid = mode === GameMode.Sichuan && hand.some(t => t.suit === voidSuit);
  
  // 统计所有已知牌（手牌+副露+牌河）中每种牌的数量
  const usedCounts: number[] = new Array(34).fill(0);
  for (const h of hand) {
    const idx = tileToIndex(h);
    if (idx >= 0 && idx < 34) usedCounts[idx]++;
  }
  for (const m of melds) {
    for (const tile of m.tiles) {
      const idx = tileToIndex(tile);
      if (idx >= 0 && idx < 34) usedCounts[idx]++;
    }
  }
  // 牌河中的牌也要计入已用
  for (const d of discards) {
    const idx = tileToIndex(d);
    if (idx >= 0 && idx < 34) usedCounts[idx]++;
  }
  
  const options: DiscardOption[] = [];
  // All choices here have the same locked melds. Reuse their common subhands for this turn only.
  const standardMemo = new Map<string, number>();
  
  for (const tile of uniqueTiles) {
    if (mustDiscardVoid && tile.suit !== voidSuit) continue;
    const newHand = without(hand, tile);
    
    // 计算打出后的向听数
    const playable = mode === GameMode.Sichuan ? newHand.filter(t => t.suit !== voidSuit) : newHand;
    const newShanten = calculateShanten(playable, melds, mode, standardMemo);
    if (newShanten === 0 && playable.length === newHand.length) {
      const waitingTiles = calculateWaitingTiles(newHand, melds, mode, voidSuit)
        .filter(t => usedCounts[tileToIndex(t)] < 4);
      const value = emptyValue();
      if (scoreWait) for (const wait of waitingTiles) {
        countWait(value, scoreWait(newHand, wait, tile), 4 - usedCounts[tileToIndex(wait)]);
      }
      options.push({
        tile, shanten: 0, waitingTiles, ...value, improving: [],
        ukeire: waitingTiles.reduce((sum, wait) => sum + 4 - usedCounts[tileToIndex(wait)], 0),
        ukeireTiles: waitingTiles.length,
      });
      continue;
    }
    
    // 计算进张 (有效牌)
    // 进张是指摸到后能减少向听数的牌
    let ukeire = 0;
    const improving: Tile[] = [];
    
    // 遍历所有34种牌，看哪些能让向听数减少
    for (let i = 0; i < (mode === GameMode.Sichuan ? 27 : 34); i++) {
      // 这张牌已被使用的数量（弃牌仍是已知牌）
      const used = usedCounts[i]; // A discarded tile remains known in the river.
      // 剩余数量 (每种牌最多4张)
      const remaining = 4 - used;
      if (remaining <= 0) continue;
      
      // 模拟摸到这张牌
      const incoming = indexToTile(i);
      if (mode === GameMode.Sichuan && incoming.suit === voidSuit) continue;
      const testHand = [...playable, incoming];
      const shantenAfter = calculateShanten(testHand, melds, mode, standardMemo);
      
      // 如果向听数减少了，这是有效牌
      if (shantenAfter < newShanten) {
        improving.push(incoming);
        ukeire += remaining;
      }
    }
    
    options.push({
      tile,
      shanten: newShanten,
      ...emptyValue(),
      ukeire,
      improving,
      ukeireTiles: improving.length,
      waitingTiles: [],
    });
  }
  
  // 每张够番待牌只计一次。可和张数相同，再看其中多少也支持点和。
  options.sort((a, b) => {
    if (a.shanten !== b.shanten) return a.shanten - b.shanten;
    return compareWaits(a, b) || b.ukeire - a.ukeire || b.ukeireTiles - a.ukeireTiles;
  });
  
  if (options.length === 0) return undefined;
  
  // Keep a legal fallback when even the mandatory void discard leaves a dead wait.
  const live = options.filter(option => option.ukeire > 0);
  let [best, second] = live;
  if (!best) {
    const fallback = options[0];
    const reason = mustDiscardVoid
      ? (zh ? '优先打定缺花色，打后无未见进张' : 'Discard void suit first. No unseen improving draws remain.')
      : (zh ? '所有合法弃牌后均无未见进张' : 'No legal discard leaves unseen improving draws.');
    return { ...fallback, reason, alternative: undefined, improvement: undefined };
  }
  let improvement: Improvement;
  let alternativeCopies: number | undefined;
  let direction = '';
  const mcr = mode === GameMode.MCR;
  if (mcr && best.eligibleCopies >= 3 && (wallCount == null || wallCount > 10)) {
    // 在最宽听口基础上，最多让一张。自摸和点和的逐张累计番都不能减少，
    // 且至少一项确有提升。末段和只剩一两张的窄听不再让张。
    const richer = live.filter(o => o.eligibleCopies === best.eligibleCopies - 1 &&
      o.claimCopies >= best.claimCopies - 1 && o.drawFan >= best.drawFan && o.claimFan >= best.claimFan &&
      (o.drawFan > best.drawFan || o.claimFan > best.claimFan));
    if (richer.length) {
      second = best;
      best = richer[0];
    }
  } else if (mcr && scoreWait && !best.eligibleCopies && best.shanten <= 1 && (wallCount == null || wallCount > 4)) {
    const oneAway = live.filter(o => o.shanten === 1);
    const routes = oneAway.slice(0, 2).map(o => followUp(o, hand, melds, usedCounts, scoreWait));
    // If the widest shapes lead nowhere, consider the remaining one-shanten choices
    // in order of improving draws. Stop at the first viable fallback.
    if (!routes.some(r => r.improvement)) {
      for (const option of oneAway.slice(2)) {
        const fallback = followUp(option, hand, melds, usedCounts, scoreWait);
        if (fallback.improvement) { routes.push(fallback); break; }
      }
    }
    const next = routes.sort((a, b) => compareWaits(a.total, b.total))[0];
    // A solitary lucky draw isn't sufficient reason to dismantle the current hand.
    if (next?.improvement && (best.shanten === 1 || next.improvement.kinds > 1)) {
      improvement = next.improvement;
      if (next.option !== best) second = best;
      best = next.option;
      const other = routes.find(r => r.option === second);
      if (other) alternativeCopies = other.improvement?.copies ?? 0;
    } else if (best.shanten === 1) {
      direction = zh ? '这些进张能改善牌形，下一摸后仍需做番'
        : 'These draws improve shape. Further changes may be needed for 8 fan.';
    }
  } else if (mcr && best.shanten >= 2 && second?.shanten === best.shanten &&
      second.ukeire === best.ukeire && second.ukeireTiles === best.ukeireTiles) {
    const tied = live.filter(o => o.shanten === best.shanten && o.ukeire === best.ukeire && o.ukeireTiles === best.ukeireTiles);
    const routes = tied.map(o => ({ option: o, pattern: nearbySequencePattern(without(hand, o.tile), melds, o.improving, lang) }))
      .sort((a, b) => (a.pattern?.missing ?? 2) - (b.pattern?.missing ?? 2) || (b.pattern?.fan ?? 0) - (a.pattern?.fan ?? 0));
    const first = routes[0];
    if (first.pattern) {
      direction = zh ? `进张相同，保留${first.pattern.name}方向` : `Equal draws. Keep the ${first.pattern.name} route.`;
      best = first.option;
      second = routes[1].option;
    } else {
      // A newly drawn tile appears last. Do not let that order decide which
      // connected tile to break when a lone honor has exactly the same draws.
      const sameDraws = tied.filter(o => o.improving.every((t, i) =>
        tileToIndex(t) === tileToIndex(best.improving[i])));
      const loneHonor = sameDraws.filter(o => o.tile.suit === Suit.Zihai &&
        !hand.some(t => t !== o.tile && t.suit === Suit.Zihai && t.value === o.tile.value))
        .sort((a, b) => a.tile.value - b.tile.value)[0];
      const connected = sameDraws.some(o => o.tile.suit !== Suit.Zihai &&
        hand.some(t => t !== o.tile && t.suit === o.tile.suit && Math.abs(t.value - o.tile.value) <= 2));
      if (loneHonor && connected) {
        if (loneHonor !== best) second = best;
        best = loneHonor;
        direction = zh ? '进张完全相同，先打孤张字牌，保留搭子'
          : 'Identical draws. Drop the lone honor and keep connected tiles.';
      }
    }
  }
  const waitReason = (option: DiscardOption) => {
    if (!scoreWait || !option.waitingTiles.length) return '';
    if (option.eligibleCopies && !option.claimCopies) return zh
      ? `未见${option.eligibleCopies}张自摸可达8番，点和待核`
      : `${option.eligibleCopies} unseen copies meet 8 fan by draw. Check claims separately.`;
    return option.eligibleCopies
      ? (zh ? `未见${option.eligibleCopies}张可达8番，其中${option.claimCopies}张点和也够番`
        : `${option.eligibleCopies} unseen copies meet 8 fan, ${option.claimCopies} also by claim`)
      : (zh ? '结构听牌，8番待核' : 'Shape tenpai, 8 fan unverified');
  };
  const readyReason = () => {
    if (!best.eligibleCopies || !second?.eligibleCopies) return waitReason(best);
    if (best.eligibleCopies < second.eligibleCopies) return zh
      ? `少等1张，换取更高番值，仍有${best.eligibleCopies}张未见可和`
      : `One fewer out for more fan, with ${best.eligibleCopies} unseen winning copies`;
    if (best.eligibleCopies === second.eligibleCopies && best.claimCopies === second.claimCopies &&
        (best.drawFan > second.drawFan || best.claimFan > second.claimFan)) {
      return zh ? `同样有${best.eligibleCopies}张未见可和，优先留高番`
        : `Keep higher fan with the same ${best.eligibleCopies} unseen winning copies`;
    }
    return waitReason(best);
  };
  const comparison = (option: DiscardOption) => {
    const distance = option.shanten - best.shanten;
    if (distance < 0) return zh ? '保留听牌，8番待核' : 'Stay ready, 8 fan unverified';
    if (distance > 0) return zh ? `向听多${distance}` : `+${distance} shanten`;
    if (alternativeCopies !== undefined) {
      if (!alternativeCopies) return zh ? '能改善牌形，下一摸还未找到够番听口' : 'Improves shape but no 8-fan wait found after one draw';
      return zh ? `同向听，未见${alternativeCopies}张能转入够番听口` : `Same shanten, ${alternativeCopies} unseen draws can set up 8 fan`;
    }
    const copies = option.ukeire - best.ukeire;
    const shape = zh ? '同向听' : 'Same shanten';
    const draws = copies === 0 ? (zh ? '进张总数相同' : 'same unseen count')
      : (zh ? `进张${copies > 0 ? '多' : '少'}${Math.abs(copies)}张` : `${copies > 0 ? '+' : ''}${copies} unseen`);
    return [shape, draws, waitReason(option)].filter(Boolean).join(zh ? '，' : ', ');
  };
  return {
    tile: best.tile, shanten: best.shanten,
    improvement,
    reason: improvement ? (zh
      ? `${second?.shanten === 0 ? '原听口8番待核，' : ''}${improvement.kinds}种未见${improvement.copies}张能转入够番听口`
      : `${improvement.copies} unseen copies of ${improvement.kinds} draws can set up 8-fan waits`)
      : direction || readyReason() || (zh ? '优先降低向听，同向听比较进张' : 'Minimize shanten, then maximize improving draws'),
    ukeire: best.ukeire, ukeireTiles: best.ukeireTiles, waitingTiles: best.waitingTiles,
    alternative: second && {
      tile: second.tile, shantenAfter: second.shanten, ukeire: second.ukeire,
      ukeireTiles: second.ukeireTiles, reason: comparison(second),
    },
  };
};
