
import React from 'react';
import { AnalysisResult, GameMode, Language, Suit, Tile } from '../types';
import { SUIT_LABELS, TEXT } from '../constants';
import TileUI from './TileUI';
import { pushOverlayText, readOverlayStatus } from '../utils/gameOverlay';
import { improvementExample, overlayTileText, waitSummary, type formatPhotoPanel } from '../utils/overlayFormatter';

type PhotoPanel = ReturnType<typeof formatPhotoPanel>;

interface Props {
  result: AnalysisResult | null;
  lang: Language;
  onClose: () => void;
  photoPanel?: PhotoPanel | null;
  onPhotoPublished?: (panel: PhotoPanel) => void;
}

// A still image never starts screen recording. An already active panel can show the same summary.
const PhotoCopilot = ({ panel, lang, onPublished }: { panel: PhotoPanel; lang: Language; onPublished?: (panel: PhotoPanel) => void }) => {
  const [running, setRunning] = React.useState(false);
  const [sent, setSent] = React.useState(false);
  const zh = lang === 'zh';
  React.useEffect(() => { void readOverlayStatus().then(s => setRunning(s.running)); }, []);
  return <section className="rounded-2xl bg-[#1F2A44] text-white p-3">
    <details>
      <summary className="cursor-pointer font-bold text-sm py-3">{zh ? '查看实拍摘要' : 'Photo summary'}</summary>
      <p className="text-sm whitespace-pre-line">{panel.collapsed}</p>
    </details>
    <p className="text-xs mt-1 text-blue-100">{panel.observation}</p>
    {running && <button type="button" className="mt-2 min-h-11 rounded-lg bg-[#CCFF00] text-black px-3 py-2 text-xs font-bold"
      disabled={sent} onClick={async () => {
        if (await pushOverlayText(panel)) { onPublished?.(panel); setSent(true); }
        else setRunning(false);
      }}>{sent ? (zh ? '已发送，切到其他应用即可查看' : 'Sent. Switch apps to view it.') :
        (zh ? '显示在当前悬浮窗' : 'Show in active overlay')}</button>}
  </section>;
};

