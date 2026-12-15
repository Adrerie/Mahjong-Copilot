import type { PreparedGameFrame } from './gameHandScan';
import { readGameTileFace } from './gameTileFaces';

type ClaimAction = 'chi' | 'pong' | 'win' | 'kong';

// 人工核对的吃、碰、杠、胡、过按钮金色笔画。每行 16 位，从左至右。
const strokes = {
  chi:  '00000000003004782efc17f017801e701ef019f000e400c200c300ffe07eb000',
  pong: '0000000000cc06dc1f7c0dfe0cf00c781ffe1bde1ffc3ef86cfe01ff01c30000',
  kong: '000003800080018007800fbe1f7e3b8e0b8e079c077f0ffd0d60010001000000',
  win:  '00000380029c01fe01b60ff63fbe0f3603fc07fe05f607f607ae026ee046b086',
  pass: '018000e0006010600bf01f400240034023e0126011e018c03fc01fff00f80000',
};

/** 从“过”旁向左逐个读取连续的动作按钮，按画面从左到右返回。 */
export function readGameClaim({ pixels }: PreparedGameFrame):
  { actions: ClaimAction[]; key: string | null } | undefined {
  const { data, width, height } = pixels;
  if (width !== 1600 || height !== 1000) return;

  const matches = (center: number, template: string) => {
    let differences = 0;
    for (let row = 0; row < 16; row++) {
      const bits = parseInt(template.slice(row * 4, row * 4 + 4), 16);
      let p = 4 * ((650 + row * 9) * width + center - 72);
      for (let col = 0; col < 16; col++, p += 36) {
        const gold = data[p] > 100 && data[p] > data[p + 2] + 56 && data[p + 1] > 35;
        if (gold !== Boolean(bits & (0x8000 >> col)) && ++differences > 18) return false;
      }
    }
    return true;
  };
  if (!matches(1260, strokes.pass)) return;
  const actions: ClaimAction[] = [];
  for (const x of [1015, 775, 535, 295]) {
    const hits = (['win', 'kong', 'pong', 'chi'] as const).filter(action => matches(x, strokes[action]));
    if (!hits.length) break;
    if (hits.length !== 1 || actions.includes(hits[0])) return;
    actions.unshift(hits[0]);
  }
  if (!actions.length) return;

  // 暗杠等自摸操作没有中央来牌。先确认完整的绿色牌背和浅色牌面，避免读到牌河。
  for (let x = 740; x <= 860; x += 20) {
    const back = 4 * (392 * width + x);
    const face = 4 * (425 * width + x);
    // 系统共享的暖色牌面蓝通道较低，按红通道比例区分米白牌面和饱和黄色。
    if (data[back + 1] < 120 || data[back + 1] < data[back] + 30 || data[back + 2] > 50 ||
        data[face] < 205 || data[face + 1] < 200 || data[face + 2] < data[face] * .6) return { actions, key: null };
  }
  const { key } = readGameTileFace(data, width, { center: 800, top: 407, width: 153, height: 211 }, {});
  return { actions, key };
}
