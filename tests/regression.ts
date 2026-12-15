/**
 * 算法回归基线
 *
 * 只保留必须成立的关键守卫：每个 `test(...)` 失败都代表已确认的规则行为回退，`npm test` 退出码非 0。
 * 未解决问题的清单放在 docs/RESTRUCTURE_PLAN_2026-10-10.md，不再写「当前输出快照」。
 *
 * 规则口径：
 * - 国标：数值番相加、8 番起和；结构成牌与起和资格分开表达。和牌来源、和牌张、末张、门风/圈风、
 *   明暗杠由 `GameState` 记录（winSource / winningTile / lastTile / seatWind / roundWind / Meld.kongKind），
 *   未记录时不计对应番种，只在结果里报「仍缺哪些上下文」。
 * - 国标平和/不求人口径参考 https://www.mindmahjong.com/adobe/20141120CEJ.pdf。
 * - 川麻采用 Hi8 血战到底示例牌桌口径（见 utils/sichuanAnalyzer.ts 的 SICHUAN_RULE）：
 *   平胡 0、对对胡 1、清一色 2、七对 2、带幺九 2、金钩钓 2（含对对胡），每根 +1，
 *   封顶 4 指数番 = 16 倍；自摸/点炮、杠类型、海底等事件未建模，一律不加番。
 */
import assert from 'node:assert/strict';
import { GameMode, GameState, KongKind, MCRContext, Meld, Suit, Tile, WinSource } from '../types';
import { formatOverlayAnalysis, formatPhotoPanel } from '../utils/overlayFormatter';
import { buildOverlayOutcome, overlayTextForOutcome, tilesFromScreenshot } from '../utils/overlayController';
import { handKeysFromDetections, keyFromModelLabel, tableCandidates } from '../utils/realTableDetector';
import { frontRow, FACE_WIDTH, FACE_HEIGHT, rectifyFace, turnCorners, printedMark, restoreDotFaces,
  hasFourBambooMark, hasSevenBambooMark, extendFace, fitsOneFace, possibleDotPair, rowForCrops, sideColumn, matchSidePositions } from '../utils/realTableFaces';
import { faceInk, addTableSamples, matchTableFace } from '../utils/realTableReferences';
import { manualBounds, photoKey, readInCell, samePhotoMatch, scaledPhotoChoices, unpadDetection } from '../utils/realTablePhoto';
import { locateRiverFaces } from '../utils/gameRiver';
import { createTile, INITIAL_WALL_MCR, INITIAL_WALL_SICHUAN, TEXT } from '../constants';
import {
  analyzeGame,
  analyzeMCR,
  calculateMCRTotalFan,
  calculateQiDuiShanten,
  calculateShanten,
  calculateTotalFan,
  calculateWaitingTiles,
  checkWinning,
  countTiles,
  countsToArray,
  recognizeMCRPatterns,
  getPatternById,
} from '../utils/mahjongLogic';
import { validateGameState } from '../utils/inputValidation';
import { recognizeSichuanPatterns } from '../utils/sichuanAnalyzer';
import { nearbySequencePattern } from '../utils/mcrAnalyzer';
import { classifyGlyph, HAND_CENTERS, isScreenshotRatio, REFERENCE_GLYPHS, TILE_OPTIONS } from '../utils/mcrScreenshot';
import { findInteriorHandGap, gameFrameBounds, scanHandSlots } from '../utils/gameHandScan';
import { compareHandSnapshots, reviewedHandKeys } from '../utils/gameSnapshot';
import {
  decodeEntryState,
  emptyEntryState,
  encodeEntryState,
  parseTileText,
  planImportedState,
  planTextHand,
  planTileAdd,
  withConsistentContext,
} from '../utils/entryEditing';

// ---------- 构造辅助 ----------

const tiles = (digits: string, suit: Suit): Tile[] => [...digits].map(v => createTile(suit, Number(v)));
const pong = (value: number, suit: Suit = Suit.Pin): Meld =>
  ({ id: `pong-${value}${suit}`, type: 'pong', tiles: tiles(`${value}${value}${value}`, suit) });
const gang = (value: number, suit: Suit = Suit.Pin, kongKind?: KongKind): Meld =>
  ({ id: `gang-${value}${suit}`, type: 'gang', tiles: tiles(`${value}${value}${value}${value}`, suit), kongKind });
const chi = (digits: string, suit: Suit): Meld =>
  ({ id: `chi-${digits}${suit}`, type: 'chi', tiles: tiles(digits, suit) });
const state = (hand: Tile[], melds: Meld[] = [], extra: Partial<GameState> = {}): GameState =>
  ({ mode: GameMode.MCR, hand, melds, discards: [], wallCount: 50, voidSuit: null, ...extra });
const sichuan = (hand: Tile[], voidSuit: Suit | null, melds: Meld[] = [], extra: Partial<GameState> = {}): GameState =>
  ({ mode: GameMode.Sichuan, hand, melds, discards: [], wallCount: 50, voidSuit, ...extra });

const effectiveTiles = (hand: Tile[], melds: Meld[]): number => hand.length + melds.length * 3;
const keys = (list: Tile[]): string[] => list.map(t => `${t.value}${t.suit}`);
/** 番种 id -> 叠加次数。winSource 未记录时用 'unknown'，与 UI 默认一致。 */
const patternCounts = (hand: Tile[], melds: Meld[] = [], winSource: WinSource = 'unknown', ctx: MCRContext = {}): Record<string, number> => {
  const counts = new Map<string, number>();
  for (const r of recognizeMCRPatterns(hand, melds, winSource, ctx)) {
    counts.set(r.pattern.id, (counts.get(r.pattern.id) ?? 0) + r.count);
  }
  return Object.fromEntries([...counts.entries()].sort((a, b) => a[0].localeCompare(b[0])));
};
const mcrFan = (hand: Tile[], melds: Meld[] = [], winSource: WinSource = 'unknown', ctx: MCRContext = {}): number =>
  calculateTotalFan(recognizeMCRPatterns(hand, melds, winSource, ctx)).totalFan;
/** 国标起和结果：番种 id 列表（已按不计规则过滤）。 */
const mcrPatternIds = (hand: Tile[], melds: Meld[] = [], winSource: WinSource = 'unknown', ctx: MCRContext = {}): string[] =>
  calculateMCRTotalFan(hand, melds, winSource, ctx).patterns.map(p => p.id);

// ---------- 运行器 ----------

let passed = 0;
let failed = 0;
const test = (name: string, run: () => void) => {
  try {
    run();
    passed++;
    console.log(`PASS ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL ${name}: ${String((error as Error).message).split('\n')[0]}`);
  }
};

test('国标截图导入：固定13+摸入位、有限模板可信匹配及未知拒识', () => {
  assert.equal(HAND_CENTERS.length, 14);
  assert.equal(TILE_OPTIONS.length, 34);
  assert.equal(isScreenshotRatio(2048, 1280), true);
  assert.equal(isScreenshotRatio(1536, 960), true);
  assert.equal(isScreenshotRatio(1920, 1080), false);
  for (const [key, descriptors] of Object.entries(REFERENCE_GLYPHS)) {
    for (const descriptor of descriptors) {
      assert.equal(descriptor.length, 192);
      assert.equal(classifyGlyph(descriptor).key, key);
    }
  }
  assert.equal(classifyGlyph('0'.repeat(192)).key, null);
  assert.equal(classifyGlyph('bad').key, null);
  const reviewedUnknownFace = 'f'.repeat(192);
  assert.equal(classifyGlyph(reviewedUnknownFace).key, null);
  assert.equal(classifyGlyph(reviewedUnknownFace, { z7: [reviewedUnknownFace] }).key, 'z7', '本地人工确认模板应被复用');
  // 一份示例中的13张+右侧单独摸入牌：不会以13张误触发弃牌建议。
  const screenHand: Tile[] = [
    ...tiles('135889', Suit.Man), ...tiles('3', Suit.Sou),
    ...tiles('1147', Suit.Pin), createTile(Suit.Zihai, 1), createTile(Suit.Zihai, 4), createTile(Suit.Man, 8),
  ];
  assert.equal(screenHand.length, 14);
  const input = state(screenHand);
  assert.deepEqual(validateGameState(input, 'zh'), []);
  assert.ok(analyzeGame(input, 'zh').status !== 'invalid');
  assert.equal(analyzeGame({ ...input, hand: screenHand.slice(0, 13) }, 'zh').bestDiscard, undefined);
});

test('游戏连续截图：只有单次摸牌/打牌变化才允许明确标记，不推断跳帧', () => {
  const base = ['1m', '1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m', '1p', '2p', '3p'];
  const draw = compareHandSnapshots(base, [...base, '9p']);
  assert.deepEqual(draw, { added: ['9p'], removed: [], kind: 'draw' });
  const discard = compareHandSnapshots([...base, '9p'], base);
  assert.deepEqual(discard, { added: [], removed: ['9p'], kind: 'discard' });
  assert.equal(compareHandSnapshots(base, [...base].reverse()).kind, 'unchanged');
  const multi = compareHandSnapshots(base, [...base.slice(0, 11), '7s', '8s']);
  assert.equal(multi.kind, 'ambiguous', '跨多个动作不能推断为单次弃牌');
  assert.deepEqual(compareHandSnapshots(['1m', '1m'], ['1m']).removed, ['1m']);
});

// ============================================================
// 一、输入校验与牌张边界
// ============================================================

test('输入校验：五张同牌、越界牌值、非法副露都在分析前被拒', () => {
  assert.ok(validateGameState(state(tiles('11111', Suit.Man)), 'zh', false).length);
  assert.ok(validateGameState(state([], [{ id: 'bad', type: 'chi', tiles: tiles('124', Suit.Man) }]), 'zh', false).length);
  assert.ok(validateGameState(state([{ id: 'bad-honor', suit: Suit.Zihai, value: 8 }]), 'zh').length);
  assert.ok(validateGameState(state([{ id: 'bad-zero', suit: Suit.Man, value: 0 }]), 'zh').length);
  assert.ok(validateGameState(state([{ id: 'bad-ten', suit: Suit.Pin, value: 10 }]), 'zh').length);

  const illegal: Meld[] = [
    chi('124', Suit.Man),                                                   // 中间断档
    { id: 'span-suit', type: 'chi', tiles: [...tiles('89', Suit.Man), createTile(Suit.Pin, 1)] },
    chi('123', Suit.Zihai),                                                 // 字牌不能吃
    { id: 'mixed-pong', type: 'pong', tiles: [...tiles('55', Suit.Man), createTile(Suit.Pin, 5)] },
    { id: 'short-gang', type: 'gang', tiles: tiles('555', Suit.Pin) },       // 杠必须四张
    { id: 'long-chi', type: 'chi', tiles: tiles('1234', Suit.Man) },
  ];
  for (const meld of illegal) {
    assert.ok(validateGameState(state([], [meld]), 'zh').some(e => e.includes('副露')), `meld ${meld.id} 应被拒`);
  }
  assert.ok(validateGameState(state(tiles('12', Suit.Man), [pong(1), pong(2), pong(3), pong(4), pong(5)]), 'zh')
    .some(e => e.includes('最多4副面子')));
});

test('杠按 3 张等效但保留 4 张实体牌', () => {
  const five = gang(5);
  assert.deepEqual(validateGameState(state([...tiles('123456789', Suit.Man), createTile(Suit.Sou, 1)], [five]), 'zh'), []);
  assert.deepEqual(validateGameState(state([...tiles('123456789', Suit.Man), ...tiles('12', Suit.Sou)], [five]), 'zh'), []);
  assert.equal(effectiveTiles([...tiles('123456789', Suit.Man), ...tiles('12', Suit.Sou)], [five]), 14);
  const fifteen = state([...tiles('123456789', Suit.Man), ...tiles('123', Suit.Sou)], [five]);
  assert.ok(validateGameState(fifteen, 'zh').some(e => e.includes('等效牌数')));
  const fifthCopy = state([...tiles('12345678', Suit.Man), ...tiles('12', Suit.Sou), createTile(Suit.Pin, 5)], [five]);
  assert.ok(validateGameState(fifthCopy, 'zh').some(e => e.includes('每种牌最多4张')));
});

test('向听与待牌：单面听 0 向听、七对向听、第五张不成为待牌', () => {
  const hand = [...tiles('123456789', Suit.Man), ...tiles('1235', Suit.Pin)];
  assert.equal(calculateShanten(hand, []), 0);
  assert.deepEqual(calculateWaitingTiles(hand, []).map(t => `${t.value}${t.suit}`), ['5p']);
  assert.equal(calculateWaitingTiles(tiles('5', Suit.Pin), [pong(1), pong(2), pong(3), pong(5)]).length, 0);
  assert.equal(calculateQiDuiShanten(countsToArray(countTiles([...tiles('11223344', Suit.Man), ...tiles('12345', Suit.Pin)]))), 2);
  // 川麻待牌不包含字牌与定缺花色
  assert.deepEqual(
    calculateWaitingTiles([...tiles('123456789', Suit.Man), ...tiles('1235', Suit.Pin)], [], GameMode.Sichuan, Suit.Sou)
      .map(t => `${t.value}${t.suit}`),
    ['5p'],
  );
});

test('未成牌/听牌/多牌三种暗手形态各自给出正确结论', () => {
  const notReady = analyzeGame(state([...tiles('1234568', Suit.Man), ...tiles('77', Suit.Pin)], [pong(1), pong(9)]), 'zh');
  assert.equal(notReady.isWinning, false);
  assert.equal(notReady.suggestions.length, 0);
  assert.ok(notReady.warnings.length);

  const ready = analyzeGame(state([...tiles('123456', Suit.Man), ...tiles('7', Suit.Pin)], [pong(1), pong(9)]), 'zh');
  assert.equal(ready.isReady, true);
  assert.ok(ready.waitingTiles.some(w => w.tile.value === 7 && w.tile.suit === Suit.Pin));

  const discardable = analyzeGame(state([...tiles('1234568', Suit.Man), ...tiles('7', Suit.Pin)], [pong(1), pong(9)]), 'zh');
  assert.equal(discardable.isWinning, false);
  assert.ok(discardable.bestDiscard);
});

test('国标和四川：13张提示进张、14张推荐打哪张，维持模式分离', () => {
  const mcr13 = state([...tiles('123456', Suit.Man), ...tiles('7', Suit.Pin)], [pong(1), pong(9)]);
  const m13 = analyzeGame(mcr13, 'zh');
  assert.equal(m13.bestDiscard, undefined);
  assert.ok(m13.improvingDraws?.some(x => x.tile.suit === Suit.Pin && x.tile.value === 7 && x.remaining > 0));
  const m14 = analyzeGame(state([...tiles('1234568', Suit.Man), ...tiles('7', Suit.Pin)], [pong(1), pong(9)]), 'zh');
  assert.ok(m14.bestDiscard, '14张国标未和时必须推荐出牌');
  assert.equal(m14.improvingDraws, undefined);

  const sc13 = sichuan([...tiles('123456789', Suit.Man), ...tiles('1235', Suit.Pin)], Suit.Sou);
  const s13 = analyzeGame(sc13, 'zh');
  assert.equal(s13.bestDiscard, undefined);
  assert.ok(s13.improvingDraws?.some(x => x.tile.suit === Suit.Pin && x.tile.value === 5));
  const sc14 = sichuan([...tiles('123456789', Suit.Man), ...tiles('12345', Suit.Pin)], Suit.Sou);
  const s14 = analyzeGame(sc14, 'zh');
  assert.ok(s14.bestDiscard, '14张四川未和时必须推荐出牌');
  assert.equal(s14.improvingDraws, undefined);

  const needsVoid = analyzeGame(sichuan([...tiles('123456789', Suit.Man), ...tiles('1235', Suit.Pin)], Suit.Man), 'zh');
  // 定缺牌仍在手：只给非定缺进张方向，并标注是去除定缺后的计算口径，不冒充可和牌路线。
  assert.ok(needsVoid.improvingDraws?.every(x => x.tile.suit !== Suit.Man), '定缺花色绝不作为进张方向');
  assert.ok(needsVoid.improvingDraws?.some(x => x.tile.suit === Suit.Pin), '仍有定缺牌时也给出非定缺进张方向');
  assert.ok(needsVoid.improvingDrawsNote?.includes('定缺'), '需说明进张按去除定缺后的牌形计算');
  const photoWithVoid = analyzeGame(sichuan([...tiles('5544', Suit.Man), ...tiles('87752', Suit.Sou),
    ...tiles('9933', Suit.Pin)], Suit.Man), 'zh');
  assert.ok(photoWithVoid.improvingDraws?.length);
  assert.ok(photoWithVoid.improvingDraws.every(draw => draw.shantenAfter < photoWithVoid.shanten));
  const photoPanel = formatPhotoPanel(photoWithVoid, GameMode.Sichuan, 'zh', 0);
  assert.match(photoPanel.collapsed, /先打完定缺/);
  assert.doesNotMatch(photoPanel.expanded, /国标|花猪·潜力/);
});
test('13张已听牌：待牌标记 completesHand 并排最前，未听牌时不冒充待牌', () => {
  // 111m222m333m444m5m 是五面听：2m/3m/4m/5m/6m 都能构成4副+将。
  const tenpai = analyzeGame(state([...tiles('111', Suit.Man), ...tiles('222', Suit.Man), ...tiles('333', Suit.Man), ...tiles('444', Suit.Man), ...tiles('5', Suit.Man)]), 'zh');
  assert.equal(tenpai.isReady, true);
  assert.ok(tenpai.improvingDraws?.length, '听牌时必须列出待牌');
  assert.deepEqual(tenpai.improvingDraws!.filter(x => x.completesHand).map(x => `${x.tile.value}${x.tile.suit}`).sort(), ['2m', '3m', '4m', '5m', '6m'], '待牌必须是真正能成和的牌');
  assert.ok(tenpai.improvingDraws!.every(x => x.completesHand), '该例进张全部是待牌');
  assert.equal(tenpai.improvingDraws![0].completesHand, true, '待牌必须排在最前');

  // 两面听 123m456m789m 55p 67p：待 5p/8p，按未见张数排序。
  const ryanmen = analyzeGame(state([...tiles('123456789', Suit.Man), ...tiles('55', Suit.Pin), ...tiles('67', Suit.Pin)]), 'zh');
  assert.deepEqual(ryanmen.improvingDraws?.map(x => `${x.tile.value}${x.tile.suit}`), ['8p', '5p']);
  assert.ok(ryanmen.improvingDraws?.every(x => x.completesHand === true));

  const thirteenOrphans = analyzeGame(state([
    ...tiles('19', Suit.Man), ...tiles('19', Suit.Pin), ...tiles('19', Suit.Sou), ...tiles('1234567', Suit.Zihai),
  ]), 'zh');
  assert.equal(thirteenOrphans.improvingDraws?.length, 13, '十三幺十三面待牌不能被8条展示上限截断');
  assert.ok(thirteenOrphans.improvingDraws?.every(x => x.completesHand === true));

  // 未听牌：只是改善向听，不得标成待牌。
  const notReady = analyzeGame(state([...tiles('1479', Suit.Man), ...tiles('258', Suit.Pin), ...tiles('369', Suit.Sou), ...tiles('11', Suit.Pin), ...tiles('2', Suit.Sou)]), 'zh');
  assert.equal(notReady.isReady, false);
  assert.ok(notReady.improvingDraws?.every(x => !x.completesHand), '未听牌时不得标记待牌');
});


test('国标：结构已和但8番待核时显示续打备选，不代替8番核验', () => {
  const hand = [...tiles('123456', Suit.Man), ...tiles('123789', Suit.Pin), ...tiles('55', Suit.Sou)];
  const r = analyzeGame(state(hand), 'zh');
  assert.equal(r.isWinning, true);
  assert.equal(r.contextPending, true);
  const panel = formatPhotoPanel(r, GameMode.MCR, 'zh', 0);
  assert.match(panel.collapsed, /结构成牌.*\n8番起和待核/);
  assert.doesNotMatch(panel.collapsed, /可以和牌/);
  assert.ok(r.bestDiscard, '结构已和但无法确认起和时需保留继续打的建议：'+JSON.stringify({suggestions:r.suggestions.map(x=>x.patternDetails),warnings:r.warnings}));
  assert.ok(r.warnings.some(w => w.includes('8番未确认')));
});

test('死叫：牌河已见完的待牌不算听牌', () => {
  const hand = [...tiles('123456789', Suit.Man), ...tiles('555', Suit.Pin), createTile(Suit.Pin, 1)];
  const position = state(hand, [], { discards: tiles('111', Suit.Pin) });
  assert.deepEqual(validateGameState(position, 'zh'), []);
  const result = analyzeGame(position, 'zh');
  assert.equal(result.isWinning, false);
  assert.deepEqual(result.waitingTiles.map(w => `${w.tile.value}${w.tile.suit}:${w.remaining}`), ['1p:0']);
  assert.ok(result.warnings.some(w => w.includes('死叫')));
  assert.equal(result.isReady, false);
  assert.equal(result.status, 'deadWait');
});

test('空局面与非法局面只给警告，不给和牌结论', () => {
  const empty = analyzeGame(state([]), 'zh');
  assert.equal(empty.isWinning, false);
  assert.equal(empty.isReady, false);
  assert.equal(empty.status, 'incomplete');
  assert.equal(empty.shanten, null);
  assert.equal(empty.suggestions.length, 0);
  assert.ok(empty.warnings.length > 0);
  const fifteen = analyzeGame(state([...tiles('123456789', Suit.Man), ...tiles('123456', Suit.Sou)]), 'zh');
  assert.equal(fifteen.status, 'invalid');
  assert.equal(fifteen.shanten, null);
  assert.equal(fifteen.isWinning, false);
  assert.equal(fifteen.waitingTiles.length, 0);
});

// ============================================================
// 二、录入门槛：文本解析、原子替换、张数上限与局面恢复
// ============================================================

