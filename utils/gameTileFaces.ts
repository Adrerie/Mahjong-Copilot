import { classifyGlyph, loadVerifiedGlyphs, storeVerifiedGlyphs, type ScreenshotTile } from './mcrScreenshot';

// Contrast samples from reviewed 13 Tiles hands. The raised tile and a separate
// draw are measured the same way as the touching row.
const GAME_FACES: Record<string, string[]> = {
  m1: ['000000000000000000000000000000000000000000000000000000046000002addcff800000740100000000000000000000000000000000056830000000024830000000067570000000094792000000036a76200004485641a10000091237100'],
  m3: ['000000000000000000000000000004a40000000008e5000000000520000000004ff400000000160000000015bbbbf200000730000000000056830000000024730000000067570000000094792000000036a66200004475641910000091237100'],
  m5: ['000000000000000000000000000003b3000000000af40000000005f2000000005fdf000000005f9800000002bffee700000c62000100000026640000000025740000000037660000000085783000000035974100004463850a20000082235300'],
  m8: ['00000000000000000000000000000000000000004b700000000000b300000003f02e1000000e7009f300003700009c20000000000000000038750000000014830000000067681000000075892000000015a76300004494740a20000081147200'],
  m9: ['000000000000000000000000000004200000000004f7000000003dff60000007df5d000000005b8521000005e1c32e0000031029a600000018650000000015750000000047660000000065893000000025a75300004473850a30000073245400'],
  s2: ['000000000000000000000000000002300000000005610000000005500000000005500000000005400000000005500000000004500000000001100000000003500000000005410000000005500000000004400000000004400000000003300000'],
  s3: ['000000000000000000000000000000100000000006610000000005500000000005500000000005400000000004500000000004410000000001300000004400003420023500006130003500005220013400005130004400004310011400003030'],
  s5: ['000000000000000000000000002000000200033600004360032500004250032500004250022402403240023506513340030506604050004106510400014305502430031505604150022405613240031400004150013300002330030400003040'],
  s9: ['000000000000000000000000013002300220044005500440044005500440044004500440034004500340024003400330044005500440044004500340033004400330034004500340023002400230033004400330033004400330023003400230'],
  p1: ['00000000000000000000000000000000000000000000000000005776100000384333860001723023245006322554227006004634201303122311400508036b766036062053240131044313322270007330233710000556466100000001100000'],
  p2: ['00000000000000000000000000000000000000004ab600000004c3398000000a4865e000000b4646e00000069556a00000007cb900000000000000000000166200000002a428400000073643a00000083434a000000444438000000056670000'],
  p3: ['00000000000000000000000000142000000002b7a600000009777b0000000a767b00000004a6880000000037677100000000c66a1000000467665000000386683000000088890000000002277720000000555380000000652480000000353370'],
  p4: ['0000000000000000000000000000000000000288600299700955640a66840855650a75860665820976a2005720007830000000000000000000000000000000000000000000000000039880037660095665084454096665065464057790036560'],
  p5: ['00000000000000000000000000000000000006884004aa801764800a66831554700965740866800977b10044045156100000a76a00000002876730000001a569100000003aa500000599300277501955b0084453265480053252096790056571'],
  p7: ['0000000000000000000000000176000000000655612000000675a6560000037775674550000036596554000004536665000000004660000530015100006455174620007666473550006565075720000c9003d500007447174630006647373560'],
  p9: ['000000000000000000000000000000000000066306622660300360044003302260222202053405333440013001300220032203212220400270133103300450044004067206711770034104400440210440044004200240131003022302221221'],
  z1: ['00000000000000000000000000000000000000000200000000002f10000000000fb200000005ff51000000147f7a600000987f79b0000057be2e2000000bdf8600000005bd900000000b2c4c400000950c04ee4002106e000230000003000000'],
  z2: ['00000000000000000000000000000000000000000000000000005e10000000000f50000000000ffa0000001aff51000000038db300000000dee88d20007ad7f10c6000e0cfc10e2000d06ef40f0000d0bd604d0000200838e500000001003000'],
  z4: ['0000000000000000000000000000000000000000000000000000001000000000007e10000004003f2000000bf03f05000008f14fff4009fff1bd920003aae5790000014ab0990000036f705fffe00af520057760012000000000000000000000'],
};

