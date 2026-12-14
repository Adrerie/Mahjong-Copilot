/**
 * 弃牌分析模块
 * - 计算最优弃牌
 * - 进张计算
 */

import { Tile, Meld, Language, GameMode, Suit } from '../types';
import { getUniqueTiles, tileToIndex, indexToTile } from './tileHelpers';
import { calculateShanten, calculateWaitingTiles } from './shantenCalculator';

interface DiscardOption {
  tile: Tile;
  shanten: number;
  meetsMinimum: boolean;
  ukeire: number; // 进张总数 (所有有效牌的剩余张数之和)
  ukeireTiles: number; // 进张种类数
  waitingTiles: Tile[]; // 打出后的听牌列表
}

// 计算最优弃牌
export const calculateBestDiscard = (
  hand: Tile[], 
  melds: Meld[], 
  discards: Tile[], 
  lang: Language,
  mode: GameMode = GameMode.MCR,
  voidSuit: Suit | null = null,
  meetsMinimum?: (before: Tile[], wait: Tile, discarded: Tile) => boolean,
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
  
  for (const tile of uniqueTiles) {
    if (mustDiscardVoid && tile.suit !== voidSuit) continue;
    // 构建打出这张牌后的手牌
    const newHand: Tile[] = [];
    let removed = false;
    for (const h of hand) {
      if (!removed && h.suit === tile.suit && h.value === tile.value) {
        removed = true;
        continue;
      }
      newHand.push(h);
    }
    
    // 计算打出后的向听数
    const playable = mode === GameMode.Sichuan ? newHand.filter(t => t.suit !== voidSuit) : newHand;
    const newShanten = calculateShanten(playable, melds, mode);
    if (newShanten === 0 && playable.length === newHand.length) {
      const waitingTiles = calculateWaitingTiles(newHand, melds, mode, voidSuit)
        .filter(t => usedCounts[tileToIndex(t)] < 4);
      options.push({
        tile, shanten: 0, waitingTiles,
        meetsMinimum: !!meetsMinimum && waitingTiles.some(wait => meetsMinimum(newHand, wait, tile)),
        ukeire: waitingTiles.reduce((sum, wait) => sum + 4 - usedCounts[tileToIndex(wait)], 0),
        ukeireTiles: waitingTiles.length,
      });
      continue;
    }
    
    // 计算进张 (有效牌)
    // 进张是指摸到后能减少向听数的牌
    let ukeire = 0;
    let ukeireTiles = 0;
    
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
      const shantenAfter = calculateShanten(testHand, melds, mode);
      
      // 如果向听数减少了，这是有效牌
      if (shantenAfter < newShanten) {
        ukeireTiles++;
        ukeire += remaining;
      }
    }
    
    options.push({
      tile,
      shanten: newShanten,
      meetsMinimum: false,
      ukeire,
      ukeireTiles,
      waitingTiles: [],
    });
  }
  
  // 同向听优先保留可确认起和的待牌，再比较结构进张。
  options.sort((a, b) => {
    if (a.shanten !== b.shanten) return a.shanten - b.shanten;
    if (a.meetsMinimum !== b.meetsMinimum) return a.meetsMinimum ? -1 : 1;
    if (a.ukeire !== b.ukeire) return b.ukeire - a.ukeire;
    return b.waitingTiles.length - a.waitingTiles.length;
  });
  
  if (options.length === 0) return undefined;
  
  // Keep a legal fallback when even the mandatory void discard leaves a dead wait.
  const [best, second] = options.filter(option => option.ukeire > 0);
  if (!best) {
    const fallback = options[0];
    const reason = mustDiscardVoid
      ? (zh ? '优先打定缺花色，打后无未见进张' : 'Discard void suit first. No unseen improving draws remain.')
      : (zh ? '所有合法弃牌后均无未见进张' : 'No legal discard leaves unseen improving draws.');
    return { ...fallback, reason, alternative: undefined };
  }
  const waitReason = (option: DiscardOption) => {
    if (!meetsMinimum || !option.waitingTiles.length) return '';
    return option.meetsMinimum
      ? (zh ? '有待牌自摸或点和可达8番' : 'At least one draw or claim meets 8 fan')
      : (zh ? '结构听牌，8番待核' : 'Shape tenpai, 8 fan unverified');
  };
  const comparison = (option: DiscardOption) => {
    const distance = option.shanten - best.shanten;
    const copies = option.ukeire - best.ukeire;
    const shape = distance === 0 ? (zh ? '同向听' : 'Same shanten')
      : (zh ? `向听多${distance}` : `+${distance} shanten`);
    const draws = copies === 0 ? (zh ? '进张总数相同' : 'same unseen count')
      : (zh ? `进张${copies > 0 ? '多' : '少'}${Math.abs(copies)}张` : `${copies > 0 ? '+' : ''}${copies} unseen`);
    return [shape, draws, waitReason(option)].filter(Boolean).join(zh ? '，' : ', ');
  };
  return {
    tile: best.tile, shanten: best.shanten,
    reason: waitReason(best) || (zh ? '优先降低向听，同向听比较进张' : 'Minimize shanten, then maximize improving draws'),
    ukeire: best.ukeire, ukeireTiles: best.ukeireTiles, waitingTiles: best.waitingTiles,
    alternative: second && {
      tile: second.tile, shantenAfter: second.shanten, ukeire: second.ukeire,
      ukeireTiles: second.ukeireTiles, reason: comparison(second),
    },
  };
};
