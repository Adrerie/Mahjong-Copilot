
import React from 'react';
import { AnalysisResult, GameMode, Language } from '../types';
import { TEXT } from '../constants';
import TileUI from './TileUI';
import { pushOverlayText, readOverlayStatus } from '../utils/gameOverlay';
import type { formatPhotoPanel } from '../utils/overlayFormatter';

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
    <p className="text-sm font-bold whitespace-pre-line">{panel.collapsed}</p>
    <p className="text-xs mt-1 text-blue-100">{panel.observation}</p>
    {running && <button type="button" className="mt-2 rounded-lg bg-[#CCFF00] text-black px-3 py-2 text-xs font-bold"
      disabled={sent} onClick={async () => {
        if (await pushOverlayText(panel)) { onPublished?.(panel); setSent(true); }
        else setRunning(false);
      }}>{sent ? (zh ? '已显示在悬浮窗' : 'Shown in overlay') :
        (zh ? '显示在当前悬浮窗' : 'Show in active overlay')}</button>}
  </section>;
};

const AnalysisResultModal: React.FC<Props> = ({ result, lang, onClose, photoPanel, onPhotoPublished }) => {
  if (!result) return null;
  const t = TEXT[lang];

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#1A237E]/40 backdrop-blur-md p-2 sm:p-4 animate-fade-in">
      <div className="bg-white w-full max-w-2xl rounded-3xl border-2 border-black shadow-neu overflow-hidden max-h-[95vh] flex flex-col animate-pop">
        
        {/* Header */}
        <div className="p-4 sm:p-5 bg-white border-b-2 border-gray-100 flex justify-between items-center shrink-0">
          <div>
              <h2 className="text-2xl font-black text-[#1A237E]">{t.analysisTitle}</h2>
              <div className="flex gap-2 mt-1">
                 <span className={`px-2 py-0.5 rounded text-xs font-black border border-black shadow-[1px_1px_0_0_#000]
                    ${result.isReady ? 'bg-[#CCFF00] text-black' : 'bg-gray-100 text-gray-500'}
                `}>
                  {result.status === 'invalid' ? (lang === 'zh' ? '输入无效' : 'Invalid input') :
                   result.status === 'incomplete' ? (lang === 'zh' ? '牌数未齐' : 'Incomplete hand') :
                   result.status === 'deadWait' ? (lang === 'zh' ? '死叫（无剩余待牌）' : 'Dead wait (no copies left)') :
                   result.isWinning ? (lang === 'zh'
                      ? '成牌（参考计番）'
                      : 'Complete shape (reference score)') :
                   result.isReady
                     ? (result.mode === GameMode.MCR
                       ? (lang === 'zh' ? '结构听牌' : 'Shape tenpai')
                       : t.ready)
                     : result.shanten !== null ? `${result.shanten} ${t.shanten}` : '—'}
                </span>
                {result.warnings.filter(w => !w.startsWith('和牌来源未知') && !w.startsWith('Win source unknown')).map((w, idx) => (
                   <span key={idx} className="bg-[#FF006E] text-white text-xs font-bold px-2 py-0.5 rounded transform -rotate-1">
                     {w}
                   </span>
                ))}
              </div>
          </div>
          <button onClick={onClose} className="w-8 h-8 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-600 font-bold text-xl leading-none flex items-center justify-center pb-1">&times;</button>
        </div>

        <div className="p-4 sm:p-6 overflow-y-auto space-y-6 no-scrollbar bg-gray-50/50">
          {photoPanel && <PhotoCopilot panel={photoPanel} lang={lang} onPublished={onPhotoPublished} />}
          
          {/* 1. Best Discard Section */}
          {result.bestDiscard && (
            <div className="flex flex-col sm:flex-row gap-4 bg-white p-4 rounded-2xl border border-blue-100 shadow-sm relative overflow-hidden">
               <div className="absolute right-0 top-0 w-32 h-32 bg-blue-50 rounded-full blur-2xl opacity-50 -translate-y-1/2 translate-x-1/3"></div>
               
               <div className="flex flex-col items-center sm:items-start min-w-[100px] gap-2 z-10">
                   <span className="text-xs font-black text-[#1A237E] uppercase tracking-wider bg-blue-50 px-2 py-1 rounded">
                     {result.isWinning && result.mode === GameMode.MCR
                       ? (lang === 'zh' ? '暂不能确认起和：续打备选' : 'Win unverified: discard alternative')
                       : t.recDiscard}
                   </span>
                   <div className="w-16 sm:w-20">
                      <TileUI tile={result.bestDiscard.tile} size="responsive" highlight />
                   </div>
               </div>
               
               <div className="flex-1 flex flex-col justify-center text-center sm:text-left z-10">
                   <p className="text-[#37474F] font-bold text-sm sm:text-base leading-relaxed mb-1">
                     {result.isWinning && result.mode === GameMode.MCR
                       ? (lang === 'zh' ? '先核对国标8番起和条件；若当前不能和，可参考继续打的建议。' : 'Check the 8-fan win requirement first. If you cannot win, consider this continuation.')
                       : result.bestDiscard.reason || t.discardHint}
                   </p>
                   <div className="mt-2 inline-flex items-center gap-2 self-center sm:self-start bg-green-50 text-green-700 px-3 py-1 rounded-lg border border-green-100">
                       <span className="text-xs font-bold uppercase">{t.efficiency}</span>
                       <span className="font-mono font-black">{lang === 'zh'
                         ? `${result.bestDiscard.ukeireTiles}种 · 未见${result.bestDiscard.ukeire}张`
                         : `${result.bestDiscard.ukeireTiles} kinds · ${result.bestDiscard.ukeire} unseen`}</span>
                   </div>
               </div>
            </div>
          )}

          {/* For a 13-tile state there is no legal discard decision yet. Show useful draw directions. */}
          {result.improvingDraws && (
            <div className="bg-white p-4 rounded-2xl border border-blue-100 shadow-sm space-y-2">
              <h3 className="text-sm font-black text-[#1A237E]">
                {result.isReady
                  ? (lang === 'zh' ? '13张手牌：已听牌（待牌在前）' : '13 tiles: tenpai (waits first)')
                  : (lang === 'zh' ? '13张手牌：进张方向' : '13 tiles: useful draws')}
              </h3>
              <p className="text-xs text-gray-600">
                {lang === 'zh'
                  ? '下列数字是未见张数。摸到第 14 张后再分析弃牌。'
                  : 'Counts show unseen copies. Analyze discards after drawing the 14th tile.'}
                {result.mode === GameMode.MCR && (lang === 'zh'
                  ? '「结构待牌」只说明牌型能完成，还要核对 8 番起和条件。'
                  : 'A shape wait still needs an 8-fan check.')}
              </p>
              {result.improvingDrawsNote && (
                <p className="text-xs text-amber-800 bg-amber-50 p-2 rounded-lg">{result.improvingDrawsNote}</p>
              )}
              {result.improvingDraws.length ? (
                <div className="flex flex-wrap gap-2">
                  {result.improvingDraws.map(({ tile, remaining, shantenAfter, completesHand }, index) => (
                    <div key={index} className={'flex flex-col items-center gap-1 rounded-lg p-2 w-16 ' + (completesHand ? 'border-2 border-[#CCFF00] bg-lime-50' : 'border border-gray-100')}>
                      <div className="w-9"><TileUI tile={tile} size="responsive" /></div>
                      <span className="text-[10px] text-gray-600">{remaining}{lang === 'zh' ? '张未见' : ' unseen'}</span>
                      <span className={completesHand ? 'text-[10px] font-bold text-[#1A237E]' : 'text-[10px] text-gray-400'}>{completesHand ? (result.mode === GameMode.MCR
                        ? (lang === 'zh' ? '结构待牌' : 'Shape wait')
                        : (lang === 'zh' ? '待牌·摸到成和' : 'Wait: completes hand')) : (shantenAfter < 0 ? (lang === 'zh' ? '结构成牌' : 'Shape complete') : `${shantenAfter}${lang === 'zh' ? '向听' : ' shanten'}`)}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-gray-500">
                  {lang === 'zh' ? '当前没有可确认的直接改善进张，或仍需先处理四川定缺；摸入新牌后重新分析。' : 'No confirmed immediate improvement, or void-suit handling remains. Reanalyze after drawing.'}
                </p>
              )}
            </div>
          )}

          {/* 2. Target Patterns (List View) */}
          <div className="space-y-3">
             <div className="flex justify-between items-end px-1">
                 <h3 className="text-gray-400 text-xs font-black uppercase tracking-wider">{t.targetPatterns}</h3>
                 <span className="text-[10px] text-gray-400 font-bold uppercase">
                   {!result.isWinning
                     ? (lang === 'zh' ? '潜力参考，尚未计入' : 'Potential only, not yet scored')
                     : result.mode === GameMode.Sichuan
                     ? (lang === 'zh' ? '单次和牌参考（非整局结算）' : 'Single win reference (not settlement)')
                     : t.totalFan}
                 </span>
             </div>
             
             {result.suggestions.length === 0 && (
                <div className="text-center py-8 text-gray-400 text-sm italic bg-white rounded-xl border border-dashed border-gray-200">
                    {lang === 'zh' ? '当前没有可展示的参考番型。' : 'No reference patterns available.'}
                </div>
             )}

             {result.suggestions.map((sug, idx) => (
                 <div key={idx} className="bg-white rounded-xl p-3 border border-gray-100 shadow-sm hover:shadow-md transition-shadow flex flex-col gap-3">
                     
                     {/* Top Row: Name and Score */}
                     <div className="flex justify-between items-start border-b border-gray-50 pb-2">
                         <div className="flex items-start gap-2">
                            <div className="bg-[#1A237E] text-white w-5 h-5 mt-0.5 rounded flex items-center justify-center text-[10px] font-bold">
                                {idx + 1}
                            </div>
                            <div>
                                <span className="font-bold text-[#1A237E] block leading-tight">{sug.name}
                                  {!result.isWinning && sug.name !== t.huaZhu && (lang === 'zh' ? ' · 潜力' : ' · potential')}</span>
                                {/* Pattern Breakdown */}
                                <div className="flex flex-wrap gap-1 mt-1">
                                    {sug.patternDetails.filter(detail => !/未记录|not recorded/i.test(detail)).map((detail, dIdx) => (
                                        <span key={dIdx} className="text-[10px] bg-blue-50 text-blue-800 px-1.5 py-0.5 rounded border border-blue-100">
                                            {detail.startsWith('8 番起和待核') ? '起和条件待确认'
                                              : detail.startsWith('8-fan minimum unverified') ? 'Win eligibility unconfirmed' : detail}
                                        </span>
                                    ))}
                                </div>
                            </div>
                         </div>
                         <div className="text-right shrink-0 ml-2">
                             {sug.scoreText ? (
                               <span className="text-sm font-black text-[#FF006E]">{sug.scoreText}</span>
                             ) : (
                               <>
                                 <span className="text-xl font-black text-[#FF006E]">{sug.fan}</span>
                                 <span className="text-[10px] text-gray-400 font-bold uppercase ml-1">{t.fan}</span>
                               </>
                             )}
                         </div>
                     </div>

                     {/* Missing tiles: heuristic success percentages are deliberately hidden */}
                     <div className="flex items-center justify-between gap-4">
                         
                         {/* Missing Tiles */}
                         <div className="flex-1">
                             <div className="text-[10px] text-gray-400 font-bold uppercase mb-1 flex items-center gap-1">
                                <span>{t.missing}</span>
                                <span className={`px-1 rounded text-white ${sug.missingTiles.length > 4 ? 'bg-red-300' : 'bg-green-400'}`}>
                                    {sug.missingTiles.length}
                                </span>
                             </div>
                             <div className="flex flex-wrap gap-1">
                                {sug.missingTiles.slice(0,6).map((tile, tIdx) => (
                                    <div key={tIdx} className="w-7 sm:w-8 opacity-90 hover:opacity-100 transition-opacity">
                                        <TileUI tile={tile} size="responsive" className="shadow-none border border-gray-200" />
                                    </div>
                                ))}
                                {sug.missingTiles.length > 6 && (
                                    <span className="text-xs text-gray-400 self-center">...</span>
                                )}
                             </div>
                         </div>

                     </div>
                 </div>
             ))}
          </div>

          {/* 3. Waiting Tiles (Only if Ready) */}
          {(result.isReady || result.status === 'deadWait') && (
            <div>
              <h3 className="text-gray-400 text-xs font-black uppercase tracking-wider mb-3 ml-1">{t.waits}</h3>
              {result.mode === GameMode.MCR && (
                <p className="text-xs text-amber-800 bg-amber-50 p-2 rounded-lg mb-2">
                  {lang === 'zh'
                    ? '以下只按牌型算结构待牌；每张牌能否正式起和仍需逐张核对 8 番与和牌事实。国标至少 8 番才可起和。'
                    : 'These waits come from hand shape only; each tile still needs 8-fan and event verification. MCR requires at least 8 fan.'}
                </p>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {result.waitingTiles.map((wait, idx) => (
                  <div key={idx} className="flex items-center justify-between bg-white border-2 border-[#CCFF00] p-2 rounded-xl shadow-[2px_2px_0_0_#CCFF00]">
                    <div className="flex items-center gap-3">
                      <div className="w-9">
                         <TileUI tile={wait.tile} size="responsive" />
                      </div>
                      <div className="flex flex-col">
                          <span className="text-[10px] text-gray-400 font-bold uppercase">{lang === 'zh' ? '未见' : 'Unseen'}</span>
                          <span className="text-[#1A237E] font-black text-lg">{wait.remaining}</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

        </div>

        {/* Footer */}
        <div className="p-4 bg-white border-t border-gray-100 shrink-0">
          <button onClick={onClose} className="w-full bg-[#1A237E] text-white py-3 rounded-xl font-bold shadow-lg hover:shadow-xl active:scale-[0.98] transition-all">
            {t.backToGame}
          </button>
        </div>

      </div>
    </div>
  );
};

export default AnalysisResultModal;
