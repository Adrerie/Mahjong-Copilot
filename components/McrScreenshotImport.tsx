import React, { useEffect, useMemo, useRef, useState } from 'react';
import { GameMode, Tile, Language, Suit } from '../types';
import VoidSuitPicker from './VoidSuitPicker';
import { createTile } from '../constants';
import { compareHandSnapshots, reviewedHandKeys } from '../utils/gameSnapshot';
import { prepareGameFrame, recognizeGameHand } from '../utils/gameHandScan';
import { readGameRiver, rememberRiver, type RiverSlot } from '../utils/gameRiver';
import { HandReview, RiverReview } from './GameTileReview';
import { storeVerifiedGameGlyphs } from '../utils/gameTileFaces';
import {
  isScreenshotRatio, recognizeMcrScreenshot, ScreenshotTile, TILE_OPTIONS, storeVerifiedGlyphs,
} from '../utils/mcrScreenshot';

interface Props {
  mode: GameMode;
  lang: Language;
  currentHand: Tile[];
  meldCount: number;
  voidSuit?: Suit | null;
  onApply: (hand: Tile[], mode: 'replace' | 'continue', confirmedDiscard?: string, visibleRiver?: Tile[], chosenVoid?: Suit | null) => string | null;
}

/** A shorter concealed row may only continue a round with the matching verified melds. */
const McrScreenshotImport: React.FC<Props> = ({ mode, lang, onApply, currentHand, meldCount, voidSuit }) => {
  const [draftVoid, setDraftVoid] = useState<Suit | null>();
  const chosenVoid = draftVoid === undefined ? voidSuit : draftVoid;
  const [slots, setSlots] = useState<ScreenshotTile[]>([]);
  const [scanned, setScanned] = useState(false);
  const [gapIndex, setGapIndex] = useState<number | null>(null);
  const [gapChoice, setGapChoice] = useState('');
  const [busy, setBusy] = useState(false);
  const [recordDiscard, setRecordDiscard] = useState(false);
  const [river, setRiver] = useState<RiverSlot[]>([]);
  const selected = river.filter(s => s.included && s.key);
  const editor = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const zh = lang === 'zh';
  const sichuan = mode === GameMode.Sichuan;
  const keys = useMemo(() => reviewedHandKeys(slots, gapIndex, gapChoice), [slots, gapIndex, gapChoice]);
  const known = keys.filter(Boolean).length;
  const duplicates = useMemo(() => {
    const count = new Map<string, number>();
    for (const key of keys) if (key) count.set(key, (count.get(key) ?? 0) + 1);
    return [...count.entries()].filter(([, n]) => n > 4).map(([k]) => TILE_OPTIONS.find(o => o.key === k)?.name ?? k);
  }, [keys]);
  const ready = known === keys.length && duplicates.length === 0;
  const fullHand = [13, 14].includes(keys.length);
  const previousComplete = [13, 14].includes(currentHand.length + 3 * meldCount);
  const canContinue = (previousComplete || meldCount > 0) && [13, 14].includes(keys.length + 3 * meldCount);
  const delta = useMemo(() => ready && canContinue && previousComplete
    ? compareHandSnapshots(currentHand.map(t => `${t.suit}${t.value}`), keys.map(key => key!), meldCount)
    : null, [ready, canContinue, previousComplete, currentHand, keys, meldCount]);
  useEffect(() => { setRecordDiscard(false); }, [currentHand, meldCount]);

  const readFile = async (file?: File) => {
    if (!file || busy) return;
    editor.current?.close();
    setBusy(true); setSlots([]); setError(''); setRecordDiscard(false);
    setScanned(false); setGapIndex(null); setGapChoice(''); setRiver([]);
    try {
      const bitmap = await createImageBitmap(file);
      try {
        const frame = prepareGameFrame(bitmap);
        if (bitmap.width < 1000 || bitmap.height < 600 ||
            !isScreenshotRatio(frame.canvas.width, frame.canvas.height)) {
          throw new Error(zh ? '请选择完整横屏游戏截图，保留底部整排手牌。' : 'Use a 16:10 landscape game screenshot of at least 1000×600.');
        }
        const scan = await recognizeGameHand(frame).catch(() => null);
        if (scan && ([13, 14].includes(scan.slots.length) || [13, 14].includes(scan.slots.length + 3 * meldCount))) {
          setScanned(true);
          setGapIndex(scan.gapIndex);
          setSlots(scan.slots);
          if (!sichuan) setRiver(readGameRiver(frame));
        } else {
          setSlots(await recognizeMcrScreenshot(frame.canvas));
        }
      } finally {
        bitmap.close();
      }
      editor.current?.showModal();
    } catch (e) {
      setError(e instanceof Error && !(e instanceof DOMException) ? e.message :
        (zh ? '无法读取图片，请重新选择清晰的游戏截图。' : 'Could not read this image. Choose another game screenshot.'));
    } finally {
      setBusy(false);
    }
  };

  const select = (index: number, key: string) => {
    setError(''); setRecordDiscard(false);
    setSlots(previous => previous.map(slot => slot.index === index ? { ...slot, key: key || null } : slot));
  };

  const apply = (mode: 'replace' | 'continue') => {
    if (!ready || chosenVoid === null || (mode === 'replace' ? !fullHand : !canContinue)) return;
    const tiles: Tile[] = keys.map(key => {
      const info = TILE_OPTIONS.find(option => option.key === key)!;
      return createTile(info.suit, info.value);
    });
    const pool = selected.map(s => {
      const info = TILE_OPTIONS.find(t => t.key === s.key)!;
      return createTile(info.suit, info.value);
    });
    const reason = onApply(tiles, mode, !pool.length && mode === 'continue' && recordDiscard && delta?.kind === 'discard'
      ? delta.removed[0] : undefined, pool.length ? pool : undefined, chosenVoid);
    if (reason) setError(reason);
    else {
      if (scanned) storeVerifiedGameGlyphs(slots);
      else storeVerifiedGlyphs(slots);
      if (selected.length) rememberRiver(selected);
      setSlots([]); setRiver([]); setRecordDiscard(false);
      editor.current?.close();
    }
  };

  const largeChange = delta && (delta.added.length > 1 || delta.removed.length > 1);
  const sameRound = canContinue && (!fullHand || !largeChange);
  const unresolved = keys.length - known;
  const submitLabel = selected.length
    ? (zh ? `连同 ${selected.length} 张弃牌分析` : `Analyze with ${selected.length} discards`)
    : (zh ? '确认并分析' : 'Confirm and analyze');

  return (
    <div className="min-w-0 text-xs">
      <input ref={picker} type="file" hidden accept="image/png,image/jpeg,image/webp"
        onChange={e => { void readFile(e.target.files?.[0]); e.target.value = ''; }} />
      <button type="button" disabled={busy} onClick={() => picker.current?.click()}
        className="flex w-full items-center gap-2 rounded-2xl border-2 border-blue-200 bg-white p-3 text-left text-[#1A237E]">
        <svg aria-hidden="true" viewBox="0 0 24 24" className="h-6 w-6 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8">
          <rect x="2" y="3" width="20" height="18" rx="3" />
          <circle cx="8" cy="9" r="2" />
          <path d="m3 18 5-4 3 2 5-6 6 6" />
        </svg>
        <span>
          <strong className="block text-sm font-black">{busy ? (zh ? '识别中…' : 'Reading…') : (zh ? '选游戏截图' : 'Screenshot')}</strong>
          <span className="block mt-0.5 text-xs text-slate-600">{zh ? '识别屏幕底部手牌' : 'Read a game hand'}</span>
        </span>
      </button>
      {slots.length > 0 && !busy && <button type="button" onClick={() => editor.current?.showModal()} className="mt-1 py-2 text-blue-800 underline">
        {zh ? '继续核对上张截图' : 'Review last screenshot'}
      </button>}
      {error && !slots.length && <p role="alert" className="mt-2 text-red-700">{error}</p>}
      <dialog ref={editor} onClose={() => setDraftVoid(undefined)} aria-label={zh ? '核对游戏手牌' : 'Check game hand'}
        className="mc-photo-editor rounded-2xl bg-white text-sm text-slate-800 shadow-xl" style={{ width: '47rem' }}>
        <header className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b bg-white px-3 py-2">
          <h3 className="font-black text-base text-[#1A237E]">{zh ? '核对手牌' : 'Check hand'}</h3>
          <strong role="status" className={unresolved ? 'text-amber-800' : 'text-teal-800'}>
            {unresolved ? (zh ? `还需确认 ${unresolved} 张` : `Check ${unresolved} tiles`) :
              (zh ? `${keys.length} 张` : `${keys.length} tiles`)}
          </strong>
          <button type="button" className="ml-auto min-h-10 px-2 text-blue-800" onClick={() => picker.current?.click()} disabled={busy}>
            {zh ? '换一张' : 'Replace'}
          </button>
          <button type="button" className="min-h-10 px-2 text-blue-800" onClick={() => editor.current?.close()}>
            {zh ? '收起' : 'Close'}
          </button>
        </header>
        <div className="p-3">
          <p className="mb-2 text-sm text-slate-600">{zh ? '认错的牌，点一下就能改。' : 'Tap any tile to correct it.'}</p>
          {gapIndex !== null && (
            <label className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 px-3 py-2 font-bold text-amber-950">
              {gapIndex === 0 ? (zh ? '最左侧还有一张牌吗？' : 'Is a tile missing at the left edge?')
                : zh ? `第 ${gapIndex} 张后还有一张牌吗？` : `Is a tile missing after tile ${gapIndex}?`}
              <select className="rounded-lg border border-amber-500 bg-white p-2" value={gapChoice}
                onChange={e => { setGapChoice(e.target.value); setRecordDiscard(false); setError(''); }}>
                <option value="">{zh ? '请选择' : 'Check gap'}</option>
                <option value="empty">{zh ? `没有，共 ${slots.length} 张` : `No, ${slots.length} tiles`}</option>
                {TILE_OPTIONS.map(t => <option key={t.key} value={t.key}>{zh ? t.name : t.key}</option>)}
              </select>
            </label>
          )}
          <HandReview slots={slots} zh={zh} onPick={select} />
          {delta?.kind === 'discard' && !selected.length && (
            <label className="mt-2 flex items-center gap-2 rounded-xl bg-blue-50 p-3 text-blue-950">
              <input type="checkbox" checked={recordDiscard} onChange={e => setRecordDiscard(e.target.checked)} />
              {zh ? `我刚打出了${TILE_OPTIONS.find(t => t.key === delta.removed[0])?.name}，记入牌河` : `I discarded ${delta.removed[0]}. Add it to discards.`}
            </label>
          )}
          {delta?.kind === 'draw' && <p className="mt-2 font-bold text-teal-800">
            {zh ? `比上次多一张${TILE_OPTIONS.find(t => t.key === delta.added[0])?.name}` : `Added ${delta.added[0]}`}
          </p>}
          <RiverReview slots={river} zh={zh} onChange={next => { setRiver(next); setRecordDiscard(false); setError(''); }} />
        </div>
        <footer className="sticky bottom-0 border-t bg-white px-3 py-3">
          {error && <p role="alert" className="mb-2 text-red-700">{error}</p>}
          {!!duplicates.length && <p role="alert" className="mb-2 text-red-700">
            {zh ? `${duplicates.join('、')}超过四张，点牌修改。` : `More than 4 of: ${duplicates.join(', ')}`}
          </p>}
          {!fullHand && <p className="mb-2 font-bold text-blue-900">
            {canContinue
              ? (zh ? `保留本局已录的 ${meldCount} 副面子。` : `Keep ${meldCount} recorded melds.`)
              : (zh ? '请核对手牌和已录的吃碰杠。' : 'Check the concealed row and recorded melds.')}
          </p>}
          {(currentHand.length > 0 || meldCount > 0) && fullHand && <p className="mb-2 text-xs text-slate-600">
            {sameRound ? (zh ? '继续本局，保留未改动的记录。' : 'Continue this round and keep previous details.') :
              (zh ? '按新一局分析，清除旧的牌河和副露。可撤销。' : 'A new round clears old discards and melds. You can undo.')}
          </p>}
          {chosenVoid !== undefined && <VoidSuitPicker lang={lang} value={chosenVoid}
            onChange={s => { setDraftVoid(s); setError(''); }} />}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => apply(sameRound ? 'continue' : 'replace')}
              disabled={busy || chosenVoid === null || !ready || !(canContinue || fullHand)}
              className="min-h-12 flex-1 rounded-xl border-2 border-black bg-[#CCFF00] px-3 font-black text-black disabled:opacity-40">
              {busy ? (zh ? '识别中…' : 'Reading…') : submitLabel}
            </button>
            {fullHand && canContinue && <button type="button" className="mc-btn"
              onClick={() => apply(sameRound ? 'replace' : 'continue')} disabled={!ready || busy || chosenVoid === null}>
              {sameRound ? (zh ? '另开新局' : 'New round') : (zh ? '继续本局' : 'Continue')}
            </button>}
          </div>
        </footer>
      </dialog>
    </div>
  );
};
export default McrScreenshotImport;