const GAME_GLYPH_CACHE = 'mahjong-game-ink-v1';
export const loadVerifiedGameGlyphs = () => loadVerifiedGlyphs(GAME_GLYPH_CACHE);
export const storeVerifiedGameGlyphs = (slots: ScreenshotTile[]) => storeVerifiedGlyphs(slots, GAME_GLYPH_CACHE);

interface FaceBounds {
  center: number;
  top: number;
  width: number;
  height: number;
}

/** Measure ink on the face using area averages, independent of WebView thumbnail filtering. */
const gameGlyph = (pixels: Uint8ClampedArray, stride: number, slot: FaceBounds, offsetX: number): string => {
  const inset = Math.floor(slot.width * 0.09);
  const left = slot.center - Math.floor(slot.width / 2) + inset + offsetX;
  const width = slot.width - 2 * inset;
  const top = slot.top + Math.floor(slot.height * 0.12);
  const height = Math.floor(slot.height * 0.77);
  if (width < 12 || height < 16 || left < 0 || left + width > stride ||
      top < 0 || (top + height) * stride * 4 > pixels.length) return '';

  let glyph = '';
  for (let row = 0; row < 16; row++) {
    const y0 = top + Math.floor(row * height / 16);
    const y1 = top + Math.floor((row + 1) * height / 16);
    const cells: number[] = [];
    for (let col = 0; col < 12; col++) {
      const x0 = left + Math.floor(col * width / 12);
      const x1 = left + Math.floor((col + 1) * width / 12);
      let sum = 0;
      for (let y = y0; y < y1; y++) {
        let p = 4 * (y * stride + x0);
        for (let x = x0; x < x1; x++, p += 4) {
          sum += .299 * pixels[p] + .587 * pixels[p + 1] + .114 * pixels[p + 2];
        }
      }
      cells.push(sum / ((x1 - x0) * (y1 - y0)));
    }
    // The tile surface gets darker down the face. Its second-brightest cell estimates
    // the background on each row without letting a single highlight dominate the stroke.
    const background = Math.max(1, [...cells].sort((a, b) => b - a)[1]);
    for (const cell of cells) {
      const ink = Math.max(0, Math.min(15, Math.floor(24 * (1 - cell / background))));
      glyph += ink.toString(16);
    }
  }
  return glyph;
};

export const readGameTileFace = (
  pixels: Uint8ClampedArray, stride: number, slot: FaceBounds, verified: Record<string, string[]>,
) => {
  const readAt = (offset: number, dy = 0, dh = 0) => {
    const bounds = dy || dh ? { ...slot, top: slot.top + dy, height: slot.height + dh } : slot;
    const glyph = gameGlyph(pixels, stride, bounds, offset);
    return { glyph, ...classifyGlyph(glyph, verified, GAME_FACES) };
  };
  const center = readAt(0);
  if (center.key || !center.glyph) return center;

  // Resampling can also move the top edge. Try the original horizontal offsets
  // first, then small vertical corrections only when none is accepted.
  let best = center;
  const radius = Math.min(2, Math.round(slot.width * .02));
  for (let dy = 0; dy <= radius; dy++) {
    if (dy === 1 && best.key) break;
    for (const y of dy ? [-dy, dy] : [0]) {
      for (let offset = -radius; offset <= radius; offset++) {
        if (!offset && !y) continue;
        const match = readAt(offset, y);
        if (!match.key) continue;
        if (best.key && best.key !== match.key) {
          return { ...center, candidates: [best.key, match.key] };
        }
        if (!best.key || (match.distance ?? Infinity) < (best.distance ?? Infinity)) best = match;
      }
    }
  }
  // A one-pixel change in the bottom edge changes several of the 16 row
  // boundaries at once. Translation alone cannot compensate for that.
  if (!best.key) {
    for (const dh of [-1, 1]) {
      for (let dx = -radius; dx <= radius; dx++) {
        const match = readAt(dx, 0, dh);
        if (!match.key) continue;
        if (best.key && best.key !== match.key) return { ...center, candidates: [best.key, match.key] };
        if (!best.key || match.distance! < best.distance!) best = match;
      }
    }
  }
  return best;
};
