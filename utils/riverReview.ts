import type { AnalysisResult, Language } from '../types';
import type { RiverSlot } from './gameRiver';
import { TILE_OPTIONS } from './mcrScreenshot';

/** Suggest which unconfirmed discards to inspect. Only a confirmed review changes the score. */
export function suggestRiverCheck(
  result: AnalysisResult, river: RiverSlot[], lang: Language,
): { slots: RiverSlot[]; headline: string; summary: string } | undefined {
  if (result.isWinning || !river.length) return;
  const zh = lang === 'zh';
  const waits = result.waitingTiles
    .filter(w => w.remaining > 0 &&
      (w.mcr?.claim.eligibility === 'met' || w.mcr?.selfDraw.eligibility === 'met'))
    .map(({ tile, remaining, mcr }) => {
      const key = `${tile.suit}${tile.value}`;
      const name = zh ? TILE_OPTIONS.find(t => t.key === key)?.name ?? key : key;
      return { name, remaining, mcr, slots: river.filter(s => s.key === key) };
    });
  if (!waits.length) return;

  const summary = (n: number) => zh ? `点此核对牌河里的${n}张` : `Tap to check ${n} discard${n === 1 ? '' : 's'}`;
  if (waits.every(w => w.slots.length === w.remaining)) {
    const slots = waits.flatMap(w => w.slots);
    const names = waits.map(w => w.name).join(' / ');
    return {
      slots,
      headline: zh ? `${names}可能已出完` : `${names} may be exhausted`,
      summary: summary(slots.length),
    };
  }

  // Four unseen copies exclude any copy in the hand or recorded melds.
  const last = waits.find(w => w.remaining === 4 && w.slots.length === 3 &&
    w.mcr?.selfDraw.eligibility === 'met' && w.mcr.claim.eligibility !== 'met' && w.mcr.claim.confirmedFan < 8);
  if (last) {
    return {
      slots: last.slots,
      headline: zh ? `${last.name}可能和绝张` : `${last.name} may qualify for Last Tile`,
      summary: summary(last.slots.length),
    };
  }
}