test('文本录入：两种写法等价、坏串给出原因、替换是原子的', () => {
  const expected = [...'33344466699977'].map(d => `${d}s`);
  const letter = parseTileText('33344466699977s', GameMode.Sichuan);
  const chinese = parseTileText('33344466699977条', GameMode.Sichuan);
  assert.equal(letter.outcome, 'parsed');
  assert.equal(chinese.outcome, 'parsed');
  if (letter.outcome !== 'parsed' || chinese.outcome !== 'parsed') return;
  assert.deepEqual(keys(letter.tiles), expected);
  assert.deepEqual(keys(chinese.tiles), expected);

  const mixed = parseTileText('123m456p789s11z', GameMode.MCR);
  assert.equal(mixed.outcome === 'parsed' ? keys(mixed.tiles).join(',') : '', '1m,2m,3m,4p,5p,6p,7s,8s,9s,1z,1z');
  const separated = parseTileText('123m 456p / 789s', GameMode.MCR);
  assert.equal(separated.outcome === 'parsed' ? separated.tiles.length : 0, 9);
  const traditional = parseTileText('123萬456條', GameMode.MCR);
  assert.deepEqual(traditional.outcome === 'parsed' ? keys(traditional.tiles) : [], ['1m', '2m', '3m', '4s', '5s', '6s']);

  for (const text of ['33344466699977x', '123', '0m', '10m', '8z', '11111m', '123456789123456m', '', 'm123']) {
    const parsed = parseTileText(text, GameMode.MCR);
    assert.equal(parsed.outcome, 'rejected', `“${text}” 应被拒绝`);
    assert.ok(parsed.outcome === 'rejected' && parsed.message.zh.length > 0 && parsed.message.en.length > 0);
  }
  assert.equal(parseTileText('11z', GameMode.Sichuan).outcome, 'rejected');
  assert.equal(parseTileText('123m456p789s', GameMode.Sichuan).outcome, 'parsed');

  // 替换失败时不改旧局面；成功时也不改写旧对象，保证一步撤销可信
  const before = state([...tiles('123', Suit.Man)], [], { discards: tiles('9', Suit.Sou) });
  assert.equal(planTextHand(before, '99999p').outcome, 'rejected');
  assert.deepEqual(keys(before.hand), ['1m', '2m', '3m']);
  const applied = planTextHand(before, '33344466699977s');
  assert.equal(applied.outcome, 'applied');
  if (applied.outcome !== 'applied') return;
  assert.deepEqual(keys(applied.state.discards), ['9s']);
  assert.deepEqual(keys(before.hand), ['1m', '2m', '3m']);
  assert.notStrictEqual(applied.state, before);

  // 替换时的四张上限要算上副露与牌河
  const withMeld = state(tiles('12', Suit.Man), [pong(1, Suit.Pin)], { discards: tiles('9', Suit.Sou) });
  assert.equal(planTextHand(withMeld, '1111p').outcome, 'rejected');
  assert.equal(planTextHand(withMeld, '11p').outcome, 'rejected');
  assert.equal(planTextHand(withMeld, '99s').outcome, 'applied');
});

test('加牌：四张上限、14 张等效、四副面子与吃牌跨度', () => {
  const twoCopies = state(tiles('11', Suit.Pin));
  const extraPong = planTileAdd(twoCopies, { zone: 'melds', meldType: 'pong', tile: createTile(Suit.Pin, 1) });
  assert.equal(extraPong.outcome, 'rejected');
  assert.ok(extraPong.outcome === 'rejected' && extraPong.message.zh.includes('已见 2 张'));

  const fourEights = state([...tiles('8888', Suit.Man), ...tiles('123', Suit.Pin)]);
  assert.equal(planTileAdd(fourEights, { zone: 'hand', meldType: 'pong', tile: createTile(Suit.Man, 8) }).outcome, 'rejected');
  assert.equal(planTileAdd(fourEights, { zone: 'melds', meldType: 'chi', tile: createTile(Suit.Man, 7) }).outcome, 'rejected');
  const riverHeld = state(tiles('11', Suit.Pin), [], { discards: tiles('11', Suit.Pin) });
  assert.equal(planTileAdd(riverHeld, { zone: 'hand', meldType: 'pong', tile: createTile(Suit.Pin, 1) }).outcome, 'rejected');

  const full = state([...tiles('123456789', Suit.Man), ...tiles('12345', Suit.Pin)]);
  const handFull = planTileAdd(full, { zone: 'hand', meldType: 'pong', tile: createTile(Suit.Sou, 5) });
  assert.equal(handFull.outcome, 'rejected');
  assert.ok(handFull.outcome === 'rejected' && handFull.message.zh.includes('手牌已满'));

  const withMelds = state(tiles('12', Suit.Man), [chi('123', Suit.Man), chi('234', Suit.Pin), chi('345', Suit.Sou)]);
  assert.equal(effectiveTiles(withMelds.hand, withMelds.melds), 11);
  const fourth = planTileAdd(withMelds, { zone: 'melds', meldType: 'pong', tile: createTile(Suit.Pin, 9) });
  assert.equal(fourth.outcome, 'applied');
  const fourMelds = fourth.outcome === 'applied' ? fourth.state : withMelds;
  assert.equal(effectiveTiles(fourMelds.hand, fourMelds.melds), 14);
  assert.equal(planTileAdd(fourMelds, { zone: 'melds', meldType: 'pong', tile: createTile(Suit.Sou, 9) }).outcome, 'rejected');

  const short = state(tiles('12', Suit.Man));
  assert.equal(planTileAdd(short, { zone: 'melds', meldType: 'chi', tile: createTile(Suit.Man, 8) }).outcome, 'rejected');
  assert.equal(planTileAdd(short, { zone: 'melds', meldType: 'chi', tile: createTile(Suit.Man, 7) }).outcome, 'applied');

  // 杠类型默认「未记录」：不传 kongKind 就不写类型，用户主动选了才记录
  const gangHand = state(tiles('123', Suit.Man));
  const defaultGang = planTileAdd(gangHand, { zone: 'melds', meldType: 'gang', tile: createTile(Suit.Man, 9) });
  assert.equal(defaultGang.outcome, 'applied');
  assert.equal(defaultGang.outcome === 'applied' ? defaultGang.state.melds[0].kongKind : 'x', undefined);
  const typedGang = planTileAdd(gangHand, { zone: 'melds', meldType: 'gang', tile: createTile(Suit.Man, 9), kongKind: 'concealed' });
  assert.equal(typedGang.outcome === 'applied' ? typedGang.state.melds[0].kongKind : 'x', 'concealed');
  // 未记录类型的杠仍然参与结构，但会作为缺口提示，不自动计明杠/暗杠
  const gangWin = [...tiles('123456789', Suit.Man), ...tiles('55', Suit.Sou)];
  const gangCtx = { seatWind: 1 as const, roundWind: 1 as const, lastTile: false, afterKong: false };
  const unknownGang = calculateMCRTotalFan(gangWin, [gang(1)], 'claim', gangCtx);
  assert.ok(unknownGang.structuralWin);
  assert.ok(unknownGang.missingContext.includes('kongType'));
  assert.ok(!unknownGang.patterns.some(p => p.id === 'mingGang' || p.id === 'anGang'));
  assert.ok(!calculateMCRTotalFan(gangWin, [gang(1, Suit.Pin, 'concealed')], 'claim', gangCtx).missingContext.includes('kongType'));
});

test('川麻录入拒绝字牌与吃，三门花色可录入但不能和牌', () => {
  const hand = sichuan(tiles('123', Suit.Man), Suit.Sou);
  assert.equal(planTileAdd(hand, { zone: 'hand', meldType: 'pong', tile: createTile(Suit.Zihai, 1) }).outcome, 'rejected');
  assert.equal(planTileAdd(hand, { zone: 'melds', meldType: 'chi', tile: createTile(Suit.Man, 1) }).outcome, 'rejected');
  assert.equal(planTileAdd(hand, { zone: 'hand', meldType: 'pong', tile: createTile(Suit.Man, 4) }).outcome, 'applied');

  const result = planTextHand(sichuan([], Suit.Sou), '123789m12355p123s');
  assert.equal(result.outcome, 'applied');
  if (result.outcome !== 'applied') return;
  assert.deepEqual(validateGameState(result.state, 'zh'), []);
  assert.equal(checkWinning(countsToArray(countTiles(result.state.hand)), 0, GameMode.Sichuan), true);
  const analysis = analyzeGame(result.state, 'zh');
  assert.equal(analysis.isWinning, false);
  assert.ok(analysis.warnings.some(w => w.includes('定缺')));
});

test('局面恢复：按玩法往返，含墙数/定缺/和牌方式；损坏数据整局丢弃', () => {
  const saved = state([...tiles('123', Suit.Man)], [pong(5, Suit.Pin)], {
    discards: tiles('9', Suit.Sou), wallCount: 61, winSource: 'selfDraw',
  });
  const restored = decodeEntryState(encodeEntryState(saved), GameMode.MCR);
  assert.ok(restored);
  assert.deepEqual(keys(restored.hand), ['1m', '2m', '3m']);
  assert.deepEqual(keys(restored.discards), ['9s']);
  assert.equal(restored.wallCount, 61);
  assert.equal(restored.melds.length, 1);
  assert.equal(restored.winSource, 'selfDraw');
  // 恢复出的副露 id 不得与新增副露冲突（删除新增副露时必须保留恢复的副露）
  const added = planTileAdd(restored, { zone: 'melds', meldType: 'pong', tile: createTile(Suit.Pin, 2) });
  assert.equal(added.outcome, 'applied');
  if (added.outcome !== 'applied') return;
  assert.equal(new Set(added.state.melds.map(m => m.id)).size, 2);
  assert.equal(added.state.melds.some(m => m.id === restored.melds[0].id), true);

  // 11 张的录入中间态也要能恢复；川麻定缺与墙数一并恢复
  const partial = state([...tiles('123', Suit.Man), ...tiles('456', Suit.Pin), ...tiles('789', Suit.Sou), ...tiles('11', Suit.Zihai)]);
  assert.equal(decodeEntryState(encodeEntryState(partial), GameMode.MCR)?.hand.length, 11);
  const sichuanRestored = decodeEntryState(encodeEntryState(sichuan(tiles('123456', Suit.Man), Suit.Pin, [], { wallCount: 40 })), GameMode.Sichuan);
  assert.equal(sichuanRestored?.voidSuit, Suit.Pin);
  assert.equal(sichuanRestored?.wallCount, 40);

  const wrap = (stateValue: unknown) => JSON.stringify({ version: 1, state: stateValue });
  assert.equal(decodeEntryState(null, GameMode.MCR), null);
  assert.equal(decodeEntryState('{oops', GameMode.MCR), null);
  assert.equal(decodeEntryState('[]', GameMode.MCR), null);
  assert.equal(decodeEntryState('{"version":1,"state":{}}', GameMode.MCR), null);
  assert.equal(decodeEntryState(JSON.stringify({ version: 2, state: saved }), GameMode.MCR), null);
  assert.equal(decodeEntryState(encodeEntryState(saved), GameMode.Sichuan), null, '玩法不符时不得串用另一套牌局');
  assert.equal(decodeEntryState(wrap({ ...saved, hand: tiles('11111', Suit.Man) }), GameMode.MCR), null);
  assert.equal(decodeEntryState(wrap({ ...saved, hand: [{ id: 'x', suit: Suit.Man, value: 10 }] }), GameMode.MCR), null);
  assert.equal(decodeEntryState(wrap({ ...saved, hand: 'nope' }), GameMode.MCR), null);
  assert.equal(decodeEntryState(wrap({ ...saved, wallCount: 999 }), GameMode.MCR), null);
  assert.equal(decodeEntryState(wrap({ ...saved, voidSuit: 'x' }), GameMode.MCR), null);
  assert.equal(decodeEntryState(wrap({ ...saved, winSource: 'tianHu' }), GameMode.MCR), null, '和牌方式只接受三个合法值');
  assert.equal(decodeEntryState(wrap({ ...saved, hand: [
    { ...createTile(Suit.Man, 1), id: 'same' }, { ...createTile(Suit.Man, 2), id: 'same' },
  ] }), GameMode.MCR), null);
  assert.equal(decodeEntryState(wrap({ ...saved, melds: [
    { ...pong(1), id: 'meld-same' }, { ...pong(2), id: 'meld-same' },
  ] }), GameMode.MCR), null);

  // 和牌上下文一并往返；和牌张必须真的在暗手里，否则只丢和牌张，其余局面保留
  const context = state([...tiles('123456789', Suit.Man), ...tiles('456', Suit.Pin), ...tiles('55', Suit.Sou)], [], {
    discards: tiles('9', Suit.Sou), winSource: 'selfDraw', seatWind: 1, roundWind: 4, lastTile: true,
  });
  const winning = context.hand[context.hand.length - 1];
  assert.ok(winning);
  const contextRestored = decodeEntryState(encodeEntryState({ ...context, winningTile: winning }), GameMode.MCR);
  assert.equal(contextRestored?.winningTile?.value, winning.value);
  assert.equal(contextRestored?.seatWind, 1);
  assert.equal(contextRestored?.roundWind, 4);
  assert.equal(contextRestored?.lastTile, true);
  const stale = decodeEntryState(encodeEntryState({ ...context, winningTile: createTile(Suit.Sou, 9) }), GameMode.MCR);
  assert.equal(stale?.winningTile, null, '和牌张不在暗手里时按未记录处理');
  assert.equal(stale?.hand.length, 14);
  for (const bad of [{ seatWind: 9 }, { roundWind: 0 }, { lastTile: 'yes' }, { winningTile: { id: 'x', suit: Suit.Man, value: 10 } }]) {
    assert.equal(decodeEntryState(wrap({ ...context, ...bad }), GameMode.MCR), null, `${JSON.stringify(bad)} 必须整局丢弃`);
  }
  // 杠类型只接受明/暗/补三种
  assert.equal(decodeEntryState(wrap({ ...saved, melds: [{ ...gang(1), kongKind: 'exposed' }] }), GameMode.MCR)?.melds[0].kongKind, 'exposed');
  assert.equal(decodeEntryState(wrap({ ...saved, melds: [{ ...gang(1), kongKind: 'mixed' }] }), GameMode.MCR), null);
  assert.equal(decodeEntryState(wrap({ ...saved, melds: [{ ...pong(1), kongKind: 'exposed' }] }), GameMode.MCR), null);
});

// ============================================================
// 三、四川血战计番（P2）：指数番与封顶倍数，不回退
// ============================================================

test('川麻：清一色对对胡=3 指数番=8 倍，根在封顶前加', () => {
  const flushPungs = sichuan(tiles('33344466699977', Suit.Sou), Suit.Man);
  assert.deepEqual(validateGameState(flushPungs, 'zh'), []);
  const score = recognizeSichuanPatterns(flushPungs.hand, flushPungs.melds, 'zh');
  assert.deepEqual(score.patterns, [{ id: 'qingYiSe', exponent: 2 }, { id: 'duiDuiHu', exponent: 1 }]);
  assert.equal(score.label, '清对');
  assert.equal(score.roots, 0);
  assert.equal(score.cappedExponent, 3);
  assert.equal(score.multiplier, 8);
  const result = analyzeGame(flushPungs, 'zh');
  assert.equal(result.isWinning, true);
  assert.equal(result.suggestions[0]?.scoreText, '3 指数番 · 8 倍');
  assert.ok(!result.suggestions[0]?.patternDetails.some(d => d.includes('6番') || d.includes('64')), '清对不得再报 6 番/64 倍');

  // 杠 9m 本身算一根：3+1=4 仍到封顶，倍率随根增大
  const withRoot = sichuan([...tiles('111222333', Suit.Man), ...tiles('55', Suit.Man)], Suit.Sou, [gang(9, Suit.Man)]);
  assert.deepEqual(validateGameState(withRoot, 'zh'), []);
  const rooted = recognizeSichuanPatterns(withRoot.hand, withRoot.melds, 'zh');
  assert.deepEqual(rooted.patterns, [{ id: 'qingYiSe', exponent: 2 }, { id: 'duiDuiHu', exponent: 1 }]);
  assert.equal(rooted.roots, 1);
  assert.equal(rooted.uncappedExponent, 4);
  assert.equal(rooted.multiplier, 16);
});

test('川麻：明碰不当暗刻，带幺九要在自己的拆分里成立', () => {
  // 碰 111p、碰 999p + 暗手 123456m + 77p：两顺两刻，只有基本和
  const exposedHand = [...tiles('123456', Suit.Man), ...tiles('77', Suit.Pin)];
  const exposed = sichuan(exposedHand, Suit.Sou, [pong(1), pong(9)]);
  assert.deepEqual(validateGameState(exposed, 'zh'), []);
  const score = recognizeSichuanPatterns(exposedHand, [pong(1), pong(9)], 'zh');
  assert.deepEqual(score.patterns, [{ id: 'pingHu', exponent: 0 }]);
  assert.equal(score.multiplier, 1);
  assert.equal(analyzeGame(exposed, 'zh').suggestions[0]?.name, '成牌（基本和，参考计番）');
  // 对照：暗手两刻 + 将才是对对胡
  const tripletHand = [...tiles('555', Suit.Man), ...tiles('777', Suit.Man), ...tiles('33', Suit.Man)];
  assert.deepEqual(recognizeSichuanPatterns(tripletHand, [pong(1), pong(9)], 'zh').patterns, [{ id: 'duiDuiHu', exponent: 1 }]);
  // 副露已占的牌不得在暗手重复出现
  assert.ok(validateGameState(sichuan([...tiles('111', Suit.Pin), ...tiles('123456', Suit.Man)], Suit.Sou, [pong(1)]), 'zh').length > 0);

  // 带幺九：四副顺子与将都含幺九才成立
  const terminals = [...tiles('12378911', Suit.Man), ...tiles('123789', Suit.Pin)];
  assert.deepEqual(validateGameState(sichuan(terminals, Suit.Sou), 'zh'), []);
  const terminalsScore = recognizeSichuanPatterns(terminals, [], 'zh');
  assert.deepEqual(terminalsScore.patterns, [{ id: 'daiYaoJiu', exponent: 2 }]);
  assert.equal(analyzeGame(sichuan(terminals, Suit.Sou), 'zh').suggestions[0]?.scoreText, '2 指数番 · 4 倍');
  // 将牌 55m 不含幺九 → 只有基本和
  const middlePair = [...tiles('12378955', Suit.Man), ...tiles('123789', Suit.Pin)];
  assert.deepEqual(recognizeSichuanPatterns(middlePair, [], 'zh').patterns, [{ id: 'pingHu', exponent: 0 }]);
  // 牌面有 9 不等于能拆出带幺九
  const middleChows = [...tiles('23456799', Suit.Man), ...tiles('234567', Suit.Pin)];
  assert.equal(checkWinning(countsToArray(countTiles(middleChows)), 0, GameMode.Sichuan), true);
  assert.deepEqual(recognizeSichuanPatterns(middleChows, [], 'zh').patterns, [{ id: 'pingHu', exponent: 0 }]);
});

test('川麻七对：四张同牌按两对计、根单算，且不与别的拆分混用', () => {
  const hand = tiles('11114444777799', Suit.Sou);
  assert.deepEqual(validateGameState(sichuan(hand, Suit.Man), 'zh'), []);
  const score = recognizeSichuanPatterns(hand, [], 'zh');
  assert.deepEqual(score.patterns, [{ id: 'qingYiSe', exponent: 2 }, { id: 'qiDui', exponent: 2 }]);
  assert.equal(score.label, '清龙七对');
  assert.equal(score.roots, 3);
  assert.equal(score.uncappedExponent, 7);
  assert.equal(score.cappedExponent, 4);
  assert.equal(score.multiplier, 16);
  const plain = recognizeSichuanPatterns(tiles('11223344556677', Suit.Sou), [], 'zh');
  assert.equal(plain.label, '清七对');
  assert.equal(plain.roots, 0);
  assert.equal(plain.multiplier, 16);
  // 顺刻混合时不算七对，根仍单算
  const mixed = [...tiles('111123', Suit.Sou), ...tiles('45678999', Suit.Man)];
  assert.equal(checkWinning(countsToArray(countTiles(mixed)), 0, GameMode.Sichuan), true);
  const mixedScore = recognizeSichuanPatterns(mixed, [], 'zh');
  assert.deepEqual(mixedScore.patterns, [{ id: 'pingHu', exponent: 0 }]);
  assert.equal(mixedScore.roots, 1);

  // 11112233778899s 可拆七对也可拆 123/123/789/789/11：只能择一，不得相加
  const either = tiles('11112233778899', Suit.Sou);
  const eitherScore = recognizeSichuanPatterns(either, [], 'zh');
  assert.deepEqual(eitherScore.patterns, [{ id: 'qingYiSe', exponent: 2 }, { id: 'qiDui', exponent: 2 }]);
  assert.equal(eitherScore.roots, 1);
  assert.equal(eitherScore.uncappedExponent, 5);
  // 111222333m99911p：刻子拆分是对对胡 1，顺子拆分是带幺九 2 → 取较高者 2，不是 1+2
  const twoSplits = [...tiles('111222333', Suit.Man), ...tiles('99911', Suit.Pin)];
  const twoSplitsScore = recognizeSichuanPatterns(twoSplits, [], 'zh');
  assert.deepEqual(twoSplitsScore.patterns, [{ id: 'daiYaoJiu', exponent: 2 }]);
  assert.equal(twoSplitsScore.baseExponent, 2);
  assert.equal(twoSplitsScore.multiplier, 4);
  assert.ok(!twoSplitsScore.details.some(d => d.includes('对对胡') || d.includes('待核')));
  // 七对的七个对子全为幺九时，带幺九与七对同时成立
  const terminalPairs = [...tiles('11119999', Suit.Man), ...tiles('111199', Suit.Pin)];
  const terminalScore = recognizeSichuanPatterns(terminalPairs, [], 'zh');
  assert.deepEqual(terminalScore.patterns, [{ id: 'qiDui', exponent: 2 }, { id: 'daiYaoJiu', exponent: 2 }]);
  assert.equal(terminalScore.uncappedExponent, 7);
});

