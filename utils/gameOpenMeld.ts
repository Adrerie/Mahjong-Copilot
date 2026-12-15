import { createTile } from '../constants';
import { Suit, type Meld } from '../types';
import type { PreparedGameFrame } from './gameHandScan';
import { readGameTileFace } from './gameTileFaces';

// Additional reviewed upright and rotated exposed faces, in the hand reader's ink format.
const exposed = {
  m1: [
    '0000000000000000000000000000000000000000000000000000000010000005aceff5000007a1121000000000000000000001100000000048a500000000279400000000777b2000000087ab1000000039c884000389b8972d400000c3658500',
    '0000000000000000000000000000000000000000000000000000000010000008ccbef6000002500100000000000000000000000000000000176600000000289600000000688a3000000078cb300000025ab789000276b5a83c50000081199200',
  ],
  m3: ['000000000000000000000000000000000000000000410000000009f7000000000530000000001ff400000000161120000005bcccf100000662100000000048a500000000379400000000778c2000000098ab1000000039c984000399b8972d40'],
  m4: ['00000000000000000000000000000000000000000000000000023bbbb3000002fc7da7000000ea88f00000004525600000000000000000000503000000000a6a100000001699200000005ab88000000017ca7600006796b73a90000056178900'],
  m5: ['00000000000000000000000000000000000000000170000000000cf40000000006f2000000004fef000000004fb700000002affff500000d83101100000039960000000026a500000000787a2000000087ab3000000048c973000289a7a81e40'],
  p3: [
    '00000000000000000000000000000000000000031000000004d9d50000000c787b0000000c767a00000008a899000000006a876100000000d87c10000005899860000005899860000000c99c10000000066898200000007876b0000000a75782',
    '000000000000000000000000000000000000005a9200000003b88c00000006968a10000003b87c100000005aa300000000005baa00000000c88860000000a87970000000999c20000000056576100000002b76900000006777800000004866a0',
  ],
  s9: [
    '000000000000000000000000000000000000040002200040244005700442153005600351162004500250234004600342070004500080254005700353163005600252153004500152144004600243061003500061164005700164163005600063',
    '000000000000000000000000000310200000003455640660002455530650002444430540003254340550000511610330002543640550002554540650002354340540002354350550001531620340000410510140003364460650002354450550',
  ],
  z6: [
    '0000000000000000000000000000000000000000000000000000000000000000007200000029e2d63000001bcd9bb000035d339c000000ab95bce60000c7bb7a5ee5097daa4a1010463b39bb0000009ad8b80000004571dc6000004d4921bc00',
    '0000000000000000000000000000000000000000000000000000011a00000004e98940000001bce9b0000035c18c2000000ba68dc400000da9aa6fb00069d97c546101b6a4bc00000017d87c10000005778e10000006c5b6d400000262203b00',
  ],
};

interface Face { center: number; sideways: boolean }

// Exposed tiles lie flat. Restore the blank margin above the ink and rotate the
// sideways tile before comparing each face independently with the hand glyphs.
function readFace(data: Uint8ClampedArray, { center, sideways }: Face, lift = 0) {
  const patch = new Uint8ClampedArray(160 * 160 * 4).fill(235);
  const half = sideways ? 26 : 42;
  for (let y = sideways ? 21 : 33; y < (sideways ? 111 : 124); y++) {
    for (let x = -half; x < half; x++) {
      const sx = sideways ? center - 73 + y : center + x;
      const sy = sideways ? 906 - x : 826 + y - lift;
      const p = 4 * (sy * 1600 + sx);
      patch.set(data.subarray(p, p + 4), 4 * (160 * y + 80 + x));
    }
  }
  const slot = { center: 80, top: 0, width: sideways ? 68 : 88, height: sideways ? 116 : 124 };
  return readGameTileFace(patch, 160, slot, exposed).key;
}

/** Read complete exposed groups from the left edge, never infer a missing face. */
export function readVisibleMelds({ pixels: { data, width, height } }: PreparedGameFrame): Meld[] {
  if (width !== 1600 || height !== 1000) return [];
  const faces: Face[] = [];
  // A sideways tile has a wider green base one level higher than the upright pair.
  for (const sideways of [false, true]) {
    const y = sideways ? 965 : 985;
    let start = -1;
    for (let x = 0; x < 1300; x++) {
      const i = 4 * (y * width + x);
      const green = data[i + 1] > 105 && data[i + 1] > data[i] + 30 && data[i + 2] < 50;
      if (green) {
        if (start < 0) start = x;
      } else if (start >= 0) {
        // Warm screen captures lose a few green pixels along both rounded edges.
        const span = x - start;
        if (sideways ? span >= 99 && span <= 111 : span >= 81 && span <= 92) {
          faces.push({ center: Math.round((start + x) / 2), sideways });
        }
        start = -1;
      }
    }
  }
  faces.sort((a, b) => a.center - b.center);
  const melds: Meld[] = [];
  for (let i = 0; i < faces.length && i < 12; i += 3) {
    const group = faces.slice(i, i + 3);
    if (group.length !== 3 || group.filter(f => f.sideways).length !== 1 ||
        (!i && group[0].center > 170) || (i > 0 && group[0].center - faces[i - 1].center > 135) ||
        group.some((f, j) => j && Math.abs(f.center - group[j - 1].center -
          (f.sideways || group[j - 1].sideways ? 101 : 91)) > 5)) return [];
    // The upper tile is upright and left-aligned, even over a wider sideways tile.
    // Require a separate green base with a pale strip between the two levels.
    const middle = group[1];
    const upper = { center: middle.center - (middle.sideways ? 10 : 0), sideways: false };
    const stacked = [-36, -18, 0, 18, 36].every(dx => {
      const i = 4 * (937 * width + upper.center + dx);
      const edge = i + (middle.sideways ? 16 : 24) * width * 4;
      return data[i + 1] > 105 && data[i + 1] > data[i] + 30 && data[i + 2] < 50 &&
        // Warm captures tint the shaded edge cream, especially under a sideways stack.
        data[edge] > 170 && data[edge + 1] > 160 && data[edge + 2] > 115;
    });
    const tiles = [];
    for (const face of group) {
      const key = stacked && face === middle ? readFace(data, upper, 48) : readFace(data, face);
      if (!key) return [];
      tiles.push(createTile(key[0] as Suit, Number(key[1])));
    }
    const [a, b, c] = tiles;
    if (a.suit !== b.suit || a.suit !== c.suit) return [];
    const pong = a.value === b.value && a.value === c.value;
    if (stacked) {
      if (!pong) return [];
      tiles.push(createTile(a.suit, a.value));
      melds.push({ id: 'visible-' + a.id, type: 'gang', kongKind: 'exposed', tiles });
      continue;
    }
    const values = tiles.map(t => t.value).sort((x, y) => x - y);
    if (!pong && (a.suit === Suit.Zihai || values[0] + 1 !== values[1] || values[1] + 1 !== values[2])) return [];
    // The claimed tile is sideways and can be in front of both neighbours.
    if (!pong) tiles.sort((left, right) => left.value - right.value);
    melds.push({ id: 'visible-' + a.id, type: pong ? 'pong' : 'chi', tiles });
  }
  return melds;
}