const AnalysisResultModal: React.FC<Props> = ({ result, lang, onClose, photoPanel, onPhotoPublished }) => {
  if (!result) return null;
  const t = TEXT[lang];
  const zh = lang === 'zh';
  const mcr = result.mode === GameMode.MCR;
  const beforeDraw = result.improvingDraws !== undefined;
  const best = beforeDraw ? undefined : result.bestDiscard;
  const suggestions = !result.isWinning && best?.improvement
    ? result.suggestions.filter(s => s.missingCount != null) : result.suggestions;
  const alternative = best && result.alternativeDiscard;
  const waits = result.waitingTiles;
  const live = waits.filter(w => w.remaining > 0);
  const draws = result.improvingDraws;
  const gaps = [...new Set(live.flatMap(w => w.mcr?.missingContext ?? []))];
  const tileName = (tile: Tile) => zh ? overlayTileText(tile) : tile.suit === Suit.Zihai
    ? ['East', 'South', 'West', 'North', 'White', 'Green', 'Red'][tile.value - 1]
    : `${tile.value} ${SUIT_LABELS.en[tile.suit]}`;
  const names = (tiles: { tile: Tile }[]) => tiles.map(item => tileName(item.tile)).join(zh ? '、' : ', ');
  const distance = (n: number) => zh ? `还差 ${n} 步听牌` : `${n} step${n === 1 ? '' : 's'} from ready`;
  const counts = (option: NonNullable<typeof best>) => zh
    ? `${option.ukeireTiles} 种有用牌，未见 ${option.ukeire} 张`
    : `${option.ukeireTiles} useful tile types, ${option.ukeire} unseen`;
  const options = (items: { tile: Tile }[]) => names(items.slice(0, 4)) +
    (items.length > 4 ? (zh ? ` 等 ${items.length} 种` : ` and ${items.length - 4} more`) : '');
  const headline = () => {
    if (result.status === 'invalid') return zh ? '请检查输入的牌' : 'Check your tiles';
    if (result.status === 'incomplete') return zh ? '请先补齐手牌' : 'Complete your hand first';
    if (result.isWinning) {
      if (!mcr) return zh ? '牌型已成，核对计番' : 'Complete shape · check the score';
      if (result.mcrEligibility === 'met') return zh ? '牌型已成，已达 8 番' : 'Complete shape · 8-fan minimum met';
      if (result.mcrEligibility === 'unmet') return zh ? '牌型已成，但不足 8 番' : 'Complete shape · below 8 fan';
      return zh ? '牌型已成，先核对 8 番' : 'Complete shape · check the 8-fan minimum';
    }
    if (best) return (photoPanel ? (zh ? '若轮到你，打 ' : 'If your turn, discard ') : (zh ? '建议打 ' : 'Discard ')) + tileName(best.tile);
    if (result.status === 'deadWait') return zh ? '等的牌都已见完' : 'No copies of your waits remain';
    if (live.length) return waitSummary(live, lang, tileName);
    if (result.improvingDrawsNote) return zh ? '还需清完定缺花色' : 'Void suit tiles remain';
    return result.shanten > 0 ? distance(result.shanten) : (zh ? '摸牌后再分析' : 'Recheck after drawing');
  };
  const card = 'bg-white border border-blue-100 rounded-2xl p-3';
  const disclosure = 'cursor-pointer min-h-11 py-3 text-sm font-bold text-[#1A237E]';

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#1A237E]/40 backdrop-blur-md p-2 sm:p-4 animate-fade-in">
      <div role="dialog" aria-modal="true" aria-labelledby="result-title"
        className="bg-white w-full max-w-2xl rounded-3xl border-2 border-black shadow-neu overflow-hidden max-h-[95vh] supports-[height:100dvh]:max-h-[95dvh] flex flex-col animate-pop">
        <header className="flex items-center justify-between shrink-0 pl-4 pr-2 py-1 border-b border-gray-100">
          <h2 id="result-title" className="font-black text-[#1A237E]">{t.analysisTitle}</h2>
          <button type="button" onClick={onClose} aria-label={zh ? '关闭' : 'Close'}
            className="w-11 h-11 rounded-full hover:bg-gray-100 text-gray-600 font-bold text-2xl">&times;</button>
        </header>
        <div className="overflow-y-auto overscroll-contain p-3 sm:p-4 space-y-3 bg-gray-50 text-sm text-slate-700 break-words">
          <section className="bg-[#1A237E] rounded-2xl p-3 sm:p-4 text-white flex items-center gap-3">
            {best && !result.isWinning && <div className="w-14 sm:w-16 shrink-0"><TileUI tile={best.tile} size="responsive" highlight /></div>}
            <div className="min-w-0 space-y-1">
              <h3 className="text-xl sm:text-2xl font-black text-[#CCFF00]">{headline()}</h3>
              {result.isWinning && <p className="font-bold">
                {mcr && result.scoreEstimate != null
                  ? (zh ? `可确认 ${result.scoreEstimate} 番` : `${result.scoreEstimate} confirmed fan`)
                  : result.suggestions[0]?.scoreText}
                {!mcr && <span className="block mt-1 text-sm text-blue-100">
                  {zh ? '按 16 倍封顶计算，请以本桌约定为准。' : 'Capped at 16×. Your table may use a different cap.'}
                </span>}
                {result.contextPending && (zh ? ' · 还有和牌信息待核对' : ' · Check missing win details')}
              </p>}
              {best && <>
                {result.isWinning && <p className="font-bold">{zh ? '若不能和，可继续打 ' : 'If unable to win, consider discarding '}{tileName(best.tile)}</p>}
                <p className="font-bold whitespace-pre-line">{live.length
                  ? waitSummary(live, lang, tileName)
                  : best.shantenAfter > 0 ? distance(best.shantenAfter) : null}</p>
                {(!mcr || !live.length) && <p>{best.improvement && (zh ? '改善牌形共 ' : 'Shape improvements: ')}{counts(best)}</p>}
                {best.reason && <p className="text-blue-100">{best.reason === '优先降低向听，同向听比较进张'
                  ? '先尽快听牌，速度相同时多留有用牌。'
                  : best.reason === 'Minimize shanten, then maximize improving draws'
                    ? 'Get closer to ready, then keep more useful draws.' : best.reason}</p>}
                {best.improvement && <p>
                  {best.improvement.pattern && (zh ? `${best.improvement.pattern}方向 · ` : `Aim for ${best.improvement.pattern} · `)}
                  {improvementExample(best.improvement, lang, tileName)}
                </p>}
              </>}
              {beforeDraw && !waits.length && !!draws?.length && <p>{zh ? '留意 ' : 'Look for '}{options(draws)}</p>}
              {beforeDraw && !waits.length && <p className="text-blue-100">{zh ? '摸牌后再看打哪张。' : 'Draw before choosing a discard.'}</p>}
              {mcr && !!live.length && <p className="text-blue-100">{zh ? '凑齐牌型后，国标还要满 8 番才能和。' : 'A complete shape still needs 8 fan for an MCR win.'}</p>}
            </div>
          </section>

          {(result.warnings.length > 0 || result.improvingDrawsNote) && <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-amber-900 space-y-1">
            {result.warnings.map((warning, i) => <p key={i}>{warning}</p>)}
            {result.improvingDrawsNote && <p>{result.improvingDrawsNote}</p>}
          </div>}

          {!!waits.length && <section className="space-y-2">
            <h3 className="font-black text-[#1A237E]">{best ? (zh ? '打出后等哪些牌' : 'Waits after discarding') : t.waits}</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {waits.map(({ tile, remaining, mcr: score }, i) =>
                <div key={i} className={card + ' flex items-center gap-2 flex-wrap'}>
                  <div className="w-9 shrink-0"><TileUI tile={tile} size="responsive" /></div>
                  <div className="mr-auto">
                    <strong className="text-[#1A237E]">{tileName(tile)}</strong>
                    {score?.pattern && <p className="text-xs text-blue-800">{score.pattern}{zh ? '方向' : ' potential'}</p>}
                    <p className="text-xs">{remaining ? (zh ? `未见 ${remaining} 张` : `${remaining} unseen`) : (zh ? '已见完' : 'Exhausted')}</p>
                  </div>
                  {score && (remaining > 0) && <div className="text-xs leading-5 font-bold">
                    {(['selfDraw', 'claim'] as const).map(source => {
                      const { confirmedFan, eligibility } = score[source];
                      const met = eligibility === 'met';
                      return <p key={source} className={met ? 'text-green-700' : 'text-amber-800'}>
                        {zh ? `${source === 'selfDraw' ? '自摸' : '点和'} ${confirmedFan} 番 · ${met ? '已达' : eligibility === 'unmet' ? '不足' : '待核'}`
                          : `${source === 'selfDraw' ? 'Draw' : 'Claim'} ${confirmedFan} fan · ${met ? 'met' : eligibility === 'unmet' ? 'below' : 'check'}`}
                      </p>;
                    })}
                  </div>}
                </div>)}
            </div>
            {!!gaps.length && <p className="text-xs leading-5 text-amber-800">{zh
              ? `只列已确认的番数。待核时，请补充${gaps.join('、')}。`
              : `Confirmed fan only. For unverified waits, check ${gaps.join(', ')}.`}</p>}
          </section>}

          {beforeDraw && !waits.length && <section className="space-y-2">
            <h3 className="font-black text-[#1A237E]">{zh ? '摸到哪些牌有帮助' : 'Useful draws'}</h3>
            {draws?.length ? <div className="flex flex-wrap gap-2">
              {draws.map(({ tile, remaining, shantenAfter }, i) =>
                <div key={i} className="flex flex-col items-center bg-white rounded-xl border border-blue-100 p-2 text-xs gap-1">
                  <div className="w-9"><TileUI tile={tile} size="responsive" /></div>
                  <b>{tileName(tile)}</b>
                  <span>{zh ? `未见 ${remaining} 张` : `${remaining} unseen`}</span>
                  {!result.improvingDrawsNote && <span className="text-green-700">{shantenAfter > 0
                    ? (zh ? `还差 ${shantenAfter} 步` : `${shantenAfter} to ready`)
                    : shantenAfter === 0 ? (zh ? '可听牌' : 'Ready') : (zh ? '牌型可成' : 'Complete shape')}</span>}
                </div>)}
            </div> : <p>{zh ? '暂未找到能直接改善牌型的牌。' : 'No immediate improvement found.'}</p>}
          </section>}
          {(best || waits.length > 0 || !!draws?.length) && <p className="text-xs text-gray-600">
            {zh ? '未见张数按已记录的牌计算，不代表牌墙里还剩这么多张。' : 'Unseen counts exclude recorded tiles. Some copies may be in other hands.'}
          </p>}
          {alternative && <details className="bg-white border border-blue-100 rounded-2xl px-3">
            <summary className={disclosure}>
              {zh ? '备选打 ' : 'Also consider discarding '}{tileName(alternative.tile)} · {counts(alternative)}
            </summary>
            <div className="flex gap-3 items-center pb-3">
              <div className="w-9 shrink-0"><TileUI tile={alternative.tile} size="responsive" /></div>
              <div>
                {alternative.shantenAfter > 0 && <p>{distance(alternative.shantenAfter)}</p>}
                <p>{alternative.reason}</p>
              </div>
            </div>
          </details>}
          {photoPanel && <PhotoCopilot panel={photoPanel} lang={lang} onPublished={onPhotoPublished} />}

          {!!suggestions.length && <section className="space-y-2">
            <h3 className="font-black text-[#1A237E]">{result.isWinning
              ? (zh ? '本次计番明细' : 'Scoring details')
              : (zh ? '可考虑的方向 · 尚未计番' : 'Potential patterns · not yet scored')}</h3>
            {result.isWinning && !mcr && <p>{zh ? '仅按这次和牌估算，未结算整局。' : 'Single win estimate, excluding full settlement.'}</p>}
            {suggestions.map((sug, i) => (
              <details key={i} open={!!result.isWinning} className="rounded-xl border border-gray-100 bg-white px-3">
                <summary className={disclosure}>
                  {sug.name}
                  {!result.isWinning && sug.name !== t.huaZhu && (zh ? ' · 潜力' : ' · potential')}
                  {' '}<span className="text-pink-700">{sug.scoreText || `${sug.fan} ${t.fan}`}</span>
                  {sug.missingCount != null && <span className="text-xs font-medium"> {zh
                    ? `· 还需${sug.missingCount}张成牌` : `· ${sug.missingCount} more to complete`}</span>}
                </summary>
                <div className="space-y-2 pb-3">
                  <div className="flex flex-wrap gap-1">
                    {sug.patternDetails.filter(detail => !/^(未记录|Not recorded)[:：]\s*$/i.test(detail)).map((detail, j) =>
                      <span key={j} className="text-xs leading-5 bg-blue-50 text-blue-900 px-2 py-1 rounded">{detail}</span>)}
                  </div>
                  {!!sug.missingTiles.length && <div className="flex items-center flex-wrap gap-1">
                    <span className="text-xs">{sug.missingCount == null ? `${t.missing} ${sug.missingTiles.length}`
                      : zh ? '必需牌' : 'Required tiles'}</span>
                    {sug.missingTiles.map((tile, j) =>
                      <div key={j} className="w-8"><TileUI tile={tile} size="responsive" /></div>)}
                  </div>}
                </div>
              </details>))}
          </section>}
          {result.scoreNote && <details className="px-1">
            <summary className={disclosure}>{zh ? '计番规则和限制' : 'Scoring rules and limits'}</summary>
            <p className="text-xs leading-5">{result.scoreNote}</p>
          </details>}
        </div>
        <footer className="px-3 py-2 bg-white border-t border-gray-100 shrink-0">
          <button type="button" onClick={onClose} className="w-full bg-[#1A237E] text-white min-h-11 rounded-xl font-bold active:scale-[0.98] transition-all">
            {t.backToGame}
          </button>
        </footer>
      </div>
    </div>
  );
};

export default AnalysisResultModal;