test('川麻：边界读法与封顶，未建模事件不加番', () => {
  // 四副幺九刻但将 55m 不含幺九 → 对对胡 1，不补带幺九
  const pongHand = [...tiles('11199955', Suit.Man), ...tiles('111999', Suit.Pin)];
  assert.deepEqual(validateGameState(sichuan(pongHand, Suit.Sou), 'zh'), []);
  assert.equal(checkWinning(countsToArray(countTiles(pongHand)), 0, GameMode.Sichuan), true);
  const pongScore = recognizeSichuanPatterns(pongHand, [], 'zh');
  assert.deepEqual(pongScore.patterns, [{ id: 'duiDuiHu', exponent: 1 }]);
  assert.equal(pongScore.multiplier, 2);
  // 111222333m99977p：刻子拆分是对对胡，顺子拆分无番型 → 取刻子拆分
  const mixedScore = recognizeSichuanPatterns([...tiles('111222333', Suit.Man), ...tiles('99977', Suit.Pin)], [], 'zh');
  assert.deepEqual(mixedScore.patterns, [{ id: 'duiDuiHu', exponent: 1 }]);
  // 金钩钓（四副明碰 + 单钓将）含对对胡但不双计
  const jinGou = recognizeSichuanPatterns(tiles('55', Suit.Pin), [pong(1, Suit.Man), pong(2, Suit.Man), pong(3, Suit.Man), pong(9)], 'zh');
  assert.deepEqual(jinGou.patterns, [{ id: 'jinGouDiao', exponent: 2 }]);
  assert.equal(jinGou.multiplier, 4);
  // 七对与对对胡互斥
  const qiDuiScore = recognizeSichuanPatterns(tiles('11114444777799', Suit.Sou), [], 'zh');
  assert.ok(qiDuiScore.patterns.some(hit => hit.id === 'qiDui'));
  assert.ok(!qiDuiScore.patterns.some(hit => hit.id === 'duiDuiHu'));

  // 清一色 2 + 带幺九 2 + 根 ×2 = 6 → 封顶 4 = 16 倍（不是 2^6 = 64）
  const cappedHand = tiles('11112377889999', Suit.Sou);
  assert.deepEqual(validateGameState(sichuan(cappedHand, Suit.Man), 'zh'), []);
  const capped = recognizeSichuanPatterns(cappedHand, [], 'zh');
  assert.deepEqual(capped.patterns, [{ id: 'qingYiSe', exponent: 2 }, { id: 'daiYaoJiu', exponent: 2 }]);
  assert.equal(capped.roots, 2);
  assert.equal(capped.uncappedExponent, 6);
  assert.equal(capped.cappedExponent, 4);
  assert.equal(capped.multiplier, 16);
  assert.equal(capped.ruleId, 'hi8-blood-battle');
  assert.equal(capped.ruleSource, 'https://hi8.com/g/sichuanmajiang');
  assert.equal(capped.uncappedExponent, capped.patterns.reduce((sum, p) => sum + p.exponent, 0) + capped.roots);
  assert.deepEqual(capped.pendingContext, TEXT.zh.pendingEvents);
  // 四川同一 Hi8 口径：普通自摸不是额外番；明确特殊事件+1指数番，再封顶。
  const ordinary = recognizeSichuanPatterns(pongHand, [], 'zh', { winSource: 'selfDraw', winEvent: 'ordinary' });
  const lastDraw = recognizeSichuanPatterns(pongHand, [], 'zh', { winSource: 'selfDraw', winEvent: 'lastDraw' });
  const lastDiscard = recognizeSichuanPatterns(pongHand, [], 'zh', { winSource: 'claim', winEvent: 'lastDiscard' });
  const kongDiscard = recognizeSichuanPatterns(pongHand, [], 'zh', { winSource: 'claim', winEvent: 'kongDiscard' });
  const robbing = recognizeSichuanPatterns(pongHand, [], 'zh', { winSource: 'claim', winEvent: 'robbingKong' });
  assert.equal(ordinary.multiplier, 2);
  for (const score of [lastDraw, lastDiscard, kongDiscard, robbing]) {
    assert.equal(score.eventExponent, 1);
    assert.equal(score.multiplier, 4);
  }
  assert.equal(recognizeSichuanPatterns(pongHand, [], 'zh', { winSource: 'claim', winEvent: 'lastDraw' }).eventExponent, 0);
  assert.equal(recognizeSichuanPatterns(pongHand, [], 'zh', { winSource: 'selfDraw', winEvent: 'kongBloom' }).eventExponent, 0);
  // 海底事件必须有「最后一张」这个事实：牌墙还有牌时不加事件番，牌墙见底才加。
  const lastDrawWallLeft = recognizeSichuanPatterns(pongHand, [], 'zh', { winSource: 'selfDraw', winEvent: 'lastDraw', wallCount: 50 });
  assert.equal(lastDrawWallLeft.eventExponent, 0);
  assert.equal(lastDrawWallLeft.cappedExponent, 1);
  assert.ok(lastDrawWallLeft.details.some(d => d.includes('不是最后一张')));
  assert.equal(recognizeSichuanPatterns(pongHand, [], 'zh', { winSource: 'selfDraw', winEvent: 'lastDraw', wallCount: 1 }).eventExponent, 1);
  assert.equal(recognizeSichuanPatterns(pongHand, [], 'zh', { winSource: 'claim', winEvent: 'lastDiscard', wallCount: 0 }).eventExponent, 1);
  const wallLeftState = sichuan(pongHand, Suit.Sou, [], { winSource: 'selfDraw', sichuanWinEvent: 'lastDraw', wallCount: 50 });
  assert.equal(analyzeGame(wallLeftState, 'zh').suggestions[0]?.scoreText, '1 指数番 · 2 倍');
  const wallLastState = sichuan(pongHand, Suit.Sou, [], { winSource: 'selfDraw', sichuanWinEvent: 'lastDraw', wallCount: 1 });
  assert.equal(analyzeGame(wallLastState, 'zh').suggestions[0]?.scoreText, '2 指数番 · 4 倍');
  const withOwnKong = recognizeSichuanPatterns(
    [...tiles('11122233355', Suit.Man)], [gang(9, Suit.Man)], 'zh',
    { winSource: 'selfDraw', winEvent: 'kongBloom' },
  );
  assert.equal(withOwnKong.eventExponent, 1);
  assert.equal(withOwnKong.cappedExponent, 4);
  const ownKongState = sichuan([...tiles('11122233355', Suit.Man)], Suit.Sou,
    [gang(9, Suit.Man)], { winSource: 'selfDraw', sichuanWinEvent: 'kongBloom' });
  assert.equal(withConsistentContext({ ...ownKongState, melds: [] }).sichuanWinEvent, null);
  const eventState = sichuan(pongHand, Suit.Sou, [], { winSource: 'claim', sichuanWinEvent: 'robbingKong' });
  assert.deepEqual(validateGameState(eventState, 'zh'), []);
  assert.equal(decodeEntryState(encodeEntryState(eventState), GameMode.Sichuan)?.sichuanWinEvent, 'robbingKong');
  assert.equal(analyzeGame(eventState, 'zh').suggestions[0]?.scoreText, '2 指数番 · 4 倍');
  // 番型明细不泄露缺失上下文或结算诊断；内部限制仍保留。
  for (const lang of ['zh', 'en'] as const) {
    const details = analyzeGame(eventState, lang).suggestions[0]?.patternDetails ?? [];
    assert.ok(details.includes(lang === 'zh' ? '点炮' : 'Claim'));
    assert.ok(!details.some(d => /未记录|未结算|还需要|unknown|excluded|would need/i.test(d)));
    assert.ok(recognizeSichuanPatterns(pongHand, [], lang, { winSource: 'claim', winEvent: 'robbingKong' }).pendingContext);
  }
  assert.ok(validateGameState({ ...eventState, winSource: 'selfDraw' }, 'zh').length > 0);
  assert.ok(validateGameState({ ...eventState, sichuanWinEvent: 'kongBloom' }, 'zh').length > 0);
  // 国标路径不受影响：仍按番数显示，不出现指数番文本
  const mcr = analyzeGame(state([...tiles('111123', Suit.Sou), ...tiles('45678999', Suit.Man)]), 'zh');
  assert.equal(mcr.isWinning, true);
  assert.equal(mcr.suggestions[0]?.scoreText, undefined);
});

test('川麻建议：只报缺牌与番型，不给臆造概率', () => {
  const unfinished = sichuan([...tiles('11223344', Suit.Man), ...tiles('12345', Suit.Pin)], Suit.Sou);
  assert.deepEqual(validateGameState(unfinished, 'zh'), []);
  const result = analyzeGame(unfinished, 'zh');
  assert.equal(result.isWinning, false);
  assert.ok(result.suggestions.length > 0);
  for (const suggestion of result.suggestions) {
    assert.equal(suggestion.probability, 0);
    assert.ok(suggestion.scoreText?.includes('指数番'), suggestion.name);
    assert.ok(!suggestion.patternDetails.some(d => d.includes('%') || d.includes('64')));
  }
  const flowerPig = analyzeGame(sichuan(tiles('33344466699977', Suit.Sou), Suit.Sou), 'zh');
  assert.equal(flowerPig.isWinning, false);
  assert.equal(flowerPig.suggestions[0]?.name, '花猪');
  assert.equal(flowerPig.suggestions[0]?.probability, 0);
  assert.equal(flowerPig.suggestions[0]?.scoreText, '无法和牌');
});

// ============================================================
// 四、国标：结构成牌、8 番起和与和牌来源
// ============================================================

test('定缺未清或三门花色时川麻不能和牌', () => {
  const hand = [...tiles('123789', Suit.Man), ...tiles('12355', Suit.Pin), ...tiles('123', Suit.Sou)];
  assert.deepEqual(validateGameState(sichuan(hand, Suit.Sou), 'zh'), []);
  assert.equal(checkWinning(countsToArray(countTiles(hand)), 0, GameMode.Sichuan), true);
  const threeSuits = analyzeGame(sichuan(hand, Suit.Sou), 'zh');
  assert.equal(threeSuits.isWinning, false);
  assert.ok(threeSuits.warnings.some(w => w.includes('定缺')));
  const noVoid = analyzeGame(sichuan(tiles('33344466699977', Suit.Sou), null), 'zh');
  assert.equal(noVoid.isWinning, false);
  assert.ok(noVoid.warnings.some(w => w.includes('定缺')));
});

test('国标：结构成牌与 8 番起和分开，空输入不得声明起和', () => {
  for (const hand of [[], tiles('2', Suit.Sou)]) {
    const result = calculateMCRTotalFan(hand, []);
    assert.equal(result.totalFan, 0);
    assert.equal(result.isValid, false);
    assert.equal(result.structuralWin, false);
  }
  // 明吃234m/345m/567p + 暗手789s55m：非门清，且没有三色三步高，已知番不足8。
  const hand = [...tiles('789', Suit.Sou), ...tiles('55', Suit.Man)];
  const melds = [chi('234', Suit.Man), chi('345', Suit.Man), chi('567', Suit.Pin)];
  assert.deepEqual(validateGameState(state(hand, melds), 'zh'), []);
  assert.equal(checkWinning(countsToArray(countTiles(hand)), melds.length), true);
  const api = calculateMCRTotalFan(hand, melds);
  assert.equal(api.structuralWin, true);
  assert.ok(api.totalFan < 8);
  assert.equal(api.isValid, false);
  const result = analyzeGame(state(hand, melds), 'zh');
  assert.equal(result.isWinning, true);
  assert.equal(result.isReady, false);

  // 无番和8：明吃789m + 234m 345p 678s 中中，点和 4m（两面听）。
  // 除花牌外确实没有任何番种时才能计；来源未记录时可能还有自摸/门前清，不能判定无番。
  const noFanHand = [...tiles('234', Suit.Man), ...tiles('345', Suit.Pin), ...tiles('678', Suit.Sou), ...tiles('77', Suit.Zihai)];
  const noFanMelds = [chi('789', Suit.Man)];
  const full = { winningTile: createTile(Suit.Man, 4), seatWind: 1 as const, roundWind: 1 as const, lastTile: false, afterKong: false };
  const noFan = calculateMCRTotalFan(noFanHand, noFanMelds, 'claim', full);
  assert.deepEqual(noFan.patterns.map(p => p.id), ['wuFanHu']);
  assert.equal(noFan.confirmedFan, 8);
  assert.equal(noFan.eligibility, 'met');
  const incompleteContext = calculateMCRTotalFan(noFanHand, noFanMelds, 'claim', { ...full, winningTile: null });
  assert.ok(!incompleteContext.patterns.some(p => p.id === 'wuFanHu'));
  assert.equal(incompleteContext.isValid, false);
  const noFanUnknown = calculateMCRTotalFan(noFanHand, noFanMelds, 'unknown', full);
  assert.equal(noFanUnknown.patterns.some(p => p.id === 'wuFanHu'), false);
  assert.equal(noFanUnknown.confirmedFan, 0);
  assert.equal(noFanUnknown.eligibility, 'unverified');
  // 自摸本身是番种，同一手牌不能既是自摸又是无番和
  const noFanDraw = calculateMCRTotalFan(noFanHand, noFanMelds, 'selfDraw', full);
  assert.equal(noFanDraw.patterns.some(p => p.id === 'wuFanHu'), false);
  assert.equal(noFanDraw.confirmedFan, 1);
});

test('国标：和牌来源未记录时不计 不求人/门前清/自摸', () => {
  // 234m/345m/567p/456s/55m：还成立 345m/456s/567p 三色三步高6，
  // 本测试只确认自摸/点和分别额外计4/2，不能锁定旧错误总番。
  const hand = [...tiles('234', Suit.Man), ...tiles('345', Suit.Man), ...tiles('567', Suit.Pin), ...tiles('456', Suit.Sou), ...tiles('55', Suit.Man)];
  assert.equal(checkWinning(countsToArray(countTiles(hand)), 0), true);
  const unknown = calculateMCRTotalFan(hand, []);
  assert.ok(unknown.patterns.some(p => p.id === 'sanSeSanBuGao'));
  assert.equal(unknown.eligibility, 'met');
  assert.equal(unknown.isValid, true);
  assert.equal(unknown.maxPossibleFan, unknown.confirmedFan + 4);
  assert.ok(unknown.missingContext.includes('winSource'));
  assert.deepEqual(patternCounts(hand, [], 'unknown').buQiuRen, undefined);
  assert.deepEqual(patternCounts(hand, [], 'unknown').menQianQing, undefined);
  assert.deepEqual(patternCounts(hand, [], 'unknown').ziMo, undefined);

  const selfDraw = calculateMCRTotalFan(hand, [], 'selfDraw');
  assert.equal(selfDraw.confirmedFan, unknown.confirmedFan + 4);
  assert.equal(selfDraw.eligibility, 'met');
  assert.equal(selfDraw.isValid, true);
  assert.equal(patternCounts(hand, [], 'selfDraw').buQiuRen, 1);
  assert.equal(patternCounts(hand, [], 'selfDraw').ziMo, 1);
  assert.equal(patternCounts(hand, [], 'selfDraw').menQianQing, undefined);

  const claim = calculateMCRTotalFan(hand, [], 'claim');
  assert.equal(claim.confirmedFan, unknown.confirmedFan + 2);
  assert.equal(claim.eligibility, 'met');
  assert.equal(patternCounts(hand, [], 'claim').menQianQing, 1);
  assert.equal(patternCounts(hand, [], 'claim').buQiuRen, undefined);

  // 有副露时同样只在记录来源后计自摸
  const melds = [pong(1), pong(2), pong(3), pong(4)];
  const openHand = [...tiles('11', Suit.Man)];
  assert.equal(checkWinning(countsToArray(countTiles(openHand)), melds.length), true);
  assert.equal(patternCounts(openHand, melds, 'unknown').ziMo, undefined);
  assert.equal(patternCounts(openHand, melds, 'selfDraw').ziMo, 1);
  assert.equal(patternCounts(openHand, melds, 'selfDraw').buQiuRen, undefined);
});

test('国标：事件上下文缺失时只报「仍缺什么」，可确认番不足 8 即不足', () => {
  // 123m456m789p234s55z：连六 1 番；自摸最多 5 番，点和最多 3 番，都不足 8
  const hand = [...tiles('123', Suit.Man), ...tiles('456', Suit.Man), ...tiles('789', Suit.Pin), ...tiles('234', Suit.Sou), ...tiles('55', Suit.Zihai)];
  const unknown = calculateMCRTotalFan(hand, []);
  assert.equal(unknown.confirmedFan, 1);
  assert.equal(unknown.maxPossibleFan, 5);
  assert.equal(unknown.eligibility, 'unverified');
  assert.deepEqual(unknown.missingContext, ['winSource', 'winningTile', 'lastTile', 'afterKong', 'seatWind']);
  const result = analyzeGame(state(hand), 'zh');
  assert.equal(result.isWinning, true);
  const details = result.suggestions[0]?.patternDetails.join('\n') ?? '';
  assert.ok(details.includes('8 番起和待核'));
  assert.ok(details.includes('和牌张'));
  assert.ok(result.warnings.some(w => w.includes('和牌来源未知')));
  // 仍有未记录事实时界面标「待核」
  assert.equal(result.contextPending, true);

  // 记录全部上下文后不再有「待核」，不足 8 番才敢判 unmet
  const full = calculateMCRTotalFan(hand, [], 'selfDraw', {
    winningTile: hand[hand.length - 1], seatWind: 1, roundWind: 1, lastTile: false, afterKong: false,
  });
  assert.deepEqual(full.missingContext, []);
  assert.equal(full.eligibility, 'unmet');
  // 普通和牌（杠后=否）+ 全部上下文：不再待核，标参考计番
  const recorded = analyzeGame(state(hand, [], {
    winSource: 'selfDraw', winningTile: hand[hand.length - 1], seatWind: 1, roundWind: 1, lastTile: false, afterKong: false,
  }), 'zh');
  assert.equal(recorded.contextPending, false);
  assert.ok((recorded.suggestions[0]?.patternDetails.join('\n') ?? '').includes('不足 8 番起和'));
});

// ============================================================
// 五、国标：特殊结构（不可回退）
// ============================================================

test('国标特殊结构：七星不靠/全不靠/组合龙都能成牌', () => {
  // 七星不靠：七种字牌 + 三种花色各一张
  const sevenStars = [...tiles('147', Suit.Man), ...tiles('258', Suit.Pin), createTile(Suit.Sou, 3), ...tiles('1234567', Suit.Zihai)];
  assert.equal(sevenStars.length, 14);
  assert.equal(checkWinning(countsToArray(countTiles(sevenStars)), 0), true);
  const sevenStarsApi = calculateMCRTotalFan(sevenStars, []);
  assert.equal(sevenStarsApi.totalFan, 24);
  assert.deepEqual(sevenStarsApi.patterns.map(p => p.id), ['qiXingBuKao']);
  assert.equal(sevenStarsApi.isValid, true);
  // 特殊结构已听牌时必须报0向听，不能用标准型公式报6向听。
  const sevenStarsReady = sevenStars.filter(t => !(t.suit === Suit.Zihai && t.value === 7));
  assert.equal(calculateShanten(sevenStarsReady, [], GameMode.MCR), 0);
  assert.ok(calculateWaitingTiles(sevenStarsReady, [], GameMode.MCR).some(t => t.suit === Suit.Zihai && t.value === 7));

  // 全不靠 + 组合龙：12 + 12 = 24（组合龙声明另计的组合龙；全不靠不计五门齐）
  const lesser = [...tiles('147', Suit.Man), ...tiles('258', Suit.Pin), ...tiles('369', Suit.Sou), ...tiles('12345', Suit.Zihai)];
  assert.equal(checkWinning(countsToArray(countTiles(lesser)), 0), true);
  const lesserApi = calculateMCRTotalFan(lesser, []);
  const lesserIds = lesserApi.patterns.map(p => p.id);
  assert.ok(lesserIds.includes('quanBuKao'));
  assert.ok(lesserIds.includes('zuHeLong'));
  assert.ok(!lesserIds.includes('qiXingBuKao'));
  assert.ok(!lesserIds.includes('quanDaiYao'));
  assert.equal(lesserApi.totalFan, 24);
  assert.equal(calculateShanten(lesser.filter(t => !(t.suit === Suit.Zihai && t.value === 5)), [], GameMode.MCR), 0);

  // 组合龙 + 111m 刻子、22p 作将。未记录来源与和牌张，可确认四归一、幺九刻与无字。
  const knitted = [...tiles('147', Suit.Man), ...tiles('258', Suit.Pin), ...tiles('369', Suit.Sou), ...tiles('111', Suit.Man), ...tiles('22', Suit.Pin)];
  assert.equal(checkWinning(countsToArray(countTiles(knitted)), 0), true);
  const knittedApi = calculateMCRTotalFan(knitted, []);
  assert.deepEqual(knittedApi.patterns.map(p => p.id).sort(), ['siGuiYi', 'wuZi', 'yaoJiuKe', 'zuHeLong']);
  assert.equal(knittedApi.totalFan, 16);
  // 组合龙作为合法结构，去掉一张后也应识别为听牌。
  const knittedReady = knitted.filter((t, i) => i !== knitted.length - 1);
  assert.equal(calculateShanten(knittedReady, [], GameMode.MCR), 0);

  // 特殊结构同样不计不求人，但自摸仍照记；未知来源时两者都不计
  const draw = calculateMCRTotalFan(sevenStars, [], 'selfDraw');
  const claim = calculateMCRTotalFan(sevenStars, [], 'claim');
  assert.equal(draw.totalFan, claim.totalFan + 1);
  assert.equal(draw.patterns.find(p => p.id === 'ziMo')?.fan, 1);
  assert.equal(draw.patterns.some(p => p.id === 'buQiuRen'), false);
  assert.equal(claim.patterns.some(p => p.id === 'menQianQing'), false);

  // 全部由组合龙的三组牌构成（9 张）+ 一副暗刻 + 将
  const openKnitted = [...tiles('147', Suit.Man), ...tiles('258', Suit.Pin), ...tiles('369', Suit.Sou), ...tiles('111', Suit.Man), ...tiles('22', Suit.Pin)];
  assert.equal(checkWinning(countsToArray(countTiles(openKnitted)), 0), true);

  // 超过一步的特殊型距离也要按固定牌张数算，不能退回常规向听近似。
  // 不靠差一张：147m 258p 3s + 五种字牌，再补一种字牌即可听牌。
  const knittedOneAway = [...tiles('147', Suit.Man), ...tiles('258', Suit.Pin), createTile(Suit.Sou, 3), ...tiles('12345', Suit.Zihai), createTile(Suit.Zihai, 1)];
  assert.equal(calculateShanten(knittedOneAway, [], GameMode.MCR), 1);
  // 组合龙差一张：九张龙 + 55z 将 + 单张 2m，摸 2m 的刻子位仍差两张（换掉 8p 后听牌）
  const knittedTwoAway = [...tiles('147', Suit.Man), ...tiles('258', Suit.Pin), ...tiles('369', Suit.Sou), ...tiles('55', Suit.Zihai), createTile(Suit.Man, 2), createTile(Suit.Pin, 8)];
  assert.equal(calculateShanten(knittedTwoAway, [], GameMode.MCR), 1);
  const starsReady = [...tiles('147', Suit.Man), ...tiles('258', Suit.Pin), createTile(Suit.Sou, 3), ...tiles('123456', Suit.Zihai)];
  assert.equal(calculateShanten([...starsReady, createTile(Suit.Zihai, 1)], []), 0); // 14张先弃重张仍是听牌
  assert.equal(calculateShanten(starsReady.slice(0, -1), []), 1); // 12张尚缺两次补张
  const dragonReady = [...tiles('147111', Suit.Man), ...tiles('2582', Suit.Pin), ...tiles('369', Suit.Sou)];
  assert.equal(calculateShanten([...dragonReady, createTile(Suit.Pin, 8)], []), 0);
  // 常规 13 张牌不受特殊型公式影响
  assert.equal(calculateShanten([...tiles('123456789', Suit.Man), ...tiles('123', Suit.Pin), ...tiles('5', Suit.Sou)], [], GameMode.MCR), 0);
});

