import type { PreparedGameFrame } from './gameHandScan';
import { classifyGlyph, loadVerifiedGlyphs, storeVerifiedGlyphs, type ScreenshotTile } from './mcrScreenshot';

export type RiverSide = 'self' | 'across' | 'left' | 'right';
export interface RiverSlot extends ScreenshotTile { side: RiverSide; included?: boolean }
interface RiverFace {
  side: RiverSide;
  x: number; y: number; width: number; height: number;
}

// The flat public tiles are foreshortened differently from the standing hand.
const RIVER_CACHE = 'mahjong-game-river-v1';
const RIVER_FACES: Record<string, string[]> = {
  m7: ['30001300000610000e11000400000ddf60040002bf400004000bbacc000400000176000400002330000410004791000410003692000410008aa9000410006994000410257987a10410338685b3041000805a3004100010360005300000000007',
    '10000000000100000000000000006500000000003f58a3000004bf94300000ae5ebd60000000014410000000202000000000b5b3000000038a8700000002bb98100004676b97890000047377a300000010271000000000000000200000000001'],
  z6: ['4000000000052000000000031000109100031009f5b600031005babb1003106c33890003101dc9c9d3031086ab997d5323abb7b30003120c79a500031015a5e40003100c896b800320040100a003200000000003200000000004400000000006',
    '4000000000052000000000042000003000032003a1d300032008ec8d1003204874b60003202e96cc80031049baa7cc2310bac8940102132a79b400031007b6e200032009988c500320041201a003100000000003200000000003400000000005',
    '4000000000051000000000021000008100021008f4c600021006bbac1002106b43890002101dc8d9c3021076ab998d5213abb8b30002120c79a500021016b6e30002100b988c700210051200b002100000000002200000000003300000000004',
    '1000000000040000111000010001111100010001736a00010006fcd890010036c29c2001001cb89cc501003aa88d7db201b9e79a10110228c78c1001000595ac30010008a783c601000120101401001111110001000000000001100000000004',
    '5000000000043000000000022000008100022007f4c600022004cbac2002205b528a0002200dc8c9d3023067aa8a7d6232bac8a40002320a889700023007a6e50002300aa88b800230041200a102300000000002300000000002500000000004'],
  m9: ['500004100004300006f3000220005fdc00022001ae940002200068c050022003c0c8f1022000012530023000299300023000178200023000479a0002300048b70002200039a780022048a69697023000634690023000120b1003500000010004',
    '600003100003400004f3000130003dee00013001bf86000130003ab040013002d1b7f30130000126400140000a8400014000078300014000378a0001400039b91001400028c881014038a6a6780140005545a0014000130b2001600000020002'],
  z2: ['60000000000440000000000130002f20000130000e60000130000ff700013007ff40000130005ee420013000aee5b901406acbf16b0140578fc0770140564ff3a60140476e81d3014001083dd001400001022001400000000002600000000003'],
  z1: ['50000000000430000000000230002b00000230000e5000023001cfa0000230038e980002301baf4f2002300a9f6c00023009bfb300023002de70000230068b9a0002304b1b0af60130206d003301300005000002300000000002500000000004',
    '60000000000250000000000140001b00000140000c6000014000bfa1000140028e990001400aaf5e4001400a8f6d00014008afb400014001de80000040049b8b1000403b1b09f70040205e003300400005000000400000000001600000000003',
    '900000000000700000000000600008300000600007a0000060006fe4000060016ca9200060089da8a00060086f9c30006003afba00006000bdc100005001c87d3000601a4834fb1060112e302310500003100000600000000000910000000001'],
  s6: ['400000000000200000000000156345626710173562726620173552725620174343616600162651724530146226405600135115304500182662835630174453716710172442616510163552726610167446717820200001001100500000000001',
    '400000000001100000000000056135516700073471835710074361725600064242616600063451723610046125405600034015204400073571834720074362725700063351615610064352725700067346616710100000000000400000000001'],
  s2: ['100000000001000001100000000055810000000054800000000053710000000035700000000052710000000026600000000025500000000063810000000044800000000043700000000044800000000045810000000001100000200000000001',
    '100000000002000002400000000007360000000008340000000007250000000007430000000006260000000003510000000005640000000008270000000007260000000007250000000007360000000006650000000000100000100000000003'],
  m1: ['100000000001000000000000000001110100001479bde300007c634431000000001000000000100000000001a4920000000278a400000004bb9a100003469c97850002276796a8200001404a3000000001110000000000000000100000000001'],
  z7: ['000000000001000111100000000111100000000116c10000001104e3410000215be8ce20006c96d8d500004f9cfd5000000767b10000000015a00000000004900000000003600000000001200000001111110000000000000000100000000001',
    '40000000000420000000000220000820000220000a700001200009a9600120118e79e101202d7a8e4001201e5df70001200abc62000120011a30000120000a200001200009100001200007000001100003000001200000000002400000000005'],
  s1: ['1000000000010000000000000000000000000012a63005000008981361000005529950000007a98995300208879810000258b457600000075544a400002400000910001300000150000300000040000000000000000000000000100000000001'],
  z4: ['1000000000010000000000000000000000000000000000000000004910000003601f30000001f61f9c1001bef57fc5000087f75c00000048f14fbd7000fb60058740002100000000000000000000000000000000000000000000100000000001'],
  p6: ['40000000000110000000000010010111110014897168981017878478883013786058860010000111100012664047650018789398892017999189991014ab705bb600188795a88a40169992899a10101201133100100001100000400000000001'],
};

export const rememberRiver = (slots: RiverSlot[]) => storeVerifiedGlyphs(slots, RIVER_CACHE);

