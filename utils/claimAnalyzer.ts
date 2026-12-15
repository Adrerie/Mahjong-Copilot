import { GameMode, Suit, type AnalysisResult, type GameState, type Language, type Meld, type Tile } from '../types';
import { analyzeGame } from './mahjongLogic';
import { overlayTileText } from './overlayFormatter';
import type { readGameClaim } from './gameClaim';

export type GameClaim = NonNullable<ReturnType<typeof readGameClaim>>;

/** Only actions offered by the current table are candidates. The offered tile is not a draw. */
export function analyzeClaim(state: GameState, current: AnalysisResult, offered: Tile, actions: GameClaim['actions'], lang: Language) {
  if (state.mode !== GameMode.MCR || state.hand.length + state.melds.length * 3 !== 13) return;
  const zh = lang === 'zh';
  const name = (tile: Tile) => zh ? overlayTileText(tile) : `${tile.value}${tile.suit}`;
  const face = name(offered);
  if (actions.includes('win')) {
    const wait = current.waitingTiles.find(w => w.tile.suit === offered.suit && w.tile.value === offered.value);
    if (!wait?.remaining) return;
    const claim = wait.mcr?.claim;
    const meets = claim?.eligibility === 'met';
    return {
      headline: meets ? (zh ? `游戏可和 ${face}` : `Game offers a win on ${face}`)
        : (zh ? `${face}有和牌按钮，先核对番数` : `Win button on ${face}. Check fan first`),
      summary: meets
        ? (zh ? `点和已确认${claim.confirmedFan}番` : `${claim.confirmedFan} fan confirmed on claim`)
        : (zh ? `点和已确认${claim?.confirmedFan ?? 0}番，核对和绝张等额外番` : 'Check last copy and other situational fan'),
      options: [] as Meld[],
    };
  }
  const eligible = (r: AnalysisResult) => r.waitingTiles.reduce((total, w) => total +
    (w.mcr?.claim.eligibility === 'met' || w.mcr?.selfDraw.eligibility === 'met' ? w.remaining : 0), 0);
  const choices: { meld: Meld; discard?: Tile; distance: number; wins: number; improve: number; copies: number }[] = [];
  const consider = (type: Meld['type'], values: number[]) => {
    const hand = state.hand.slice();
    const group = [offered];
    for (const value of values) {
      const i = hand.findIndex(t => t.suit === offered.suit && t.value === value);
      if (i < 0) return;
      group.push(...hand.splice(i, 1));
    }
    const meld: Meld = { type, id: `claim-${offered.id}-${type}-${values.join('')}`,
      tiles: group.sort((a, b) => a.value - b.value), ...(type === 'gang' && { kongKind: 'exposed' as const }) };
    const next = analyzeGame({ ...state, hand, melds: [...state.melds, meld], winSource: 'unknown',
      winningTile: null, lastTile: null, afterKong: null }, lang);
    if (type === 'gang') {
      // No replacement tile has been seen yet. Evaluate the wait before the replacement draw.
      if (next.shanten !== null) choices.push({ meld, distance: next.shanten, wins: eligible(next), improve: 0,
        copies: next.improvingDraws?.reduce((n, draw) => n + draw.remaining, 0) ?? 0 });
      return;
    }
    const best = next.bestDiscard;
    if (!best || best.shantenAfter == null) return;
    choices.push({ meld, discard: best.tile, distance: best.shantenAfter, wins: eligible(next),
      improve: best.improvement?.copies ?? 0, copies: best.ukeire });
  };
  if (actions.includes('pong')) consider('pong', [offered.value, offered.value]);
  if (actions.includes('kong')) consider('gang', [offered.value, offered.value, offered.value]);
  if (actions.includes('chi') && offered.suit !== Suit.Zihai) {
    for (let start = Math.max(1, offered.value - 2); start <= Math.min(7, offered.value); start++) {
      consider('chi', [start, start + 1, start + 2].filter(v => v !== offered.value));
    }
  }
  // An open wait below the minimum is not a shortcut. Prefer a live one-away route to it.
  const viable = choices.filter(c => c.distance === 0 ? c.wins
    : c.distance === 1 && c.meld.type !== 'gang' ? c.improve : c.copies);
  const [pick] = (viable.length ? viable : choices).sort((a, b) =>
    a.distance - b.distance || b.wins - a.wins || b.improve - a.improve || b.copies - a.copies);
  if (!pick || current.shanten === null) return;
  const options = choices.map(c => c.meld);
  const previousWins = eligible(current);
  const take = !!viable.length && (pick.distance < current.shanten || (pick.wins > 0 && !previousWins));
  const label = pick.meld.type === 'chi' ? (zh ? '吃' : 'Chow ') : pick.meld.type === 'gang'
    ? (zh ? '明杠' : 'Kong ') : (zh ? '碰' : 'Pung ');
  const group = pick.meld.type === 'chi' ? pick.meld.tiles.map(name).join(' ') : face;
  const progress = pick.wins
    ? (zh ? `听牌，未见${pick.wins}张够番` : `Ready, ${pick.wins} unseen qualify`)
    : pick.improve ? (zh ? `差1步听牌，${pick.improve}张可转入够番听口` : `1-shanten, ${pick.improve} draws set up 8 fan`)
    : (zh ? `差${pick.distance}步听牌，仍需做番` : `${pick.distance}-shanten, still need fan`);
  const whyPass = previousWins ? (zh ? '保留现有够番听口' : 'Keep your qualifying waits')
    : pick.distance > current.shanten ? (zh ? '副露后离听牌更远' : 'Calling increases shanten')
    : !viable.length ? (zh ? '副露后未找到够番听口' : 'No qualifying wait found after calling')
    : (zh ? '副露后没有更快听牌' : 'Calling does not improve shanten');
  return {
    headline: take ? (zh ? `建议${label}${group}` : `${label}${group}`) : (zh ? '建议过' : 'Pass'),
    summary: take ? (pick.discard
      ? (zh ? `然后打${name(pick.discard)}\n${progress}` : `Discard ${name(pick.discard)}\n${progress}`)
      : (zh ? `补牌后再选弃牌\n${progress}` : `Wait for the replacement draw\n${progress}`))
      : (zh ? `${label}${face} · ${whyPass}` : `${label}${face}: ${whyPass}`),
    options,
  };
}