test('国标特殊结构：重复牌、缺张、错位与带副露的假结构都被拒', () => {
  const nine = [...tiles('147', Suit.Man), ...tiles('258', Suit.Pin), ...tiles('369', Suit.Sou)];
  // 正常九张 + 一副面子 + 将
  assert.equal(checkWinning(countsToArray(countTiles([...nine, ...tiles('111', Suit.Man), ...tiles('22', Suit.Pin)])), 0), true);
  // 重复牌：两种花色取到同一张
  assert.equal(checkWinning(countsToArray(countTiles([...tiles('147', Suit.Man), ...tiles('147', Suit.Pin), ...tiles('369', Suit.Sou), ...tiles('111', Suit.Man), ...tiles('22', Suit.Pin)])), 0), false);
  // 错位：不是 1/4/7 的排列
  assert.equal(checkWinning(countsToArray(countTiles([...tiles('123', Suit.Man), ...tiles('258', Suit.Pin), ...tiles('369', Suit.Sou), ...tiles('111', Suit.Man), ...tiles('22', Suit.Pin)])), 0), false);
  // 张数不足
  assert.equal(checkWinning(countsToArray(countTiles([...nine, ...tiles('11', Suit.Man)])), 0), false);
  // 组合龙的九张不能来自副露（副露只补面子）
  assert.equal(
    checkWinning(countsToArray(countTiles([...tiles('147', Suit.Man), ...tiles('258', Suit.Pin), ...tiles('22', Suit.Pin)])), 2),
    false,
  );
});

// ============================================================
// 六、国标番种：同一合法拆分内计番
// ============================================================

test('全带幺要求每副面子和将牌都含幺九或字牌，且在同一拆分内成立', () => {
  // 123789m + 111p + 999s + 11z：全带幺4 + 双暗刻2 + 幺九刻2 + 老少副1 = 9
  const outside = [...tiles('123789', Suit.Man), ...tiles('111', Suit.Pin), ...tiles('999', Suit.Sou), ...tiles('11', Suit.Zihai)];
  assert.equal(checkWinning(countsToArray(countTiles(outside)), 0), true);
  const api = calculateMCRTotalFan(outside, [], 'unknown', { winningTile: outside[0] });
  assert.ok(mcrPatternIds(outside).includes('quanDaiYao'));
  assert.equal(api.totalFan, 9);

  // 123m234p345s678s99s 没有全带幺：平和2 + 连六1 + 三色三步高6 = 9，本身确实达到 8 番
  const allChows = [...tiles('123', Suit.Man), ...tiles('234', Suit.Pin), ...tiles('345', Suit.Sou), ...tiles('678', Suit.Sou), ...tiles('99', Suit.Sou)];
  const allChowsIds = mcrPatternIds(allChows);
  assert.ok(!allChowsIds.includes('quanDaiYao'));
  assert.ok(allChowsIds.includes('pingHu'));
  assert.ok(allChowsIds.includes('sanSeSanBuGao'));
  assert.ok(allChowsIds.includes('lianLiu'));
  assert.equal(calculateMCRTotalFan(allChows, []).totalFan, 9);

  // 无副露的暗手也不能凭「牌面里出现过幺九」判全带幺
  const noTerminalPair = [...tiles('12378955', Suit.Man), ...tiles('123789', Suit.Pin)];
  assert.ok(!mcrPatternIds(noTerminalPair).includes('quanDaiYao'));
});

test('平和与清龙都在同一合法拆分内判定', () => {
  // 平和：四副顺子 + 序数将；连六 1 番另计
  const allChows = [...tiles('123', Suit.Man), ...tiles('456', Suit.Man), ...tiles('789', Suit.Pin), ...tiles('234', Suit.Sou), ...tiles('55', Suit.Sou)];
  const allChowsIds = mcrPatternIds(allChows);
  assert.ok(allChowsIds.includes('pingHu'));
  assert.ok(!allChowsIds.includes('quanDaiYao'));
  assert.equal(calculateMCRTotalFan(allChows, []).totalFan, 3);

  // 字牌将不算平和；牌面含字牌也不计无字
  const honorPair = [...tiles('123', Suit.Man), ...tiles('456', Suit.Man), ...tiles('789', Suit.Pin), ...tiles('234', Suit.Sou), ...tiles('55', Suit.Zihai)];
  const honorIds = mcrPatternIds(honorPair);
  assert.ok(!honorIds.includes('pingHu'));
  assert.ok(!honorIds.includes('wuZi'));
  assert.equal(calculateMCRTotalFan(honorPair, []).totalFan, 1);

  // 有刻子就不算平和
  const pongHand = [...tiles('123', Suit.Man), ...tiles('456', Suit.Man), ...tiles('789', Suit.Pin), ...tiles('234', Suit.Sou), ...tiles('555', Suit.Man)];
  assert.ok(!mcrPatternIds(pongHand).includes('pingHu'));

  // 清龙：同花色 123/456/789；喜相逢、缺一门另计，连六/老少副/无字不再计
  const pureStraight = [...tiles('123456789', Suit.Man), ...tiles('12355', Suit.Pin)];
  const straightIds = mcrPatternIds(pureStraight);
  assert.ok(straightIds.includes('qingLong'));
  assert.ok(straightIds.includes('xiXiangFeng'));
  assert.ok(straightIds.includes('queYiMen'));
  assert.ok(!straightIds.includes('lianLiu'));
  assert.ok(!straightIds.includes('laoShaoFu'));
  assert.ok(!straightIds.includes('wuZi'));
  assert.equal(calculateMCRTotalFan(pureStraight, []).totalFan, 20);
});

test('明碰不当暗刻：碰碰和与暗刻番只看暗手', () => {
  // 碰 111p、碰 999p + 暗手 123456m + 77p：两顺两刻，不是碰碰和，也没有双暗刻
  const hand = [...tiles('123456', Suit.Man), ...tiles('77', Suit.Pin)];
  const counts = patternCounts(hand, [pong(1), pong(9)]);
  assert.equal(counts.pengPengHu ?? 0, 0);
  assert.equal(counts.shuangAnKe ?? 0, 0);
  assert.equal(counts.yaoJiuKe ?? 0, 2); // 明碰也算幺九刻，但不算暗刻

  // 三风刻需要三副风刻；只有两副风碰时，第三种风作将不算
  const winds = [...tiles('123456', Suit.Man), ...tiles('33', Suit.Zihai)];
  const windMelds = [pong(1, Suit.Zihai), pong(2, Suit.Zihai)];
  assert.deepEqual(validateGameState(state(winds, windMelds), 'zh'), []);
  assert.equal(checkWinning(countsToArray(countTiles(winds)), windMelds.length), true);
  const windCounts = patternCounts(winds, windMelds);
  assert.equal(windCounts.sanFengKe ?? 0, 0);
  assert.equal(windCounts.shuangAnKe ?? 0, 0);
  assert.equal(windCounts.hunYiSe ?? 0, 1);
  assert.equal(mcrFan(winds, windMelds), 9); // 混一色6 + 幺九刻2 + 连六1
});

test('杠：记录杠类型后才计明暗杠；不把杠算成四归一；七对保留四张同牌', () => {
  // 123456m + 55s + 杠1p + 杠2p：不推断明杠/暗杠/双杠，杠也不算四归一
  const hand = [...tiles('123456', Suit.Man), ...tiles('55', Suit.Sou)];
  const melds = [gang(1), gang(2)];
  assert.deepEqual(validateGameState(state(hand, melds), 'zh'), []);
  const counts = patternCounts(hand, melds);
  for (const id of ['mingGang', 'anGang', 'shuangMingGang', 'shuangAnGang', 'mingAnGang', 'siGuiYi', 'pengPengHu', 'shuangAnKe']) {
    assert.equal(counts[id] ?? 0, 0, `${id} 不得由未记录的杠类型推出`);
  }
  assert.equal(counts.yaoJiuKe, 1);
  assert.equal(mcrFan(hand, melds), 3); // 幺九刻1 + 连六1 + 无字1

  // 记录后按真实类型计：双明杠4 / 明暗杠5 / 双暗杠6，且不重复算单杠
  assert.equal(mcrFan(hand, [gang(1, Suit.Pin, 'exposed'), gang(2, Suit.Pin, 'exposed')]), 7);
  assert.equal(patternCounts(hand, [gang(1, Suit.Pin, 'exposed'), gang(2, Suit.Pin, 'exposed')]).shuangMingGang, 1);
  assert.equal(mcrFan(hand, [gang(1, Suit.Pin, 'concealed'), gang(2, Suit.Pin, 'added')]), 8);
  assert.equal(patternCounts(hand, [gang(1, Suit.Pin, 'concealed'), gang(2, Suit.Pin, 'added')]).mingAnGang, 1);
  assert.equal(mcrFan(hand, [gang(1, Suit.Pin, 'concealed'), gang(2, Suit.Pin, 'concealed')]), 11); // 双暗杠6 + 双暗刻2 + 原有3番
  // 只记录了一半时，未记录的那副不算单杠人数
  assert.equal(patternCounts(hand, [gang(1, Suit.Pin, 'exposed'), gang(2)]).mingGang, 1);
  assert.equal(patternCounts(hand, [gang(1, Suit.Pin, 'exposed'), gang(2)]).shuangMingGang, undefined);

  // 七对：四张同牌分作两对，仍计四归一（不属于杠）
  const qiDui = [...tiles('1111223344', Suit.Man), ...tiles('5566', Suit.Pin)];
  assert.equal(checkWinning(countsToArray(countTiles(qiDui)), 0), true);
  const qiDuiApi = calculateMCRTotalFan(qiDui, []);
  assert.ok(qiDuiApi.patterns.some(p => p.id === 'qiDui'));
  assert.equal(qiDuiApi.patterns.find(p => p.id === 'siGuiYi')?.count, 1);
  assert.equal(qiDuiApi.totalFan, 28); // 七对24 + 四归一2 + 无字1 + 缺一门1

  // 七对的牌面全为偶数 ≠ 全双刻；真四副偶数刻子才计全双刻。
  const evenPairs = [...tiles('22224444', Suit.Man), ...tiles('666688', Suit.Pin)];
  assert.equal(checkWinning(countsToArray(countTiles(evenPairs)), 0), true);
  assert.ok(!mcrPatternIds(evenPairs).includes('quanShuangKe'));
  const evenPungs = [...tiles('222444', Suit.Man), ...tiles('66622', Suit.Pin), ...tiles('888', Suit.Sou)];
  assert.equal(checkWinning(countsToArray(countTiles(evenPungs)), 0), true);
  assert.ok(mcrPatternIds(evenPungs).includes('quanShuangKe'));
});

test('高价值番种：大三元与三色三同顺都要识别且不重复计低番', () => {
  // 555666777z + 12355m：大三元88 + 混一色6 + 三暗刻16 + 幺九刻3 = 113，箭刻不再另计
  const bigThree = [...tiles('555666777', Suit.Zihai), ...tiles('12355', Suit.Man)];
  const bigIds = mcrPatternIds(bigThree);
  assert.ok(bigIds.includes('daSanYuan'));
  assert.ok(!bigIds.includes('jianKe'));
  assert.ok(!bigIds.includes('shuangJianKe'));
  assert.ok(!bigIds.includes('xiaoSanYuan'));
  assert.equal(calculateMCRTotalFan(bigThree, [], 'unknown', { winningTile: bigThree[9] }).totalFan, 113);

  // 234m234p234s + 567m + 55s：三色三同顺8 + 断幺2 + 平和2 + 连六1 = 13，合法达到起和线
  const tripleChow = [...tiles('234', Suit.Man), ...tiles('234', Suit.Pin), ...tiles('234', Suit.Sou), ...tiles('567', Suit.Man), ...tiles('55', Suit.Sou)];
  const tripleApi = calculateMCRTotalFan(tripleChow, []);
  assert.ok(tripleApi.patterns.some(p => p.id === 'sanSeSanTongShun'));
  assert.equal(tripleApi.totalFan, 13);
  assert.equal(tripleApi.isValid, true);

  // 三色三步高与三色三节高的起点不必是 1。
  const shiftedChows = [...tiles('234789', Suit.Man), ...tiles('34555', Suit.Pin), ...tiles('456', Suit.Sou)];
  assert.ok(mcrPatternIds(shiftedChows).includes('sanSeSanBuGao'));
  const shiftedPungs = [...tiles('222555', Suit.Man), ...tiles('33366', Suit.Pin), ...tiles('444', Suit.Sou)];
  assert.ok(mcrPatternIds(shiftedPungs).includes('sanSeSanJieGao'));
});

test('全求人：明杠也算求人，暗杠或未记录杠类型不算', () => {
  const pair = [...tiles('55', Suit.Sou)];
  const claimedPongs = [pong(1, Suit.Man), pong(2, Suit.Man), pong(3, Suit.Pin)];
  // 明杠 + 3 副明碰 + 点和：全求人 6 + 碰碰和 6 + 幺九刻/明杠等，可确认达到 8 番
  const withExposedKong = calculateMCRTotalFan(pair, [...claimedPongs, gang(9, Suit.Sou, 'exposed')], 'claim', {});
  assert.ok(withExposedKong.patterns.some(p => p.id === 'quanQiuRen'), '明杠应计入全求人');
  // 自摸不算求人；暗杠是自摸成刻，也不算；杠类型未记录时不确认明暗，宁漏不虚加。
  assert.ok(!calculateMCRTotalFan(pair, [...claimedPongs, gang(9, Suit.Sou, 'exposed')], 'selfDraw', {})
    .patterns.some(p => p.id === 'quanQiuRen'));
  assert.ok(!calculateMCRTotalFan(pair, [...claimedPongs, gang(9, Suit.Sou, 'concealed')], 'claim', {})
    .patterns.some(p => p.id === 'quanQiuRen'));
  assert.ok(!calculateMCRTotalFan(pair, [...claimedPongs, gang(9, Suit.Sou)], 'claim', {})
    .patterns.some(p => p.id === 'quanQiuRen'));
});

test('高番不计规则：清幺九/字一色/绿一色/双箭刻按参考口径过滤', () => {
  // 和牌张为将，清幺九 64 + 四暗刻 64 + 单钓将 1，全带幺/碰碰和/幺九刻/无字不再计
  const allTerminals = [...tiles('111999', Suit.Man), ...tiles('111999', Suit.Pin), ...tiles('11', Suit.Sou)];
  const terminalsApi = calculateMCRTotalFan(allTerminals, [], 'unknown', { winningTile: allTerminals.at(-1) });
  assert.ok(terminalsApi.patterns.some(p => p.id === 'danDiaoJiang'));
  assert.equal(terminalsApi.totalFan, 129);
  for (const id of ['quanDaiYao', 'pengPengHu', 'yaoJiuKe', 'wuZi']) {
    assert.ok(!terminalsApi.patterns.some(p => p.id === id), `清幺九不得再计 ${id}`);
  }

  // 字一色 64 + 三风刻 12 + 箭刻 2 = 78（混幺九/碰碰和/全带幺/幺九刻/缺一门不计）
  const allHonors = [...tiles('66', Suit.Zihai)];
  const honorMelds = [pong(1, Suit.Zihai), pong(2, Suit.Zihai), pong(3, Suit.Zihai), pong(5, Suit.Zihai)];
  assert.equal(mcrFan(allHonors, honorMelds), 78);

  // 绿一色不计混一色与缺一门，但仍计清一色：88 + 四暗刻64 + 清一色24 + 一色三节高24 + 碰碰和6 + 断幺2
  const allGreen = [...tiles('222333444666', Suit.Sou), ...tiles('88', Suit.Sou)];
  assert.equal(mcrFan(allGreen, [], 'unknown', { winningTile: allGreen.at(-1) }), 208);
  // 双箭刻不计箭刻：6 + 双暗刻2 + 幺九刻2 + 缺一门1 + 连六1
  const twoDragons = [...tiles('555666', Suit.Zihai), ...tiles('123456', Suit.Man), ...tiles('22', Suit.Sou)];
  assert.equal(mcrFan(twoDragons, [], 'unknown', { winningTile: twoDragons[6] }), 12);
  // 全带五/全双刻不计无字
  const allFives = [...tiles('555', Suit.Man), ...tiles('456', Suit.Pin), ...tiles('345', Suit.Sou), ...tiles('567', Suit.Sou), ...tiles('55', Suit.Pin)];
  const fivesApi = calculateMCRTotalFan(allFives, []);
  assert.ok(fivesApi.patterns.some(p => p.id === 'quanDaiWu'));
  assert.ok(!fivesApi.patterns.some(p => p.id === 'wuZi'));
  const evenPungs = [...tiles('222444', Suit.Man), ...tiles('66622', Suit.Pin), ...tiles('888', Suit.Sou)];
  const evenApi = calculateMCRTotalFan(evenPungs, []);
  assert.ok(evenApi.patterns.some(p => p.id === 'quanShuangKe'));
  assert.ok(!evenApi.patterns.some(p => p.id === 'wuZi'));
});

test('七对/连七对择优，九莲宝灯要核对和牌前的 13 张', () => {
  const qiDui = [...tiles('1111223344', Suit.Man), ...tiles('5566', Suit.Pin)];
  assert.equal(checkWinning(countsToArray(countTiles(qiDui)), 0), true);
  assert.equal(mcrPatternIds(qiDui).includes('qiDui'), true);

  const lianQiDui = tiles('11223344556677', Suit.Man);
  assert.equal(checkWinning(countsToArray(countTiles(lianQiDui)), 0), true);
  const lianApi = calculateMCRTotalFan(lianQiDui, []);
  assert.ok(lianApi.patterns.some(p => p.id === 'lianQiDui'));
  assert.ok(!lianApi.patterns.some(p => p.id === 'qiDui'));
  assert.ok(!lianApi.patterns.some(p => p.id === 'qingYiSe'));
  // 连七对自身不计无字，不能因清一色被排除而加回来。
  assert.equal(lianApi.totalFan, 88);

  const jiuLian = [...tiles('1112345678999', Suit.Man), createTile(Suit.Man, 5)];
  assert.equal(checkWinning(countsToArray(countTiles(jiuLian)), 0), true);
  const jiuApi = calculateMCRTotalFan(jiuLian, []);
  assert.ok(!jiuApi.patterns.some(p => p.id === 'jiuLianBaoDeng'));
  assert.ok(jiuApi.patterns.some(p => p.id === 'qingYiSe'));
  assert.ok(jiuApi.missingContext.includes('winningTile'));

  // 记录和牌张后才确认九莲宝灯：和牌前 13 张正好是 1112345678999
  const jiuWin = calculateMCRTotalFan(jiuLian, [], 'selfDraw', { winningTile: createTile(Suit.Man, 5) });
  assert.ok(jiuWin.patterns.some(p => p.id === 'jiuLianBaoDeng'));
  assert.ok(!jiuWin.patterns.some(p => p.id === 'qingYiSe'));
  // 九莲宝灯88 + 双暗刻2 + 额外幺九刻1 + 自摸1；九面听不计单钓，无字直接不计。
  assert.equal(jiuWin.totalFan, 92);
  // 去掉和牌张后不是 1112345678999 时不得确认（123m×3 + 789m + 99m 是另一种清一色和牌）
  const notNine = tiles('12312312378999', Suit.Man);
  assert.equal(checkWinning(countsToArray(countTiles(notNine)), 0), true);
  const notNineIds = mcrPatternIds(notNine, [], 'selfDraw', { winningTile: createTile(Suit.Man, 9) });
  assert.ok(!notNineIds.includes('jiuLianBaoDeng'));
  assert.ok(notNineIds.includes('qingYiSe'));
});