// Find an ivory band by projection. A seam may separate neighbours by a few pixels.
function longestBand(start: number, end: number, test: (i: number) => boolean) {
  let a = -1, last = -1, begin = 0, length = 0;
  for (let i = start; i < end; i++) {
    if (!test(i)) continue;
    if (a < 0 || i - last > 4) a = i;
    last = i;
    if (i - a + 1 > length) {
      begin = a;
      length = i - a + 1;
    }
  }
  return { begin, length };
}

/** Four first lines of the 13 Tiles layout. Ignore free-standing animation frames,
 * the green backs and any row that doesn't meet the edge of its known zone. */
export const locateRiverFaces = ({ data, width, height }: Pick<ImageData, 'width' | 'height' | 'data'>): RiverFace[] => {
  if (Math.abs(width / height - 1.6) > .04) return [];
  const X = (x: number) => Math.round(width * x), Y = (y: number) => Math.round(height * y);
  const pale = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    return data[i] >= 145 && data[i+1] >= 120 && data[i+2] >= 80 && data[i+1] < 1.12 * data[i];
  };
  const horizontal = (x0: number, x1: number, y0: number, y1: number, minimum: number) =>
    longestBand(x0, x1, x => {
      let count = 0;
      for (let y = y0; y < y1; y++) if (pale(x, y)) count++;
      return count >= minimum;
    });
  const vertical = (y0: number, y1: number, x0: number, x1: number, minimum: number) =>
    longestBand(y0, y1, y => {
      let count = 0;
      for (let x = x0; x < x1; x++) if (pale(x, y)) count++;
      return count >= minimum;
    });
  const result: RiverFace[] = [];
  for (const side of ['self', 'across'] as const) {
    const self = side === 'self';
    const y = self ? vertical(Y(.45), Y(.61), X(.484), X(.513), X(.006))
      : vertical(Y(.42), Y(.57), X(.444), X(.472), X(.006));
    if (y.length < Y(.078) || y.length > Y(.10)) continue;
    const h = Math.round(y.length * .83);
    const x = horizontal(X(self ? .479 : .35), X(self ? .647 : .479), y.begin, y.begin + h, h * .33);
    if (Math.abs((self ? x.begin : x.begin+x.length) - X(.479)) > X(.007)) continue;
    const count = Math.round(x.length / (.756 * y.length));
    const pitch = x.length / count;
    if (!count || pitch < X(.038) || pitch > X(.046)) continue;
    for (let i = 0; i < count; i++) {
      result.push({ side, x: x.begin + pitch * (self ? i : count-1-i), y: y.begin, width: pitch, height: h });
    }
  }
  for (const side of ['left', 'right'] as const) {
    const left = side === 'left';
    const x = left ? horizontal(X(.27), X(.354), Y(.19), Y(.32), Y(.02))
      : horizontal(X(.646), X(.728), Y(.73), Y(.823), Y(.02));
    if (x.length < X(.05) || x.length > X(.061)) continue;
    const y = vertical(Y(left ? .175 : .54), Y(left ? .442 : .822),
      x.begin, x.begin + x.length, x.length * .22);
    if (left ? y.begin < Y(.184) || y.begin > Y(.245) : Math.abs(y.begin + y.length - Y(.819)) > Y(.01)) continue;
    // Only the last tile in a vertical stack shows its entire side wall.
    const h = y.length - Math.round(x.length * .174);
    const count = Math.round(h / (.51 * x.length));
    const pitch = h / count;
    if (count < 1 || pitch < Y(.04) || pitch > Y(.052)) continue;
    for (let i = 0; i < count; i++) {
      result.push({ side, x: x.begin, y: y.begin + pitch * (left ? i : count-1-i), width: x.length, height: pitch });
    }
  }
  return result;
};

const angles = { self: 0, across: Math.PI, left: -Math.PI / 2, right: Math.PI / 2 };

function riverGlyph(pixels: Uint8ClampedArray) {
  // A 60×80 crop yields 12×16 cells. Subtract the background on each row.
  let value = '';
  for (let y = 0; y < 80; y += 5) {
    const cells: number[] = [];
    for (let x = 0; x < 60; x += 5) {
      let light = 0;
      for (let j = y; j < y+5; j++) {
        for (let i = (j*60+x)*4, end = i+20; i < end; i += 4) {
          light += .3*pixels[i] + .59*pixels[i+1] + .11*pixels[i+2];
        }
      }
      cells.push(light);
    }
    const paper = Math.max(...cells, 1);
    for (const cell of cells) value += Math.min(15, Math.floor(24 * (1-cell/paper))).toString(16);
  }
  return value;
}

export function readGameRiver({ canvas, pixels }: PreparedGameFrame): RiverSlot[] {
  const faces = locateRiverFaces(pixels);
  if (!faces.length) return [];
  const tile = document.createElement('canvas');
  tile.width = 60;
  tile.height = 80;
  const ctx = tile.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];
  const known = loadVerifiedGlyphs(RIVER_CACHE);
  return faces.map(({ side, x, y, width, height }, index) => {
    const sideways = side === 'left' || side === 'right';
    const w = sideways ? 80 : 60, h = sideways ? 60 : 80;
    ctx.save();
    ctx.translate(30, 40);
    ctx.rotate(angles[side]);
    ctx.drawImage(canvas, x, y, width, height, -w/2, -h/2, w, h);
    ctx.restore();
    const glyph = riverGlyph(ctx.getImageData(0, 0, 60, 80).data);
    const guess = classifyGlyph(glyph, known, RIVER_FACES);
    return { side, index, glyph, ...guess, suggested: guess.key, preview: tile.toDataURL('image/jpeg', .85) };
  });
}