test('国标和牌上下文：门风/圈风刻、和牌张听型、末张与绝张都要按记录计', () => {
  /** 已按不计规则过滤的番种（事件番种之间的排除关系只在过滤后可见）。 */
  const validated = (hand: Tile[], melds: Meld[], winSource: WinSource, ctx: MCRContext): string[] =>
    calculateMCRTotalFan(hand, melds, winSource, ctx).patterns.map(p => p.id);

  // 门风/圈风刻：同一副风刻可以同时是门风和圈风（各 2 番）
  const windHand = [...tiles('123456', Suit.Man), ...tiles('55', Suit.Sou)];
  const windMelds = [pong(1, Suit.Zihai), pong(2, Suit.Zihai)];
  assert.deepEqual(validateGameState(state(windHand, windMelds), 'zh'), []);
  assert.equal(patternCounts(windHand, windMelds, 'unknown', { seatWind: 1, roundWind: 2 }).menFengKe, 1);
  assert.equal(patternCounts(windHand, windMelds, 'unknown', { seatWind: 2, roundWind: 2 }).quanFengKe, 1);
  assert.equal(patternCounts(windHand, windMelds, 'unknown', { seatWind: 1, roundWind: 1 }).quanFengKe, 1);
  assert.equal(patternCounts(windHand, windMelds, 'unknown', { seatWind: 3, roundWind: 3 }).menFengKe, undefined);
  assert.equal(patternCounts(windHand, windMelds).menFengKe, undefined);
  // 门风/圈风刻会消化对应风刻的幺九刻：东为门风、南为圈风时两副都不再计幺九刻
  assert.equal(patternCounts(windHand, windMelds, 'unknown', { seatWind: 1, roundWind: 2 }).yaoJiuKe, undefined);
  assert.equal(patternCounts(windHand, windMelds, 'unknown', { seatWind: 2, roundWind: 2 }).yaoJiuKe, 1);
  assert.equal(patternCounts(windHand, windMelds).yaoJiuKe, 2);
  assert.equal(mcrFan(windHand, windMelds, 'unknown', { seatWind: 1, roundWind: 2 }), 6);
  // 三风刻扣三副风刻的幺九刻，剩余幺九刻照计
  const threeWinds = [...tiles('111', Suit.Man), ...tiles('55', Suit.Sou)];
  const threeWindMelds = [pong(1, Suit.Zihai), pong(2, Suit.Zihai), pong(3, Suit.Zihai)];
  assert.equal(patternCounts(threeWinds, threeWindMelds).yaoJiuKe, 1);
  assert.equal(mcrFan(threeWinds, threeWindMelds), 20);

  // 和牌张听型：单钓将 / 坎张 / 边张各 1 番，两面听不计
  const pairWait = [...tiles('123456789', Suit.Man), ...tiles('456', Suit.Pin), ...tiles('55', Suit.Sou)];
  assert.ok(validated(pairWait, [], 'unknown', { winningTile: createTile(Suit.Sou, 5) }).includes('danDiaoJiang'));
  assert.ok(validated(pairWait, [], 'unknown', { winningTile: createTile(Suit.Man, 5) }).includes('kanZhang'));
  assert.ok(!validated(pairWait, [], 'unknown', { winningTile: createTile(Suit.Man, 1) }).includes('bianZhang'));
  const edgeWait = [...tiles('123456789', Suit.Man), ...tiles('345', Suit.Pin), ...tiles('99', Suit.Sou)];
  assert.ok(validated(edgeWait, [], 'unknown', { winningTile: createTile(Suit.Man, 3) }).includes('bianZhang'));
  assert.ok(validated(edgeWait, [], 'unknown', { winningTile: createTile(Suit.Man, 2) }).includes('kanZhang'));
  assert.ok(!validated(edgeWait, [], 'unknown', {}).includes('bianZhang'));

  // 末张：自摸记妙手回春（不计自摸）、点和记海底捞月，都只在记录末张时成立
  const draw = validated(pairWait, [], 'selfDraw', { lastTile: true });
  assert.ok(draw.includes('miaoShouHuiChun'));
  assert.ok(!draw.includes('ziMo'));
  assert.ok(validated(pairWait, [], 'claim', { lastTile: true }).includes('haiDiLaoYue'));
  assert.ok(!validated(pairWait, [], 'selfDraw', { lastTile: false }).includes('miaoShouHuiChun'));
  assert.ok(!validated(pairWait, [], 'selfDraw', {}).includes('miaoShouHuiChun'));

  // 和绝张：和牌张在牌河/副露里已见三张才成立
  const winners = createTile(Suit.Pin, 1);
  const river = tiles('111', Suit.Pin);
  const lastCopyHand = [...tiles('111', Suit.Man), ...tiles('123', Suit.Pin), ...tiles('456789', Suit.Sou), ...tiles('22', Suit.Zihai)];
  assert.ok(validated(lastCopyHand, [], 'claim', { winningTile: winners, discards: river }).includes('heJueZhang'));
  assert.ok(!validated(lastCopyHand, [], 'claim', { winningTile: winners, discards: river.slice(0, 2) }).includes('heJueZhang'));
  assert.ok(!validated(lastCopyHand, [], 'claim', { discards: river }).includes('heJueZhang'));

  // 杠后和牌：自摸补张=杠上开花（不计自摸），点和加杠的牌=抢杠和（不计和绝张）
  const kongDraw = validated([...tiles('123456', Suit.Man), ...tiles('55', Suit.Sou)], [gang(1), pong(9)], 'selfDraw', { afterKong: true });
  assert.ok(kongDraw.includes('gangShangKaiHua'));
  assert.ok(!kongDraw.includes('ziMo'));
  assert.ok(validated(pairWait, [], 'claim', { afterKong: true }).includes('qiangGangHu'));
  assert.ok(!validated(pairWait, [], 'unknown', { afterKong: true }).some(id => id === 'gangShangKaiHua' || id === 'qiangGangHu'));
  assert.ok(!validated(pairWait, [], 'selfDraw', {}).includes('gangShangKaiHua'));
});

test('实拍四刻一将，和牌来源和和牌张不明时不能直接确认四暗刻', () => {
  const hand = [...tiles('111', Suit.Man), ...tiles('555', Suit.Sou), ...tiles('99944', Suit.Pin), ...tiles('111', Suit.Zihai)];
  const unknown = calculateMCRTotalFan(hand, []);
  assert.equal(unknown.confirmedFan, 25);
  assert.ok(unknown.patterns.some(p => p.id === 'sanAnKe'));
  assert.ok(!unknown.patterns.some(p => p.id === 'siAnKe'));
  assert.ok(!mcrPatternIds(hand, [], 'claim').includes('siAnKe'));
  assert.ok(!mcrPatternIds(hand, [], 'unknown', { winningTile: hand[0] }).includes('siAnKe'));
  assert.ok(mcrPatternIds(hand, [], 'claim', { winningTile: hand[9] }).includes('siAnKe'));
  assert.ok(mcrPatternIds(hand, [], 'selfDraw').includes('siAnKe'));

  const outside = [...tiles('123789', Suit.Man), ...tiles('111', Suit.Pin), ...tiles('999', Suit.Sou), ...tiles('11', Suit.Zihai)];
  assert.equal(calculateMCRTotalFan(outside, []).eligibility, 'unverified');
  const fixedChow = [chi('123', Suit.Man)];
  const mixed = [...tiles('11155', Suit.Man), ...tiles('789', Suit.Sou), ...tiles('999', Suit.Pin)];
  assert.ok(!mcrPatternIds(mixed, fixedChow, 'claim', { winningTile: mixed[0] }).includes('shuangAnKe'));
});

test('新增上下文不虚报待牌与暗刻，牌河参与API校验', () => {
  assert.equal(getPatternById('wuFanHu')?.fan, 8);
  const multi = [...tiles('123456789', Suit.Man), ...tiles('11122', Suit.Pin)];
  const multiIds = calculateMCRTotalFan(multi, [], 'claim', { winningTile: createTile(Suit.Pin, 2) }).patterns.map(p => p.id);
  assert.ok(!multiIds.includes('danDiaoJiang')); // 和2p或3p，不能计单钓
  const concealed = [gang(9, Suit.Pin, 'concealed')];
  const hand = [...tiles('111', Suit.Man), ...tiles('123456', Suit.Sou), ...tiles('55', Suit.Pin)];
  const draw = calculateMCRTotalFan(hand, concealed, 'selfDraw').patterns.map(p => p.id);
  assert.ok(draw.includes('buQiuRen') && draw.includes('shuangAnKe'));
  assert.ok(calculateMCRTotalFan(hand, concealed, 'claim').patterns.some(p => p.id === 'menQianQing'));
  const pungs = [...tiles('111222555', Suit.Man), ...tiles('999', Suit.Pin), ...tiles('66', Suit.Sou)];
  const claim = calculateMCRTotalFan(pungs, [], 'claim', { winningTile: createTile(Suit.Man, 2) });
  assert.ok(!claim.patterns.some(p => p.id === 'siAnKe'));
  assert.ok(claim.patterns.some(p => p.id === 'sanAnKe'));
  const full = { winningTile: createTile(Suit.Zihai, 5), seatWind: 1, roundWind: 1, lastTile: false } as const;
  const low = [...tiles('123456', Suit.Man), ...tiles('789', Suit.Pin), ...tiles('234', Suit.Sou), ...tiles('55', Suit.Zihai)];
  assert.ok(calculateMCRTotalFan(low, [], 'claim', full).missingContext.includes('afterKong'));
  assert.ok(calculateMCRTotalFan(low, [], 'claim', { ...full, winningTile: createTile(Suit.Sou, 9) }).missingContext.includes('winningTile'));
  assert.equal(calculateMCRTotalFan(multi, [], 'claim', { discards: tiles('222', Suit.Pin) }).structuralWin, false); // 合计5张2p
  const visiblePong = calculateMCRTotalFan([...tiles('123456', Suit.Man), ...tiles('789', Suit.Pin), ...tiles('55', Suit.Sou)], [pong(1, Suit.Man)], 'claim', { winningTile: createTile(Suit.Man, 1) });
  assert.ok(visiblePong.patterns.some(p => p.id === 'heJueZhang')); // 无牌河，但明碰已见3张
});

test('顺子小番不重复套算，全带五不得由字牌索引碰巧成立', () => {
  const low = calculateMCRTotalFan([...tiles('234567', Suit.Man), ...tiles('234567', Suit.Pin), ...tiles('99', Suit.Sou)], []);
  assert.equal(low.totalFan, 5); // 平和2 + 喜相逢2 + 连六1，不能再套算第二个连六
  const high = calculateMCRTotalFan([...tiles('123456', Suit.Man), ...tiles('456', Suit.Pin), ...tiles('78955', Suit.Sou)], []);
  assert.equal(high.patterns.filter(p => ['yiBanGao', 'xiXiangFeng', 'lianLiu', 'laoShaoFu'].includes(p.id)).reduce((n, p) => n + p.count, 0), 1);
  const falseFive = [...tiles('555', Suit.Zihai), ...tiles('555', Suit.Man), ...tiles('34555', Suit.Pin), ...tiles('456', Suit.Sou)];
  assert.ok(!mcrPatternIds(falseFive).includes('quanDaiWu'));
  const realFive = [...tiles('555', Suit.Man), ...tiles('34555', Suit.Pin), ...tiles('345456', Suit.Sou)];
  assert.ok(mcrPatternIds(realFive).includes('quanDaiWu'));
});

// ============================================================
// 七、国标建议层：缺牌按实体牌算，不推断末张事件与胜率
// ============================================================

test('建议层：一色三步高按实体牌算缺张，不重复借用同一张', () => {
  const hand = [...tiles('123456789', Suit.Man), ...tiles('147', Suit.Pin), ...tiles('19', Suit.Sou)];
  assert.equal(calculateShanten(hand, []), 2);
  const suggestion = analyzeMCR(hand, [], 'zh', 50).find(s => s.name.includes('一色三步高'));
  assert.ok(suggestion, '一色三步高仍是潜在番型');
  // 123+234+345 需要 1/5 各一张、2/4 各两张、3 三张：只有 123456789m 时缺 4 张
  assert.equal(suggestion.missingTiles.length, 4);
  for (const s of analyzeMCR(hand, [], 'zh', 50)) assert.equal(s.probability, 0);

  // 三副已碰的牌不能被拆开凑123；只余一副面子时不能推荐需三副顺子的清龙。
  const fixedPongs = [pong(1, Suit.Man), pong(2, Suit.Man), pong(3, Suit.Man)];
  const residual = [...tiles('789', Suit.Man), createTile(Suit.Pin, 5)];
  assert.ok(!analyzeMCR(residual, fixedPongs, 'zh', 50).some(s => s.name === TEXT.zh.pureStraight));
  // 已明吃的顺子可以计入目标顺子，但仍只能使用一次。
  const fixedChow = [chi('123', Suit.Man)];
  const chowHand = [...tiles('456789', Suit.Man), ...tiles('22', Suit.Pin), ...tiles('333', Suit.Sou)];
  assert.ok(analyzeMCR(chowHand, fixedChow, 'zh', 50).some(s => s.name === TEXT.zh.pureStraight));
});

test('建议层：明碰/明杠不能拆成顺子，也不能被重复计入刻子', () => {
  const partialTriple = analyzeMCR([...tiles('11222333', Suit.Man), ...tiles('456', Suit.Pin), ...tiles('77', Suit.Sou)], [], 'zh', 50)
    .find(s => s.name.includes('一色三同顺'));
  assert.deepEqual(partialTriple?.missingTiles.map(t => `${t.value}${t.suit}`), ['1m']);
  const partialQuad = analyzeMCR([...tiles('11122223333', Suit.Man), ...tiles('55', Suit.Pin)], [], 'zh', 50)
    .find(s => s.name.includes('一色四同顺'));
  assert.deepEqual(partialQuad?.missingTiles.map(t => `${t.value}${t.suit}`), ['1m']);
  // 两副已碰只余两个面子槽，绝不能推荐需要三副顺子的24番一色三同顺。
  const impossible = analyzeMCR([...tiles('112233', Suit.Man), createTile(Suit.Pin, 5)],
    [pong(9, Suit.Pin), pong(8, Suit.Sou)], 'zh', 50);
  assert.ok(!impossible.some(s => s.name.includes('一色三同顺')));
  // 明碰 1m + 三组 23m：碰牌不能改当 123m 的三副顺子。
  const openPong = analyzeMCR([...tiles('23', Suit.Man), ...tiles('23', Suit.Man), ...tiles('23', Suit.Man),
    ...tiles('55', Suit.Pin), ...tiles('55', Suit.Sou)], [pong(1, Suit.Man)], 'zh', 50);
  assert.ok(!openPong.some(s => s.name.includes('一色三同顺') || s.name.includes('一色四同顺')));
  // 碰碰和：两副碰只算两刻，不能与牌面统计重复相加。
  const allPungs = analyzeMCR([...tiles('333', Suit.Man), ...tiles('44', Suit.Sou), createTile(Suit.Zihai, 5)],
    [pong(1, Suit.Man), pong(2, Suit.Pin)], 'zh', 50).find(s => s.name.includes('碰碰和'));
  assert.ok(allPungs);
  assert.ok(allPungs.patternDetails.some(d => d.includes('已有3刻')));
  // 明杠不是暗刻；暗杠才是。
  const exposed = analyzeMCR([...tiles('222333444', Suit.Man), ...tiles('55', Suit.Pin)], [gang(1, Suit.Man)], 'zh', 50);
  assert.ok(!exposed.some(s => s.name.includes('四暗刻')));
  const concealed = analyzeMCR([...tiles('222333444', Suit.Man), ...tiles('55', Suit.Pin)],
    [gang(1, Suit.Man, 'concealed')], 'zh', 50);
  assert.ok(concealed.some(s => s.name.includes('四暗刻')));
});

test('建议层：五门齐报出的向听等于真实向听', () => {
  const hand = [...tiles('12345', Suit.Man), ...tiles('123', Suit.Pin), ...tiles('456', Suit.Sou), createTile(Suit.Zihai, 1), createTile(Suit.Zihai, 5)];
  const realShanten = calculateShanten(hand, []);
  assert.equal(realShanten, 1);
  const suggestion = analyzeMCR(hand, [], 'zh', 50).find(s => s.name.includes('五门齐'));
  assert.ok(suggestion);
  assert.ok(suggestion.patternDetails.some(d => d === `向听${realShanten}`));
  assert.equal(suggestion.fan, 6);
});

test('建议层：末张提示只在牌墙剩 1 张且是 13 张等效听牌形态时出现', () => {
  const openTenpai = analyzeGame(state([...tiles('1234567', Suit.Man)], [pong(1), pong(9)], { wallCount: 1 }), 'zh');
  assert.ok(openTenpai.suggestions.some(s => s.name.includes('妙手回春') || s.name.includes('海底')));
  const closedNotTenpai = analyzeGame(state([
    ...tiles('159', Suit.Man), ...tiles('159', Suit.Pin), ...tiles('159', Suit.Sou), ...tiles('12345', Suit.Zihai),
  ], [], { wallCount: 1 }), 'zh');
  assert.ok(!closedNotTenpai.suggestions.some(s => s.name.includes('妙手回春') || s.name.includes('海底')));
  const twoLeft = analyzeGame(state([...tiles('1234567', Suit.Man)], [pong(1), pong(9)], { wallCount: 2 }), 'zh');
  assert.ok(!twoLeft.suggestions.some(s => s.name.includes('妙手回春') || s.name.includes('海底')));
});

test('导入落盘：四川新局面保留定缺与四川牌墙，国标清空定缺，续局只加用户确认的那张', () => {
  const imported = [...tiles('123', Suit.Man), ...tiles('456', Suit.Pin), ...tiles('789', Suit.Sou), createTile(Suit.Sou, 9)];
  const riverOne = [createTile(Suit.Pin, 1)];

  // 新局面：按玩法重建牌墙；四川已声明的定缺保留（既不推断也不清空）
  const sichuanNew = planImportedState(sichuan([], Suit.Man), GameMode.Sichuan, imported, { visibleRiver: riverOne });
  assert.equal(sichuanNew.mode, GameMode.Sichuan);
  assert.equal(sichuanNew.voidSuit, Suit.Man);
  assert.equal(sichuanNew.wallCount, INITIAL_WALL_SICHUAN);
  assert.equal(sichuanNew.hand.length, 10);
  assert.equal(keys(sichuanNew.discards)[0], keys(riverOne)[0]);
  assert.equal(sichuanNew.melds.length, 0);

  const screenshotHand = [...tiles('33344466699977', Suit.Sou)];
  const screenshotState = planImportedState(sichuan([], Suit.Man), GameMode.Sichuan, screenshotHand);
  assert.deepEqual(validateGameState(screenshotState, 'zh'), []);
  assert.equal(analyzeGame(screenshotState, 'zh').suggestions[0]?.scoreText, '3 指数番 · 8 倍');

  // 国标新局面：定缺必须为空，牌墙用国标初始值
  const mcrNew = planImportedState(state([...tiles('111', Suit.Man)]), GameMode.MCR, imported, { visibleRiver: [] });
  assert.equal(mcrNew.voidSuit, null);
  assert.equal(mcrNew.wallCount, INITIAL_WALL_MCR);
  assert.equal(mcrNew.hand.length, 10);

  // 续局：只有用户确认打过的那张进已见牌河，未确认时不动牌河
  const confirmed = planImportedState(sichuan([createTile(Suit.Pin, 3)], Suit.Pin), GameMode.Sichuan, imported,
    { importMode: 'continue', confirmedDiscard: createTile(Suit.Pin, 3) });
  assert.equal(confirmed.discards.length, 1);
  assert.equal(keys(confirmed.discards)[0], keys([createTile(Suit.Pin, 3)])[0]);
  assert.equal(confirmed.voidSuit, Suit.Pin);
  const unconfirmed = planImportedState(sichuan([createTile(Suit.Pin, 3)], Suit.Pin), GameMode.Sichuan, imported,
    { importMode: 'continue' });
  assert.equal(unconfirmed.discards.length, 0);
  assert.equal(keys(unconfirmed.hand).length, 10);
});

test('续局截图：手牌变化即清理过期和牌事件，手牌仅换ID不影响既有上下文', () => {
  const original = [...tiles('123456789', Suit.Man), ...tiles('1234', Suit.Pin)];
  const winningTile = original[12];
  const entry = state(original, [], {
    winSource: 'selfDraw', winningTile, lastTile: true, afterKong: true,
    seatWind: 1, roundWind: 2,
  });
  const changed = planImportedState(entry, GameMode.MCR,
    [...original.slice(0, -1), createTile(Suit.Pin, 5)], { importMode: 'continue' });
  assert.equal(changed.winSource, 'unknown');
  assert.equal(changed.winningTile, null);
  assert.equal(changed.lastTile, null);
  assert.equal(changed.afterKong, null);
  assert.equal(changed.seatWind, 1);
  assert.equal(changed.roundWind, 2);
  assert.equal(entry.winSource, 'selfDraw', 'must not mutate the existing state');

  const sameFacesNewIds = original.map(t => createTile(t.suit, t.value)).reverse();
  const unchanged = planImportedState(entry, GameMode.MCR, sameFacesNewIds, { importMode: 'continue' });
  assert.equal(unchanged.winSource, 'selfDraw');
  assert.equal(unchanged.lastTile, true);
  assert.equal(unchanged.afterKong, true);

  const sichuanOriginal = sichuan([...tiles('123456789', Suit.Pin), ...tiles('1234', Suit.Sou)], Suit.Man, [], {
    sichuanWinEvent: 'lastDraw',
  });
  const sichuanChanged = planImportedState(sichuanOriginal, GameMode.Sichuan,
    [...sichuanOriginal.hand.slice(0, -1), createTile(Suit.Sou, 5)], { importMode: 'continue' });
  assert.equal(sichuanChanged.sichuanWinEvent, null);
  assert.equal(sichuanChanged.voidSuit, Suit.Man);
});

test('空局面：牌墙按玩法取初始值，且与存储解码的空局面一致', () => {
  assert.equal(emptyEntryState(GameMode.MCR).wallCount, INITIAL_WALL_MCR);
  assert.equal(emptyEntryState(GameMode.Sichuan).wallCount, INITIAL_WALL_SICHUAN);
  assert.equal(emptyEntryState(GameMode.Sichuan).voidSuit, null);
  assert.equal(decodeEntryState(null, GameMode.Sichuan), null);
});

test('悬浮卡：13张只报进张不报弃牌，14张才给建议，且不编造概率', () => {
  const hand13 = [...tiles('123456789', Suit.Man), ...tiles('1234', Suit.Pin)];
  const view13 = formatOverlayAnalysis(analyzeGame(state(hand13), 'zh'), GameMode.MCR, 'zh');
  assert.ok(!/建议：打/.test(view13.headline + view13.summary), '13 张不得出现弃牌建议');
  assert.ok(!/%/.test(JSON.stringify(view13)), '未计算过的百分比不得出现');
  assert.ok(view13.headline.length > 0);

  const view14 = formatOverlayAnalysis(
    analyzeGame(state([...hand13, createTile(Suit.Pin, 5)]), 'zh'), GameMode.MCR, 'zh');
  assert.ok(/建议：打/.test(view14.headline), '14 张应给出具体弃牌');
  assert.ok(view14.detailLines.some(line => line.startsWith('原因：')), '展开态应带推荐原因');
});

test('悬浮卡：结构成牌不等于可以和牌，四川不套国标术语', () => {
  const winningShape = [...tiles('123456789', Suit.Man), ...tiles('234', Suit.Pin), createTile(Suit.Pin, 5)];
  const mcr = analyzeGame(state(winningShape), 'zh');
  const view = formatOverlayAnalysis(mcr, GameMode.MCR, 'zh');
  if (mcr.isWinning !== true) {
    assert.ok(!/可以和牌/.test(view.headline), '未确认 8 番时不得写可以和牌');
    assert.ok(/结构成牌|听牌|向听/.test(view.headline), '应给出结构层面的描述');
  }
  const sc13 = formatOverlayAnalysis(
    analyzeGame(sichuan([...tiles('123456789', Suit.Man), ...tiles('123', Suit.Pin)], Suit.Sou), 'zh'),
    GameMode.Sichuan, 'zh');
  assert.ok(!/国标/.test(JSON.stringify(sc13)), '四川不得出现国标术语');
});

test('悬浮取帧：未识别出的槽位不得变成牌', () => {
  const slots = [
    { index: 0, key: 'm3' } as Parameters<typeof tilesFromScreenshot>[0][number],
    { index: 1, key: null } as Parameters<typeof tilesFromScreenshot>[0][number],
    { index: 2, key: 'z5' } as Parameters<typeof tilesFromScreenshot>[0][number],
    { index: 3, key: 'xx' } as Parameters<typeof tilesFromScreenshot>[0][number],
  ];
  const hand = tilesFromScreenshot(slots);
  assert.equal(hand.length, 2);
  assert.equal(hand[0].value, 3);
  assert.equal(hand[1].suit, Suit.Zihai);
});

test('悬浮窗：识别失败也要回显，不能只剩一颗空白的球', () => {
  // 手牌不足 13 张：没有分析结果，但折叠态必须写字，否则用户在游戏里以为按钮坏了。
  const short = buildOverlayOutcome(null, GameMode.MCR, tilesFromScreenshot(
    [{ index: 0, key: 'm1' }, { index: 1, key: 'm2' }] as Parameters<typeof tilesFromScreenshot>[0]), 'zh', 'model');
  assert.equal(short.applied, false);
  assert.equal(short.panel, undefined);
  const shown = overlayTextForOutcome(short);
  assert.match(shown.collapsed, /只得出 2 张/);
  assert.ok(shown.collapsed.length > 0);
  // 校验不通过同理：note 有内容就要上屏。
  assert.equal(overlayTextForOutcome({ note: '模型 30 框 · 未通过校验', applied: false, handSize: 0 }).expanded,
    '模型 30 框 · 未通过校验');
});

test('模型识牌：只取最下面一排手牌，牌河与重复框不入牌', () => {
  const box = (label: string, x1: number, y1: number, x2: number, y2: number, confidence = 0.9) =>
    ({ label, confidence, x1, y1, x2, y2 });
  const handRow = ['1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m', '1p', '2p', '3p', '4p']
    .map((label, i) => box(label, 100 + i * 90, 900, 180 + i * 90, 1010));
  const riverRow = [box('5s', 300, 500, 380, 610), box('6s', 400, 500, 480, 610)];
  const duplicate = box('1m', 104, 904, 184, 1014, 0.4);
  const keys = handKeysFromDetections([...handRow, ...riverRow, duplicate]);
  assert.equal(keys.length, 13, '只有最下面一排手牌进入结果');
  assert.deepEqual(keys.slice(0, 9), ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9']);
  assert.deepEqual(keys.slice(9), ['p1', 'p2', 'p3', 'p4']);
  assert.ok(!keys.includes('s5'), '牌河不得混入手牌');
  const normalized = [...handRow, ...riverRow, duplicate].map(b =>
    ({ ...b, x1: b.x1/1600, x2: b.x2/1600, y1: b.y1/1100, y2: b.y2/1100 }));
  assert.deepEqual(handKeysFromDetections(normalized), keys, 'Android 原生返回相对坐标');
  const conflict = { ...normalized[5], label: '7m', confidence: .86 };
  assert.deepEqual(handKeysFromDetections([...normalized, conflict]), [], '同一位置两个相近读数需要核对');
  normalized[5].label = '0s';
  assert.deepEqual(handKeysFromDetections(normalized), [], '未知牌位不能悄悄丢弃');
});

test('实拍试选沿斜排留住未知牌位，合并不同牌名的重复框，不拿旁排凑数', () => {
  const row = Array.from({ length: 12 }, (_, i) => ({
    x1: .03+i*.069, x2: .10+i*.069, y1: .35+i*.026, y2: .43+i*.026,
    label: i === 4 ? '0p' : '3p', confidence: .78,
  }));
  const boxes = tableCandidates([...row, { ...row[1], x1: .1, label: '2p', confidence: .75 },
    { ...row[0], x1: .042, x2: .088, y1: .363, y2: .417, confidence: .44 },
    { ...row[2], y1: .79, y2: .88, label: '8m' }]);
  assert.equal(boxes.length, 13);
  const front = frontRow(boxes);
  assert.equal(front.length, 12);
  assert.equal(front[1].alternative?.label, '2p');
  assert.equal(photoKey(front[1], null), null);
  assert.equal(photoKey(front[1], 's8'), null);
  assert.equal(photoKey(front[4], null), null);
  assert.equal(photoKey(front[4], 'p4'), null, '红五类别不可按印纹强制映射');
  const [large] = tableCandidates([row[0], { ...row[0], label: '1m', y2: .387, confidence: .76 }]);
  assert.equal(large.alternative, undefined, '上半块不是整张牌的次选');
  assert.equal(keyFromModelLabel('9z'), null);
  const weak = { ...front[0], label: '4m', confidence: .23 };
  assert.equal(photoKey(weak, null), null);
  assert.equal(photoKey(weak, 's8'), 's8');
  const reread = { ...row[0], x1: .02, x2: .10, y1: .02, y2: .15, label: '6m' };
  assert.equal(photoKey(weak, null, readInCell([reread], 0)), 'm6');
  assert.equal(readInCell([reread], 1), undefined);
  assert.equal(readInCell([reread, { ...reread, label: '5m', confidence: .75 }], 0), undefined);
});

test('实拍印纹区分一万与二万、白板与无字牌背', () => {
  const data = new Uint8ClampedArray(FACE_WIDTH*FACE_HEIGHT*4).fill(245);
  const stroke = (x: number, y: number, w: number, h: number, rgb: number[]) => {
    for (let j = y; j < y+h; j++) for (let i = x; i < x+w; i++) data.set(rgb, (j*FACE_WIDTH+i)*4);
  };
  assert.equal(printedMark(data, '4s'), null);
  stroke(6, 7, 36, 3, [0, 20, 80]);
  stroke(6, 54, 36, 3, [0, 20, 80]);
  stroke(6, 7, 3, 50, [0, 20, 80]);
  stroke(39, 7, 3, 50, [0, 20, 80]);
  assert.equal(printedMark(data, '4s'), 'z5');
  stroke(20, 28, 6, 6, [0, 20, 80]);
  assert.notEqual(printedMark(data, '4s'), 'z5');
  data.fill(245);
  stroke(12, 35, 20, 11, [170, 20, 20]);
  stroke(11, 17, 25, 3, [30, 30, 30]);
  assert.equal(printedMark(data, '8m'), 'm1');
  stroke(14, 11, 20, 2, [30, 30, 30]);
  assert.notEqual(printedMark(data, '8m'), 'm1');
  data.fill(245);
  stroke(12, 35, 20, 11, [170, 20, 20]);
  for (let x = 14; x < 36; x++) stroke(x, 11 + Math.abs(x-24), 1, 3, [30, 30, 30]);
  assert.notEqual(printedMark(data, '8m'), 'm1');
  data.fill(245);
  for (const x of [7, 35]) for (const y of [6, 25, 44]) stroke(x, y, 6, 14, [32, 100, 58]);
  stroke(20, 25, 6, 14, [170, 20, 20]);
  assert.notEqual(printedMark(data, '5s'), 's9');
  for (const y of [6, 44]) stroke(20, y, 6, 14, [170, 20, 20]);
  assert.equal(printedMark(data, '5s'), 's9');
  assert.equal(hasSevenBambooMark(data), false);
  data.fill(245);
  assert.equal(hasSevenBambooMark(data), false);
  stroke(20, 3, 6, 14, [170, 20, 20]);
  assert.equal(hasSevenBambooMark(data), true);
  stroke(20, 25, 6, 14, [170, 20, 20]);
  assert.equal(hasSevenBambooMark(data), false);
  assert.deepEqual(extendFace([[1,3],[7,3],[7,12],[1,12]]), [[1,0],[7,0],[7,15],[1,15]]);
  data.fill(245);
  assert.equal(hasFourBambooMark(data), false);
  for (const x of [10, 30]) for (const y of [6, 38]) stroke(x, y, 6, 18, [32, 100, 58]);
  assert.equal(hasFourBambooMark(data), true);
  for (const y of [6, 38]) stroke(21, y, 6, 18, [32, 100, 58]);
  assert.equal(hasFourBambooMark(data), false);
});

test('侧排从印纹估计倾斜方向，忽略中央散牌、空白面及已有清晰读数的列', () => {
  const width = 320, height = 260;
  const data = new Uint8ClampedArray(width*height*4).fill(245);
  const photo = { width, height, data };
  const column = [60, 85, 110, 135].map(y => ({
    x1: 260/width, x2: 300/width, y1: (y-14)/height, y2: (y+14)/height, label: '4p', confidence: .22,
  }));
  assert.equal(sideColumn(photo, column), undefined);
  for (let x = 260; x < 300; x++) for (let y = 40; y < 160; y++) {
    if ((y - Math.round(.4*(x-280))) % 25 === 0) data.fill(20, (y*width+x)*4, (y*width+x)*4+3);
  }
  const side = sideColumn(photo, column);
  assert.equal(side?.slant, .4);
  assert.equal(side?.lean, 0);
  assert.equal(sideColumn(photo, column.map(b => ({ ...b, x1: .45, x2: .575 }))), undefined);
  assert.equal(sideColumn(photo, [{ ...column[0], confidence: .9 }, ...column.slice(1)]), undefined);
});

const sideFaces = (ys: number[]) => ys.map(y => ({
  x1: .8, x2: .86, y1: (y-16)/1000, y2: (y+16)/1000, label: '4p', confidence: .5,
}));

test('侧列复读可补出一个独立位置，原框按顺序一一对应', () => {
  const original = sideFaces([660, 676, 689, 724, 780]);
  assert.deepEqual(matchSidePositions(original, sideFaces([636, 661, 688, 720, 755, 794]), 1000, 62), [0, 1, 2, 3, 5]);
  assert.deepEqual(matchSidePositions(original, sideFaces([636, 661, 688, 720, 794]), 1000, 62), [0, 1, 2, 3, 4]);
});

test('侧列复读拒绝漏框、重复框、多补两张和偏移过大的位置', () => {
  const original = sideFaces([100, 135, 170, 205]);
  const match = (ys: number[]) => matchSidePositions(original, sideFaces(ys), 1000, 62);
  assert.deepEqual(match([100, 135, 170, 205]), [0, 1, 2, 3]);
  assert.equal(match([100, 135, 205]), undefined);
  assert.equal(match([100, 135, 140, 170, 205]), undefined);
  assert.equal(match([100, 135, 170, 205, 240, 275]), undefined);
  assert.equal(match([100, 135, 180, 240]), undefined);
});

test('横放二筒不能直接拆牌，只有相邻同尺寸一筒和候选冲突时才复读', () => {
  const img = { width: 1200, height: 800 };
  const single = { x1: .2, x2: .25, y1: .4, y2: .475, confidence: .8, label: '1p' };
  const pair = { ...single, x1: .25, x2: .35, label: '2p', topClasses: [{ label: '1p', confidence: .025 }] };
  assert.equal(possibleDotPair(img, [pair]), undefined);
  assert.equal(possibleDotPair(img, [pair, { ...single, y1: .3, y2: .375 }]), undefined);
  assert.equal(possibleDotPair(img, [{ ...pair, topClasses: [] }, single]), undefined);
  assert.equal(possibleDotPair(img, [{ ...pair, x2: .32 }, single]), undefined);
  assert.equal(possibleDotPair(img, [pair, single, { ...single, x1: .25, x2: .3 }]), undefined);
  assert.deepEqual(possibleDotPair(img, [single, pair]), [pair, single]);
});

test('实拍四筒的上下半框需有四处印纹才能还原，缺少下半幅时不扩框', () => {
  const width = FACE_WIDTH, height = 2*FACE_HEIGHT;
  const data = new Uint8ClampedArray(width*height*4).fill(245);
  const above = { x1: 0, x2: 1, y1: 0, y2: .5, confidence: .8, label: '1m' };
  const top = { ...above, y1: .5, y2: .76, confidence: .23, label: '3p' };
  const bottom = { ...top, y1: .76, y2: 1 };
  const faces = () => restoreDotFaces({ width, height, data }, [above, top, bottom]);
  const dots = (y: number) => {
    for (const x of [9, 28]) for (let j = y; j < y+12; j++) {
      data.fill(20, (width*j+x)*4, (width*j+x+12)*4);
    }
  };
  dots(76);
  assert.equal(faces().length, 3);
  dots(105);
  assert.equal(faces().length, 2);
  assert.equal(faces()[1].y2, 1);
});

test('实拍四点裁切保持方向，空白不入库，倒转匹配和不同牌组互不干扰', () => {
  const w = FACE_WIDTH, h = FACE_HEIGHT;
  const data = new Uint8ClampedArray(w*h*4).fill(245);
  assert.equal(faceInk(data), '');
  assert.equal(printedMark(data, '8s'), null);
  for (let y = 4; y < 24; y++) for (let x = 6; x < 22; x++) {
    data.fill(10, (y*w+x)*4, (y*w+x)*4+3);
  }
  const img = { width: w, height: h, data };
  const corners: Parameters<typeof rectifyFace>[1] = [[0, 0], [w-2, 2], [w-1, h-1], [2, h-3]];
  const faces = [corners, turnCorners(corners), turnCorners(turnCorners(corners))]
    .map(q => rectifyFace(img, q));
  assert.ok(faces[0][(10*w+10)*4] < 50 && faces[1][(10*w+36)*4] < 50);
  const [ink, other, inverted] = faces.map(faceInk);
  const set = addTableSamples([], [{ key: 'm4', ink }, { key: 's8', ink: other }]);
  const match = matchTableFace(inverted, set);
  assert.equal(match?.key, 'm4');
  assert.ok(match.margin > 0);
  assert.equal(matchTableFace(ink, []), null);
  assert.equal(matchTableFace(ink, [{ key: 's2', ink }])?.margin, null);
  const updated = addTableSamples(set, [{ key: 's3', ink }]);
  assert.equal(matchTableFace(ink, updated)?.key, 's3');
  assert.equal(matchTableFace(ink, set)?.key, 'm4');
  const raw = { label: '7m', x1: 0, x2: 1, y1: 0, y2: 1, confidence: .62 };
  const close = { ...raw, alternative: { ...raw, label: '4m', confidence: .60 } };
  assert.equal(samePhotoMatch(close, ink, set), null, '同图只有一个相似牌面');
  const twins = [...set, { key: 'm4', ink: inverted }];
  assert.equal(samePhotoMatch(close, ink, twins)?.key, 'm4');
  assert.equal(samePhotoMatch(raw, ink, twins), null, '同图复核不新增类别');
  assert.equal(samePhotoMatch(close, ink, [...twins, { key: 'm7', ink }]), null, '两种牌都相似时仍待核对');
});

test('实拍只计核对的牌河，未知牌墙可保存和恢复，悬浮文案区分进张与起和', () => {
  const hand = [...tiles('123456789', Suit.Man), ...tiles('5551', Suit.Pin)];
  const old = state(hand, [], { wallCount: 0, winSource: 'claim', discards: tiles('111', Suit.Pin) });
  const photo = planImportedState(old, GameMode.MCR, hand, { fromPhoto: true, visibleRiver: tiles('1', Suit.Pin) });
  assert.equal(photo.wallCount, null);
  assert.equal(photo.winSource, 'unknown');
  assert.equal(decodeEntryState(encodeEntryState(photo), GameMode.MCR)?.wallCount, null);
  const result = analyzeGame(photo, 'zh');
  assert.equal(result.waitingTiles.find(w => w.tile.suit === Suit.Pin && w.tile.value === 1)?.remaining, 2);
  const panel = formatPhotoPanel(result, GameMode.MCR, 'zh', 1);
  assert.match(panel.expanded, /已核对牌河 1 张/);
  assert.doesNotMatch(panel.expanded, /建议：打|牌墙已空|牌墙将尽|%/);
  const frame = buildOverlayOutcome(old, GameMode.MCR, hand, 'zh', 'model');
  assert.equal(frame.state?.discards.length, 3, '悬浮游戏帧即使回退到 YOLO，仍属原牌局');
  assert.equal(frame.state?.wallCount, 0);
  assert.doesNotMatch(frame.panel.collapsed, /实拍/);
  const winner = analyzeGame(state(tiles('11223344556677', Suit.Man)), 'zh');
  assert.match(formatPhotoPanel(winner, GameMode.MCR, 'zh', 0).collapsed, /结构成牌.*\n已达8番起和线/);
  assert.doesNotMatch(formatPhotoPanel(winner, GameMode.MCR, 'zh', 0).expanded, /可以和牌/);
  assert.doesNotMatch(formatOverlayAnalysis({ ...winner, mcrEligibility: 'unmet' }, GameMode.MCR, 'zh').headline, /可以和牌/);
});

test('悬浮识牌：14 个牌位有一张未知，或 13 张之间有空位，先确认再分析', () => {
  const keys = ['m5','m5','s2','s5','s5','s9','p2','p3','p3','p5','p9','z2','z4'];
  const slots = keys.map((key, index) => ({ key, index, suggested: key, glyph: '', preview: '', distance: 0 }));
  const verified = tilesFromScreenshot(slots);
  const unknownSlots = [...slots, { ...slots[0], index: 13, key: null }];
  const analyze = (gap?: Parameters<typeof buildOverlayOutcome>[6]) =>
    buildOverlayOutcome(null, GameMode.MCR, verified, 'zh', 'game', slots, gap);
  assert.equal(buildOverlayOutcome(null, GameMode.MCR, verified, 'zh', 'game', unknownSlots).applied, false);
  assert.equal(analyze({ index: 11 }).result, undefined);
  assert.equal(analyze({ index: 11, face: null }).state?.hand.length, 13);
  const filled = analyze({ index: 11, face: 'z1' });
  assert.equal(filled.state?.hand.length, 14);
  assert.equal(filled.state?.hand[11].suit, Suit.Zihai);
  assert.ok(filled.result?.bestDiscard);
});

test('主菜单的七个未知色块不逐张报错，七张暗手配两副面子仍可核对和分析', () => {
  const slots = Array.from({ length: 7 }, (_, index) => ({
    index, key: null, suggested: null, glyph: '', preview: '', distance: 1,
  }));
  const menu = buildOverlayOutcome(null, GameMode.MCR, [], 'zh', 'game', slots, { index: 3 });
  assert.match(menu.note, /进入牌桌/);
  assert.equal(menu.applied, false);
  assert.equal(menu.slots, undefined);
  assert.equal(menu.gap, undefined);
  const hand = tiles('1234567', Suit.Man);
  const entry = state(hand, [gang(1, Suit.Sou), gang(2, Suit.Pin)]);
  const partial = slots.map((s, index) => ({ ...s, key: index === 3 ? null : `m${index+1}` }));
  assert.equal(buildOverlayOutcome(entry, GameMode.MCR, [], 'zh', 'game', slots).slots?.length, 7);
  assert.match(buildOverlayOutcome(entry, GameMode.MCR, tilesFromScreenshot(partial), 'zh', 'game', partial).note, /第 4 张/);
  assert.equal(buildOverlayOutcome(entry, GameMode.MCR, hand, 'zh', 'game').applied, true);
});

test('旋转共享：带悬浮卡的深灰边可还原牌桌，正常横屏和非牌桌比例不裁', () => {
  const width = 320, height = 512;
  const data = new Uint8ClampedArray(width * height * 4).fill(48);
  const rect = (x: number, y: number, w: number, h: number, color: number[]) => {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) data.set(color, 4 * (j * width + i));
  };
  rect(0, 156, 320, 200, [35, 100, 48]);
  rect(0, 0, 26, 8, [245, 245, 245]);
  rect(6, 383, 93, 64, [31, 42, 68]);
  assert.deepEqual(gameFrameBounds({ data, width, height }), { left: 0, top: 156, width, height: 200 });
  assert.equal(gameFrameBounds({ data: data.subarray(156 * width * 4), width, height: 200 }), null);
  rect(0, 154, 320, 2, [40, 65, 34]);
  rect(0, 356, 320, 2, [40, 65, 34]);
  assert.deepEqual(gameFrameBounds({ data, width, height }), { left: 0, top: 156, width, height: 200 });
  rect(0, 100, 320, 56, [35, 100, 48]);
  assert.equal(gameFrameBounds({ data, width, height }), null);
});

test('牌桌扫描：暖色投屏、抬高牌与实际空位', () => {
  const width = 400, height = 250;
  const data = new Uint8ClampedArray(width * height * 4);
  const put = (x: number, y: number, rgb: number[]) => {
    const i = (y * width + x) * 4;
    data[i] = rgb[0]; data[i + 1] = rgb[1]; data[i + 2] = rgb[2]; data[i + 3] = 255;
  };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) put(x, y, [60, 120, 50]);
  const IVORY = [246, 220, 169], SEAM = [40, 40, 40];
  const tile = (left: number, top: number, w: number, h: number) => {
    for (let x = left; x < left + w; x++) for (let y = top; y < top + h; y++) put(x, y, IVORY);
    for (let y = top; y < top + h; y++) put(left, y, SEAM);
  };
  // 13 touching tiles, one of them slid up like a held tile, plus a separated draw.
  for (let i = 0; i < 13; i++) tile(10 + i * 26, i === 10 ? 180 : 200, 26, 50);
  // A raised white dragon can have a dark border across the whole face.
  for (let x = 270; x < 296; x++) put(x, 189, SEAM);
  tile(360, 200, 26, 50);

  const slots = scanHandSlots(data, width, height);
  assert.equal(slots.length, 14);
  assert.ok(slots.every(s => s.width > 20 && s.width < 30), 'tile width must come from the row itself');
  assert.equal(slots[13].center > 355, true, 'the draw is the last slot');
  assert.equal(slots[10].top < slots[9].top, true, 'a raised tile gets its own face top');
  assert.equal(slots[10].top, 180, '抬起的白板边框不是牌顶');
  assert.equal(slots[9].top, slots[11].top, 'neighbours keep the shared row top');
  // In the middle of a real round, discards also fill >30% of the width at y=600..658/1000.
  for (let i = 0; i < 8; i++) tile(110 + i * 20, 150, 20, 15);
  assert.deepEqual(scanHandSlots(data, width, height), slots, '牌河不能拉高手牌区或吞掉抬高牌');
  assert.equal(findInteriorHandGap(slots), null);
  assert.equal(findInteriorHandGap(slots.slice(0, 13)), null, 'a complete 13-tile row needs no confirmation');
  assert.equal(findInteriorHandGap([...slots.slice(0, 12), slots[13]]), 12, '摸牌前的空位不能当成普通摸牌间隔');
  assert.equal(findInteriorHandGap(slots.slice(1), width), 0, '有独立摸牌且最左侧正好空一张');
  assert.equal(findInteriorHandGap(slots.slice(4), width), 0, '碰杠之后的第一张暗手也可能闪烁');
  assert.equal(findInteriorHandGap(slots.slice(3, 13), width), null, '一副露后十张连续暗手不补牌');
  assert.equal(findInteriorHandGap(slots.slice(0, 13), width), null);
  for (let y = 180; y < 230; y++) for (let x = 270; x < 296; x++) put(x, y, [60, 120, 50]);
  const missing = scanHandSlots(data, width, height);
  assert.equal(missing.length, 13);
  assert.equal(findInteriorHandGap(missing), 10);
  assert.equal(findInteriorHandGap(missing.slice(3)), 7);
  // An empty table must refuse loudly rather than invent slots.
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) put(x, y, [60, 120, 50]);
  assert.throws(() => scanHandSlots(data, width, height), /没在画面底部找到手牌行/);
});


test('国标逐张待牌按来源试算，忽略上一手和牌事件并跳过已见完的牌', () => {
  const hand = [...tiles('123456', Suit.Man), ...tiles('22', Suit.Pin), ...tiles('23478', Suit.Sou)];
  const result = analyzeGame(state(hand, [], { lastTile: true, afterKong: true, winSource: 'claim',
    winningTile: hand[0], discards: tiles('9999', Suit.Sou) }), 'zh');
  const six = result.waitingTiles.find(w => w.tile.value === 6)?.mcr;
  assert.deepEqual(six?.selfDraw, { confirmedFan: 7, eligibility: 'unverified' });
  assert.deepEqual(six?.claim, { confirmedFan: 5, eligibility: 'unverified' });
  assert.ok(six?.missingContext.some(label => label.includes('末张')));
  assert.equal(result.waitingTiles.find(w => w.tile.value === 9)?.mcr, undefined);
  assert.equal(result.alternativeDiscard, undefined);
  const high = analyzeGame(state(tiles('1122334455667', Suit.Man)), 'zh');
  assert.equal(high.waitingTiles.find(w => w.tile.value === 7)?.mcr?.claim.eligibility, 'met');
});

test('同向听同进张时优先有8番待牌的弃牌，并解释不同备选', () => {
  const hand = [...tiles('123456', Suit.Man), ...tiles('22', Suit.Pin), ...tiles('123478', Suit.Sou)];
  const { bestDiscard: best, alternativeDiscard: alt } = analyzeGame(state(hand), 'zh');
  assert.ok(best && alt);
  assert.deepEqual(keys([best.tile, alt.tile]), ['4s', '1s']);
  assert.equal(best.shantenAfter, 0);
  assert.equal(alt.shantenAfter, 0);
  assert.equal(best.ukeire, alt.ukeire);
  assert.match(best.reason, /可达8番/);
  assert.match(alt.reason, /同向听.*进张总数相同.*8番待核/);
});

test('国标按够番的未见张数比较听口，数量相同优先点和也够番', () => {
  const hand = [...tiles('123', Suit.Man), ...tiles('456', Suit.Sou), ...tiles('12233456', Suit.Pin)];
  const first = analyzeGame(state(hand), 'zh');
  // 打二筒有五张结构进张，只有两张三筒自摸够番。打五筒有三张六筒自摸够番。
  assert.deepEqual(keys([first.bestDiscard.tile]), ['5p']);
  assert.equal(first.bestDiscard.ukeire, 3);
  assert.match(formatOverlayAnalysis(first, GameMode.MCR, 'zh').summary, /6筒.*仅自摸/);
  const fewer = analyzeGame(state(hand, [], { discards: tiles('6', Suit.Pin) }), 'zh');
  assert.deepEqual(keys([fewer.bestDiscard.tile]), ['3p']);
  assert.match(formatOverlayAnalysis(fewer, GameMode.MCR, 'zh').summary, /2筒\n点和8番/);
  const mixed = analyzeGame(state([...hand.slice(0, 7), ...hand.slice(8)]), 'zh');
  const view = formatOverlayAnalysis(mixed, GameMode.MCR, 'zh');
  assert.match(view.summary, /3筒.*仅自摸/);
  assert.doesNotMatch(view.summary, /6筒/);
  assert.ok(view.detailLines.some(line => line.includes('6筒') && line.includes('待核')));
});

test('人机局：反复卡在7番时给有依据的改良，保留原听口备选', () => {
  const hand = [...tiles('11', Suit.Man), ...tiles('455667', Suit.Sou), ...tiles('12335', Suit.Pin), ...tiles('8', Suit.Sou)];
  const result = analyzeGame(state(hand, [], { wallCount: null, discards: tiles('4', Suit.Pin) }), 'zh');
  const { bestDiscard: best, alternativeDiscard: alt } = result;
  assert.ok(best?.improvement && alt);
  assert.deepEqual(keys([best.tile, alt.tile]), ['3p', '5s']);
  assert.equal(best.shantenAfter, 1);
  assert.equal(alt.shantenAfter, 0);
  assert.equal(alt.ukeire, 3);
  assert.match(alt.reason, /保留听牌.*8番待核/);
  assert.deepEqual(result.waitingTiles, []);
  const { draw, discard, wait, confirmedFan } = best.improvement;
  assert.deepEqual(keys([draw, discard, wait]), ['4p', '5s', '6p']);
  assert.equal(confirmedFan, 8);
  assert.equal(best.improvement.copies, 23);
  assert.equal(best.improvement.kinds, 7);
  const view = formatOverlayAnalysis(result, GameMode.MCR, 'zh');
  assert.match(view.summary, /改良/);
  assert.ok(view.detailLines.some(line => /摸4筒后打5条.*自摸6筒可达8番/.test(line)));
});

test('平板续局：一向听的方向跟随示例计番，不能拿原手牌的清龙潜力解释组合龙', () => {
  const hand = [...tiles('57889', Suit.Man), ...tiles('1478', Suit.Sou), ...tiles('39', Suit.Pin), ...tiles('337', Suit.Zihai)];
  const result = analyzeGame(state(hand, [], { wallCount: null }), 'zh');
  const { tile, improvement: plan } = result.bestDiscard;
  assert.deepEqual(keys([tile, plan.draw, plan.discard, plan.wait]), ['8s', '2m', '7z', '6p']);
  assert.equal(plan.source, 'claim');
  assert.equal(plan.confirmedFan, 14);
  assert.equal(plan.pattern, '组合龙');
  const view = formatOverlayAnalysis(result, GameMode.MCR, 'zh');
  assert.match(view.summary, /组合龙方向/);
  assert.doesNotMatch(view.patternLine, /清龙|一色三步高/);
  assert.ok(view.detailLines.some(line => /点和6筒可达14番/.test(line)));
});

test('人机局：四筒已见完则排除原听口，牌墙只剩一巡不主动拆听', () => {
  const hand = [...tiles('5577889', Suit.Sou), ...tiles('335567', Suit.Pin), ...tiles('6', Suit.Sou)];
  const untracked = analyzeGame(state(hand), 'zh');
  assert.deepEqual(keys([untracked.bestDiscard.tile]), ['3p']);
  assert.deepEqual(keys(untracked.waitingTiles.map(w => w.tile)), ['4p']);
  const seen = analyzeGame(state(hand, [], { discards: tiles('4444', Suit.Pin), wallCount: 4 }), 'zh');
  assert.deepEqual(keys([seen.bestDiscard.tile]), ['5p']);
  assert.equal(seen.bestDiscard.improvement, undefined);
  assert.deepEqual(keys(seen.waitingTiles.map(w => w.tile)), ['3p', '5s']);
  assert.match(formatOverlayAnalysis(seen, GameMode.MCR, 'zh').summary, /8番待核/);
});

test('人机局：最宽的两种一向听都没有够番后续时，保留有实际听口的第三种', () => {
  const hand = [...tiles('45667', Suit.Man), ...tiles('78', Suit.Sou), ...tiles('3468', Suit.Pin),
    ...tiles('55', Suit.Zihai), ...tiles('2', Suit.Pin)];
  const result = analyzeGame(state(hand), 'zh');
  assert.deepEqual(keys([result.bestDiscard.tile, result.alternativeDiscard.tile]), ['4m', '6p']);
  assert.equal(result.bestDiscard.improvement.copies, 8);
  assert.equal(result.bestDiscard.ukeire, 12);
  assert.equal(result.alternativeDiscard.ukeire, 15);
  assert.match(result.alternativeDiscard.reason, /还未找到够番听口/);
  assert.doesNotMatch(formatOverlayAnalysis(result, GameMode.MCR, 'zh').summary, /原听口/);
});

test('同一手摸入顺序不同，进张完全相同时先打孤张字牌，保留六七条', () => {
  const hand = [...tiles('23', Suit.Man), ...tiles('344679', Suit.Sou),
    ...tiles('3599', Suit.Pin), ...tiles('27', Suit.Zihai)];
  for (const last of [3, 5]) {
    const reordered = [...hand.slice(0, last), ...hand.slice(last + 1), hand[last]];
    const best = analyzeGame(state(reordered), 'zh').bestDiscard;
    assert.deepEqual(keys([best.tile]), ['2z']);
    assert.equal(best.shantenAfter, 3);
    assert.equal(best.ukeire, 28);
    assert.match(best.reason, /孤张字牌/);
  }
});

test('同效率下只保留确实接近且缺牌有进张的顺子方向', () => {
  const hand = [...tiles('12345678', Suit.Man), ...tiles('12479', Suit.Pin)];
  const nine = tiles('9', Suit.Man);
  assert.deepEqual(nearbySequencePattern(hand, [], nine, 'zh'), { name: '清龙', fan: 16, missing: 1 });
  assert.equal(nearbySequencePattern(hand, [], [], 'zh'), undefined);
  assert.equal(nearbySequencePattern(hand, [pong(4), pong(7)], nine, 'zh'), undefined);
  assert.deepEqual(nearbySequencePattern(tiles('111222333', Suit.Sou), [], [], 'zh'),
    { name: '一色三同顺', fan: 24, missing: 0 });
});

test('国标同听六九筒、未见均八张时，选点和22番而非8至9番', () => {
  const hand = [...tiles('11133455578', Suit.Pin), ...tiles('999', Suit.Sou)];
  const result = analyzeGame(state(hand), 'zh');
  assert.deepEqual(keys([result.bestDiscard.tile, result.alternativeDiscard.tile]), ['4p', '3p']);
  assert.equal(result.bestDiscard.ukeire, 8);
  assert.equal(result.alternativeDiscard.ukeire, 8);
  assert.match(result.bestDiscard.reason, /同样.*高番/);
  assert.deepEqual(result.waitingTiles.map(w => [w.tile.value, w.remaining, w.mcr.selfDraw.confirmedFan, w.mcr.claim.confirmedFan]),
    [[6, 4, 24, 22], [9, 4, 24, 22]]);
  assert.match(formatOverlayAnalysis(result, GameMode.MCR, 'zh').summary, /点和22番.*自摸24番/);
  assert.match(formatOverlayAnalysis(result, GameMode.MCR, 'zh').patternLine, /番型方向.*三暗刻/);
});

test('国标不为单张高番舍掉八张宽听，牌墙将尽也不为高番主动减张', () => {
  const wide = analyzeGame(state([...tiles('111145555999', Suit.Pin), ...tiles('33', Suit.Sou)]), 'zh');
  assert.deepEqual(keys([wide.bestDiscard.tile]), ['1p']);
  assert.equal(wide.bestDiscard.ukeire, 8);
  const hand = tiles('11122233355578', Suit.Pin);
  const early = analyzeGame(state(hand), 'zh'), late = analyzeGame(state(hand, [], { wallCount: 6 }), 'zh');
  assert.deepEqual(keys([early.bestDiscard.tile, late.bestDiscard.tile]), ['8p', '5p']);
  assert.equal(early.bestDiscard.ukeire, 7);
  assert.equal(late.bestDiscard.ukeire, 8);
  assert.match(early.bestDiscard.reason, /少等1张/);
});

test('悬浮提示唯一够番听口疑似已出完，不擅自计入未确认牌河', () => {
  const hand = [...tiles('5577889', Suit.Sou), ...tiles('335567', Suit.Pin), ...tiles('6', Suit.Sou)];
  const river = Array.from({ length: 4 }, (_, index) => ({ key: 'p4', index, side: 'right' as const,
    preview: '', glyph: '', suggested: 'p4', distance: 0 }));
  const frame = buildOverlayOutcome(null, GameMode.MCR, hand, 'zh', 'game', undefined, undefined, { river });
  assert.equal(frame.riverCheck.length, 4);
  assert.equal(frame.state.discards.length, 0);
  assert.match(frame.panel.collapsed, /4筒可能已出完/);
  assert.doesNotMatch(frame.panel.collapsed, /建议：打/);
  const checked = buildOverlayOutcome(null, GameMode.MCR, hand, 'zh', 'game', undefined, undefined,
    { river: river.map(slot => ({ ...slot, included: true })) });
  assert.equal(checked.state.discards.length, 4);
  assert.equal(checked.riverCheck, undefined);
  assert.doesNotMatch(checked.panel.collapsed, /等 4筒/);
});

test('四川备选只在有两种不同定缺牌可打时出现', () => {
  const rest = [...tiles('123456', Suit.Man), ...tiles('123578', Suit.Pin)];
  const pick = (digits: string) => analyzeGame(sichuan([...rest, ...tiles(digits, Suit.Sou)], Suit.Sou), 'zh');
  assert.equal(pick('55').alternativeDiscard, undefined);
  const { bestDiscard: best, alternativeDiscard: alt } = pick('56');
  assert.ok(best && alt);
  assert.deepEqual(keys([best.tile, alt.tile]).sort(), ['5s', '6s']);
  assert.equal(best.shantenAfter, alt.shantenAfter);
  assert.equal(best.ukeire, alt.ukeire);
});

test('手牌纠错保留相邻候选，不将待核改成自动认牌', () => {
  const face = '8'.repeat(192);
  const options = classifyGlyph(face, {}, { s2: [face, face], p1: ['8'.repeat(191)+'7'] });
  assert.equal(options.key, null);
  assert.deepEqual(options.candidates, ['s2', 'p1']);
  const box = { label: '7m', confidence: .13, x1: .1, y1: .1, x2: .2, y2: .3,
    topClasses: [{ label: '7m', confidence: .13 }, { label: '3m', confidence: .02 }] };
  const [candidate] = tableCandidates([box]);
  assert.equal(candidate.topClasses?.[1].label, '3m');
  assert.equal(photoKey(candidate, null), null);
  const near = manualBounds({ width: 1000, height: 500 }, [box,
    { ...box, x1: .1, y1: .6, x2: .3, y2: .9 }], .45, .75);
  assert.deepEqual(Object.values(near).map(z => Math.round(z*100)), [35,60,55,90]);
  const edge = manualBounds({ width: 1000, height: 500 }, [], 0, 1);
  assert.equal(edge.x1, 0);
  assert.equal(edge.y2, 1);
});

function riverFrame() {
  const width = 1600, height = 1000;
  const data = new Uint8ClampedArray(width*height*4);
  const rect = (x: number, y: number, w: number, h: number) => {
    for (let j = y; j < y+h; j++) data.fill(235, (j*width+x)*4, (j*width+x+w)*4);
  };
  const scan = () => locateRiverFaces({ data, width, height });
  return { rect, scan };
}

test('游戏牌河忽略孤立动画，四家首排按可见张数计入', () => {
  const animation = riverFrame();
  animation.rect(962, 393, 64, 86);
  assert.deepEqual(animation.scan(), []);
  const { rect, scan } = riverFrame();
  rect(770, 500, 259, 85);
  rect(571, 467, 194, 86);
  rect(476, 231, 86, 192);
  rect(1038, 627, 86, 192);
  const found = scan();
  assert.deepEqual(['self','across','left','right'].map(side => found.filter(t => t.side === side).length), [4,3,4,4]);
});

test('游戏牌河按四家出牌方向换排，遇到空格不跨格或提前换排', () => {
  const { rect, scan } = riverFrame();
  rect(770, 500, 259, 85);
  rect(574, 573, 453, 85);
  rect(574, 646, 129, 85);
  rect(571, 467, 194, 86);
  rect(897, 393, 129, 86);
  rect(767, 393, 64, 86); // 第二排第三格空缺
  rect(961, 320, 65, 86);
  rect(476, 231, 86, 573);
  rect(388, 231, 86, 88);
  rect(1038, 231, 86, 573);
  rect(1126, 716, 86, 88);
  const faces = scan();
  const wrapped = (side: string, first: number) => faces.filter(f => f.side === side)
    .slice(first).map(f => [Math.round(f.x), Math.round(f.y)]);
  assert.deepEqual(wrapped('self', 4), [
    [574,573], [639,573], [704,573], [768,573], [833,573], [898,573], [963,573],
    [574,646], [639,646],
  ]);
  assert.deepEqual(wrapped('across', 3), [[961,393], [896,393]]);
  assert.deepEqual(wrapped('left', 13), [[388,231], [388,275]]);
  assert.deepEqual(wrapped('right', 13), [[1126,760], [1126,716]]);
});

test('确认空位后再判断少了哪张牌，补录的牌不改动原槽', () => {
  const slots = ['m5','m5','s2','s5','s5','s9','p2','p3','p3','p5','p9','z2','z4'].map(key => ({ key }));
  const previous = [...slots.map(s => s.key), 'z1'];
  assert.equal(reviewedHandKeys(slots, 11, '')[11], null);
  const empty = reviewedHandKeys(slots, 11, 'empty');
  assert.deepEqual(compareHandSnapshots(previous, empty as string[]), { kind: 'discard', removed: ['z1'], added: [] });
  const restored = reviewedHandKeys(slots, 11, 'z1');
  assert.equal(compareHandSnapshots(previous, restored as string[]).kind, 'unchanged');
  assert.equal(slots[11].key, 'z2');
  assert.equal(slots.length, 13);
});

test('实拍幺九字牌的番型方向与进张一致，有副露时不提示十三幺', () => {
  const hand = [...tiles('91', Suit.Pin), ...tiles('3146755', Suit.Zihai), ...tiles('9788', Suit.Sou)];
  const result = analyzeGame(state(hand), 'zh');
  assert.equal(result.shanten, 3);
  assert.deepEqual(result.suggestions.map(s => s.name), ['十三幺']);
  assert.deepEqual(keys(result.suggestions[0].missingTiles).sort(), ['1m','1s','2z','9m']);
  assert.deepEqual(keys(result.improvingDraws.map(d => d.tile)).sort(), ['1m','1s','2z','9m']);
  const thirteen = [...tiles('19', Suit.Man), ...tiles('19', Suit.Pin), ...tiles('19', Suit.Sou), ...tiles('1234567', Suit.Zihai)];
  const wait = analyzeMCR(thirteen, [], 'en')[0];
  assert.equal(wait.name, 'Thirteen Orphans');
  assert.deepEqual(wait.missingTiles, []);
  assert.match(wait.patternDetails.join(' '), /pair/);
  assert.equal(analyzeMCR(thirteen.slice(0, 10), [pong(1)], 'zh').some(s => s.name === '十三幺'), false);
});

test('悬浮续局仅计入核对的牌，重复帧不追加，跨局清除旧事实', () => {
  const hand = [...tiles('123456789', Suit.Man), ...tiles('5551', Suit.Pin)];
  const before = state([...hand, ...tiles('9', Suit.Sou)], [], { discards: tiles('1', Suit.Pin), lastTile: true });
  const river = [{ key: 'p1', index: 0, suggested: 'p1', side: 'self' as const, distance: 0, glyph: '', preview: '' }];
  const view = buildOverlayOutcome(before, GameMode.MCR, hand, 'zh', 'game', undefined, undefined, { river });
  assert.equal(view.change.kind, 'discard');
  assert.deepEqual(view.change.removed, ['s9']);
  assert.deepEqual(keys(view.state.discards), ['1p']);
  assert.equal(view.state.lastTile, null);
  assert.equal(view.result.bestDiscard, undefined);
  const confirm = (base: GameState) => buildOverlayOutcome(base, GameMode.MCR, hand, 'zh', 'game', undefined,
    undefined, { confirmedDiscard: 's9' });
  const after = confirm(before);
  assert.deepEqual(keys(after.state.discards), ['1p','9s']);
  assert.deepEqual(keys(confirm(after.state).state.discards), ['1p','9s']);
  const reread = buildOverlayOutcome(before, GameMode.MCR, hand, 'zh', 'game', undefined, undefined, {
    river: [...river, { ...river[0], included: true }], confirmedDiscard: 's9',
  });
  assert.deepEqual(keys(reread.state.discards), ['1p']);
  assert.equal(reread.result.waitingTiles.find(w => w.tile.value === 1)?.remaining, 2);
  const jumped = buildOverlayOutcome(before, GameMode.MCR, tiles('1122334455667', Suit.Sou), 'zh', 'game');
  assert.equal(jumped.resynced, true);
  assert.equal(jumped.state.discards.length, 0);
  assert.equal(jumped.state.wallCount, null);
  assert.equal(before.discards.length, 1);
});

test('悬浮详情复用逐张8番试算与第二弃牌', () => {
  const shape = [...tiles('123456', Suit.Man), ...tiles('22', Suit.Pin), ...tiles('23478', Suit.Sou)];
  const waiting = buildOverlayOutcome(null, GameMode.MCR, shape, 'zh');
  assert.match(waiting.panel.expanded, /自摸7番待核 \/ 点和5番待核/);
  assert.doesNotMatch(waiting.panel.expanded, /备选打/);
  const drawn = buildOverlayOutcome(waiting.state, GameMode.MCR, [...shape,...tiles('1', Suit.Sou)], 'zh');
  assert.equal(drawn.change.kind, 'draw');
  assert.match(drawn.panel.expanded, /备选打/);
  assert.doesNotMatch(drawn.panel.collapsed, /备选打/);
});

test('国标组合龙仍计算剩余面子、四归一与唯一待牌', () => {
  const base = [...tiles('147', Suit.Man), ...tiles('258', Suit.Pin), ...tiles('369', Suit.Sou)];
  const score = (extra: Tile[], melds: Meld[] = []) => {
    const hand = [...base, ...extra];
    const ctx: MCRContext = { seatWind: 1, roundWind: 1, winningTile: hand[hand.length - 1], lastTile: false, afterKong: false };
    return (['claim', 'selfDraw'] as WinSource[]).map(source => calculateMCRTotalFan(hand, melds, source, ctx).confirmedFan);
  };
  assert.deepEqual(score([...tiles('111', Suit.Man), ...tiles('22', Suit.Sou)]), [19, 21]);
  assert.deepEqual(score([...tiles('123', Suit.Man), ...tiles('22', Suit.Sou)]), [17, 19]);
  assert.deepEqual(score([...tiles('13', Suit.Man), ...tiles('22', Suit.Sou), ...tiles('2', Suit.Man)]), [17, 19]);
  assert.deepEqual(score(tiles('12344', Suit.Man)), [16, 18], '多面听不计单钓');
  assert.deepEqual(score(tiles('22', Suit.Sou), [chi('123', Suit.Man)]), [15, 16]);
});

test('国标有副露时逐张试算建议弃牌后的听口，清除刚才的和牌事件', () => {
  const hand = [...tiles('456789', Suit.Man), ...tiles('12345', Suit.Pin)];
  const game = state(hand, [chi('123', Suit.Man)], {
    discards: tiles('11', Suit.Pin), lastTile: true, afterKong: true, winSource: 'selfDraw', winningTile: hand[0],
  });
  const r = analyzeGame(game, 'zh');
  assert.ok(r.bestDiscard);
  assert.deepEqual(keys([r.bestDiscard.tile]), ['1p']);
  assert.equal(r.isReady, false);
  assert.deepEqual(r.waitingTiles.map(w => [w.tile.value, w.remaining,
    w.mcr?.selfDraw.confirmedFan, w.mcr?.claim.confirmedFan, w.mcr?.claim.eligibility]),
    [[2, 3, 20, 19, 'met'], [5, 3, 20, 19, 'met']]);
  assert.equal(hand.length, 11);
  assert.deepEqual(keys(game.discards), ['1p', '1p']);
  const view = formatOverlayAnalysis(r, GameMode.MCR, 'zh');
  assert.match(view.summary, /等 .*2筒.*5筒/);
  assert.ok(view.detailLines.some(line => line.includes('自摸20番')));
});

test('四川唯一合法弃牌后死听仍提示清定缺', () => {
  const hand = [...tiles('123456789', Suit.Man), ...tiles('1235', Suit.Pin), ...tiles('9', Suit.Sou)];
  const r = analyzeGame(sichuan(hand, Suit.Sou, [], { discards: tiles('555', Suit.Pin), wallCount: 43 }), 'zh');
  assert.ok(r.bestDiscard);
  assert.deepEqual(keys([r.bestDiscard.tile]), ['9s']);
  assert.equal(r.bestDiscard.ukeire, 0);
  assert.equal(r.bestDiscard.ukeireTiles, 0);
  assert.match(r.bestDiscard.reason, /定缺.*无未见进张/);
  assert.equal(r.alternativeDiscard, undefined);
  assert.equal(r.isReady, false);
  assert.deepEqual(r.waitingTiles, []);
});

test('有一副已录的杠时暗手按10至11张续局，换局或未确认不沿用', () => {
  const hand = [...tiles('123456', Suit.Man), ...tiles('2345', Suit.Pin)];
  const drawn = [...hand, ...tiles('9', Suit.Sou)];
  const entry = state(hand, [gang(1, Suit.Sou, 'concealed')], { discards: tiles('7', Suit.Pin), lastTile: true });
  assert.equal(compareHandSnapshots(keys(hand), keys(drawn)).kind, 'ambiguous');
  const frame = buildOverlayOutcome(entry, GameMode.MCR, drawn, 'zh', 'game');
  assert.equal(frame.change?.kind, 'draw');
  assert.equal(frame.state?.melds.length, 1);
  assert.equal(frame.state?.lastTile, null);
  const next = buildOverlayOutcome(frame.state, GameMode.MCR, hand, 'zh', 'game', undefined, undefined, { confirmedDiscard: 's9' });
  assert.deepEqual(keys(next.state.discards), ['7p', '9s']);
  assert.equal(next.result.bestDiscard, undefined);
  assert.equal(buildOverlayOutcome(null, GameMode.MCR, hand, 'zh').applied, false);
  assert.equal(buildOverlayOutcome(entry, GameMode.MCR, hand, 'zh', 'game', undefined, undefined,
    { newRound: true }).applied, false);
  const photo = planImportedState(entry, GameMode.MCR, hand, { fromPhoto: true, keepMelds: true });
  assert.equal(photo.melds.length, 1);
  assert.equal(photo.discards.length, 0);
  assert.equal(photo.wallCount, null);
  assert.equal(planImportedState(entry, GameMode.MCR, hand, { fromPhoto: true }).melds.length, 0);
});

test('微弯的 13 张手牌沿整排选取，留在后方的弃牌不跟入', () => {
  const row = [88, 86, 87, 85, 84, 83, 83, 83, 84, 84, 83, 81, 83]
    .map((y, i) => ({ label: '1m', confidence: .8, x1: .15 + i * .056, x2: .2 + i * .056,
      y1: y / 100 - .04, y2: y / 100 + .04 }));
  const far = { ...row[5], label: '2p', y1: .5, y2: .58 };
  assert.deepEqual(frontRow([far, ...row]), row);
});

test('整排复读只合并同一张牌的碎框，不把完整相邻牌或旁排合为一张', () => {
  const row = Array.from({ length: 13 }, (_, i) => ({
    x1: .1 + .06*i, x2: .16 + .06*i, y1: .6, y2: .68, label: '6s', confidence: .83,
  }));
  const left = { ...row[3], x2: .315, confidence: .4 };
  const right = { ...left, x1: .30, x2: .34 };
  assert.equal(fitsOneFace([left, right], row), true);
  assert.equal(fitsOneFace([row[3], row[4]], row), false);
  assert.equal(fitsOneFace([left, left], row), false);
  row[3] = left;
  const other = { ...right, y1: .31, y2: .39 };
  const crop = rowForCrops([...row, right, other], row);
  assert.equal(crop.length, 14);
  assert.equal(crop.includes(right), true);
  assert.equal(crop.includes(other), false);
});

test('实拍 42 类保留清晰原判，冲突可由同牌复读解开，花牌不自动入手', () => {
  const box = { label: '5s', confidence: .94, x1: .2, y1: .3, x2: .5, y2: .6 };
  assert.equal(photoKey(box, 's9', undefined, 42), 's5');
  assert.equal(photoKey(box, 's9', undefined, 37), 's9');
  assert.equal(photoKey({ ...box, label: '1F' }, 's9', box, 42), null);
  const conflict = { ...box, label: '7s', confidence: .83, alternative: { ...box, label: '6s', confidence: .79 } };
  assert.equal(photoKey(conflict, null, box, 42), null);
  assert.equal(photoKey(conflict, null, { ...box, label: '7s' }, 42), 's7');
});

test('漏牌重看仅推荐点选范围内的牌名，不修改原框', () => {
  const box = { x1: .25, y1: .25, x2: .5, y2: .5, label: '1p', confidence: .55 };
  const original = unpadDetection(box, 100, 100);
  assert.equal(original.x1, .125);
  assert.equal(original.x2, .5);
  const target = { x1: .1, x2: .3, y1: .1, y2: .3 };
  const hit = { ...box, ...target };
  assert.deepEqual(scaledPhotoChoices(target, [hit, { ...hit, confidence: .6 }, { ...hit, label: '0p' },
    { ...hit, label: '2m', x1: .29, x2: .49 }, { ...hit, label: '3m', x1: 0, x2: 1 }]),
    [{ label: '1p', confidence: .6 }]);
  assert.equal(box.x1, .25);
});

const riverSlotsForReview = (faces: string[]) => faces.map((key, index) => ({
  key, index, side: 'right' as const, preview: '', glyph: '', suggested: key, distance: 0,
}));

test('实机双听只有两种待牌都疑似出完才提示核对，确认后改打六筒', () => {
  const hand = [...tiles('11444', Suit.Man), ...tiles('44466789', Suit.Pin), ...tiles('9', Suit.Sou)];
  const river = riverSlotsForReview(['m1', 'm2', 'p6', 'm1', 'p6']);
  const frame = buildOverlayOutcome(null, GameMode.MCR, hand, 'zh', 'game', undefined, undefined, { river });
  assert.match(frame.panel.collapsed, /1万 \/ 6筒可能已出完/);
  assert.deepEqual(frame.riverCheck.map(s => s.index).sort(), [0, 2, 3, 4]);
  assert.equal(frame.state.discards.length, 0);
  const partial = buildOverlayOutcome(null, GameMode.MCR, hand, 'zh', 'game', undefined, undefined,
    { river: river.slice(0, -1) });
  assert.equal(partial.riverCheck, undefined);
  assert.doesNotMatch(partial.panel.collapsed, /可能已出完/);
  const checked = buildOverlayOutcome(null, GameMode.MCR, hand, 'zh', 'game', undefined, undefined,
    { river: river.map(s => ({ ...s, included: frame.riverCheck.includes(s) })) });
  assert.equal(checked.state.discards.length, 4);
  assert.deepEqual(keys([checked.result.bestDiscard.tile]), ['6p']);
});

test('实机听二筒仅自摸够番，核对三张二筒后才计和绝张', () => {
  const hand = [...tiles('12344', Suit.Man), ...tiles('456789', Suit.Sou), ...tiles('13', Suit.Pin)];
  const river = riverSlotsForReview(['p2', 'p2', 'p2']);
  const frame = buildOverlayOutcome(null, GameMode.MCR, hand, 'zh', 'game', undefined, undefined, { river });
  assert.match(frame.panel.collapsed, /2筒可能和绝张/);
  assert.deepEqual(frame.riverCheck, river);
  assert.equal(frame.state.discards.length, 0);
  const wait = frame.result.waitingTiles[0];
  assert.deepEqual(keys([wait.tile]), ['2p']);
  assert.equal(wait.mcr.selfDraw.eligibility, 'met');
  assert.equal(wait.mcr.claim.confirmedFan, 7);
  assert.notEqual(wait.mcr.claim.eligibility, 'met');
  const offered = buildOverlayOutcome(null, GameMode.MCR, hand, 'zh', 'game', undefined, undefined,
    { claim: { actions: ['win'], key: 'p2' } });
  assert.match(offered.panel.collapsed, /先核对番数.*点和已确认7番/s);
  assert.doesNotMatch(offered.panel.collapsed, /可和|可以和牌/);
  const checked = buildOverlayOutcome(null, GameMode.MCR, hand, 'zh', 'game', undefined, undefined,
    { river: river.map(s => ({ ...s, included: true })) });
  assert.equal(checked.state.discards.length, 3);
  assert.equal(checked.result.waitingTiles[0].mcr.claim.confirmedFan, 11);
  assert.equal(checked.result.waitingTiles[0].mcr.claim.eligibility, 'met');
});

test('碰一万会退向听，建议过但仍允许核对实际碰牌，下一局清除副露', () => {
  const hand = [...tiles('119', Suit.Man), ...tiles('59', Suit.Sou), ...tiles('2445588', Suit.Pin), ...tiles('3', Suit.Zihai)];
  const offer = buildOverlayOutcome(null, GameMode.MCR, hand, 'zh', 'game', undefined, undefined,
    { claim: { actions: ['pong'], key: 'm1' } });
  assert.match(offer.panel.collapsed, /建议过.*离听牌更远/s);
  assert.equal(offer.state.melds.length, 0);
  assert.equal(offer.claimOptions.length, 1);
  const [pong] = offer.claimOptions;
  assert.equal(pong.type, 'pong');
  assert.deepEqual(keys(pong.tiles), ['1m', '1m', '1m']);
  const open = buildOverlayOutcome(offer.state, GameMode.MCR, hand.slice(2), 'zh', 'game', undefined, undefined,
    { visibleMelds: [pong] });
  assert.deepEqual(keys([open.result.bestDiscard.tile]), ['3z']);
  const after = buildOverlayOutcome(open.state, GameMode.MCR, hand.slice(2, -1), 'zh', 'game', undefined, undefined,
    { visibleMelds: [pong] });
  assert.equal(after.state.melds.length, 1);
  assert.equal(after.result.bestDiscard, undefined);
  const twoMelds = state(tiles('2445588', Suit.Pin), [pong, chi('456', Suit.Sou)]);
  const fresh = buildOverlayOutcome(twoMelds, GameMode.MCR, hand, 'zh', 'game');
  assert.equal(fresh.state.melds.length, 0);
});

test('吃三万成清龙后打西，手动确认吃法才记入副露', () => {
  const hand = [...tiles('12456789', Suit.Man), ...tiles('45', Suit.Sou), ...tiles('22', Suit.Pin), ...tiles('3', Suit.Zihai)];
  const offer = buildOverlayOutcome(null, GameMode.MCR, hand, 'zh', 'game', undefined, undefined,
    { claim: { actions: ['chi'], key: 'm3' } });
  assert.match(offer.panel.collapsed, /建议吃1万 2万 3万.*然后打西.*未见8张够番/s);
  const meldOptions = offer.claimOptions;
  const pending = buildOverlayOutcome(offer.state, GameMode.MCR, hand.slice(2), 'zh', 'game', undefined, undefined,
    { meldOptions });
  assert.equal(pending.applied, false);
  assert.deepEqual(pending.meldOptions.map(m => keys(m.tiles)), [['1m', '2m', '3m']], '一二万移出，不能继续显示吃三四五万');
  const confirmedMeld = pending.meldOptions.find(m => m.tiles[0].value === 1);
  const checked = buildOverlayOutcome(offer.state, GameMode.MCR, hand.slice(2), 'zh', 'game', undefined, undefined,
    { confirmedMeld });
  assert.equal(checked.state.melds.length, 1);
  assert.deepEqual(keys([checked.result.bestDiscard.tile]), ['3z']);
});

test('补杠前三筒仍在手里，叠上去后不把少的一张记成弃牌或沿用旧碰', () => {
  const concealed = [...tiles('345799', Suit.Sou), ...tiles('5678', Suit.Pin)];
  const exposed = { id: 'p3', type: 'pong' as const, tiles: tiles('333', Suit.Pin) };
  const hand = [...concealed, ...tiles('3', Suit.Pin)];
  const before = buildOverlayOutcome(null, GameMode.MCR, hand, 'zh', 'game', undefined, undefined,
    { visibleMelds: [exposed], claim: { actions: ['kong'], key: null } });
  assert.match(before.panel.collapsed, /可补杠 3筒/);
  const kong = { id: 'k3', type: 'gang' as const, kongKind: 'exposed' as const, tiles: tiles('3333', Suit.Pin) };
  const after = buildOverlayOutcome(before.state, GameMode.MCR, concealed, 'zh', 'game', undefined, undefined,
    { visibleMelds: [kong], confirmedDiscard: 'p3' });
  assert.equal(after.state.melds[0].type, 'gang');
  assert.equal(after.state.discards.length, 0);
  assert.notEqual(after.change?.kind, 'discard');
  const unrelated = buildOverlayOutcome(after.state, GameMode.MCR, tiles('1123477889', Suit.Man), 'zh', 'game',
    undefined, undefined, { exposedCount: 1 });
  assert.equal(unrelated.applied, false);
  assert.equal(unrelated.previous, null);
  assert.equal(unrelated.needsMeld, true);
});

test('七对听白，游戏给出和牌按钮时显示点和已确认30番', () => {
  const hand = [...tiles('3344', Suit.Man), ...tiles('44', Suit.Sou), ...tiles('22', Suit.Pin), ...tiles('11445', Suit.Zihai)];
  const offer = buildOverlayOutcome(null, GameMode.MCR, hand, 'zh', 'game', undefined, undefined,
    { claim: { actions: ['win'], key: 'z5' } });
  assert.match(offer.panel.collapsed, /游戏可和 白.*点和已确认30番/s);
  assert.equal(offer.state.hand.length, 13);
});

test('实机吃345万后第一张暗手抬高，整行仍从同一条竖缝起算', () => {
  const w = 1600, h = 1000;
  const data = new Uint8ClampedArray(w * h * 4);
  const paint = (left: number, top: number, right: number, bottom: number, color: number[]) => {
    for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) data.set(color, 4 * (w * y + x));
  };
  const face = [248, 227, 182, 255];
  paint(92, 884, 200, 952, face);
  for (const x of [203, 294]) {
    paint(x, 860, x + 89, 975, face);
    paint(x, 976, x + 89, 990, [65, 154, 18, 255]);
  }
  for (let i = 0; i < 10; i++) paint(386 + 99 * i, 860, 482 + 99 * i, 996, face);
  paint(1413, 860, 1508, 996, face);
  const before = scanHandSlots(data, w, h, 4);
  paint(386, 807, 482, 943, face);
  paint(386, 944, 482, 996, [0, 0, 0, 255]);
  const raised = scanHandSlots(data, w, h, 4);
  assert.equal(raised.length, 11);
  assert.equal(raised[0].top, 807);
  assert.deepEqual(raised.map(s => s.center), before.map(s => s.center));
});

test('最后一局，吃345万再碰九条，打八条后六筒点和8番', () => {
  const chow = chi('345', Suit.Man);
  const pair = tiles('77', Suit.Man);
  const pin = tiles('45', Suit.Pin);
  const before = [...pair, ...tiles('567899', Suit.Sou), ...pin];
  const ask = buildOverlayOutcome(null, GameMode.MCR, before, 'zh', 'game', undefined, undefined,
    { visibleMelds: [chow], claim: { actions: ['pong'], key: 's9' } });
  assert.match(ask.panel.collapsed, /建议碰9条.*然后打8条/s);
  const visibleMelds = [chow, ask.claimOptions[0]];
  const turn = [...pair, ...tiles('5678', Suit.Sou), ...pin];
  const drawn = buildOverlayOutcome(ask.state, GameMode.MCR, turn, 'zh', 'game', undefined, undefined, { visibleMelds });
  assert.equal(drawn.state.hand.length, 8);
  assert.match(drawn.note, /打 8条/);
  const claim = { actions: ['win' as const], key: 'p6' };
  const conflict = buildOverlayOutcome(drawn.state, GameMode.MCR, turn, 'zh', 'game', undefined, undefined,
    { visibleMelds, claim });
  assert.equal(conflict.applied, false);
  assert.match(conflict.note, /张数不符/);
  const win = buildOverlayOutcome(drawn.state, GameMode.MCR, [...pair, ...tiles('567', Suit.Sou), ...pin],
    'zh', 'game', undefined, undefined, { visibleMelds, claim });
  assert.equal(win.state.hand.length, 7);
  assert.match(win.panel.collapsed, /游戏可和 6筒.*点和已确认8番/s);
});

test('七星不靠与全不靠可并列，任选牌不等于全部必补，吃后不再建议', () => {
  const body = [...tiles('147', Suit.Man), ...tiles('258', Suit.Pin)];
  const honors = tiles('1234567', Suit.Zihai);
  const stars = analyzeGame(state([...body, ...honors]), 'zh');
  assert.deepEqual(keys(stars.waitingTiles.map(w => w.tile)), ['3s', '6s', '9s']);
  assert.equal(stars.suggestions[0].name, '七星不靠');
  assert.equal(stars.suggestions[0].missingCount, 1);
  assert.deepEqual(stars.suggestions[0].missingTiles, []);
  assert.match(stars.suggestions[0].patternDetails.join(' '), /3条、6条、9条.*任选1种/);
  const both = [...body, ...tiles('3', Suit.Sou), ...honors.slice(0, 6)];
  const routes = analyzeMCR(both, [], 'zh');
  assert.deepEqual(routes.map(s => s.name), ['七星不靠', '全不靠']);
  assert.deepEqual(keys(routes[0].missingTiles), ['7z']);
  assert.match(routes[1].patternDetails.join(' '), /6条、9条.*任选1种/);
  const discard = analyzeGame(state([...both, ...tiles('3', Suit.Sou)]), 'zh');
  assert.match(formatOverlayAnalysis(discard, GameMode.MCR, 'zh').patternLine, /七星不靠/);
  const complete = analyzeGame(state([...body, ...tiles('3', Suit.Sou), ...honors]), 'zh');
  assert.equal(complete.isWinning, true);
  assert.equal(complete.suggestions[0].missingCount, undefined);
  assert.ok(!analyzeMCR(both.slice(3), [chi('123', Suit.Man)], 'zh').some(s => /不靠|十三幺/.test(s.name)));
});

test('高番方向只作潜力，九莲的13张底牌另等最后一张，连七对要连续', () => {
  const nine = analyzeMCR(tiles('1112345678999', Suit.Man), [], 'zh').find(s => s.name === '九莲宝灯');
  assert.equal(nine?.missingCount, 1);
  assert.deepEqual(nine?.missingTiles, []);
  const near = analyzeMCR([...tiles('111234567899', Suit.Man), ...tiles('4', Suit.Pin)], [], 'zh');
  const direction = near.find(s => s.name === '九莲宝灯');
  assert.deepEqual(keys(direction.missingTiles), ['9m']);
  assert.equal(direction.missingCount, 2);
  const pairs = analyzeMCR(tiles('1122334455667', Suit.Man), [], 'zh').find(s => s.name === '连七对');
  assert.deepEqual(keys(pairs.missingTiles), ['7m']);
  assert.equal(analyzeMCR(tiles('1112345678', Suit.Man), [pong(9)], 'zh').some(s => s.name === '九莲宝灯'), false);
});

test('北风北局末手有四对，七对可任选三种配对，不将五种字牌当成七星或十三幺', () => {
  const end = [...tiles('33446', Suit.Man), ...tiles('11', Suit.Pin), ...tiles('123347', Suit.Zihai)];
  const r = analyzeGame(state(end), 'zh');
  assert.equal(r.shanten, 2);
  assert.ok(!r.suggestions.some(s => /不靠|十三幺|九莲/.test(s.name)));
  const pairs = r.suggestions.find(s => s.name === '七对');
  assert.equal(pairs.missingCount, 3);
  assert.deepEqual(pairs.missingTiles, []);
  assert.match(pairs.patternDetails.join(' '), /已有4对.*任选3种/);
  const short = formatOverlayAnalysis(r, GameMode.MCR, 'zh').summary;
  assert.match(short, /七对方向.*还需3张成牌/);
});

console.log(`\n${passed} 项守卫通过，${failed} 项失败。`);
if (failed > 0) process.exitCode = 1;
