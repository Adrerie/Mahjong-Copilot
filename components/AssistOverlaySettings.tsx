import { useCallback, useEffect, useRef, useState } from 'react';
import { GameMode, Suit, type GameState, type Language, type Meld } from '../types';
import { createTile } from '../constants';
import { overlayTileText } from '../utils/overlayFormatter';
import {
  onOverlayFrame, onOverlayState, readOverlayStatus, requestOverlayPermission,
  startOverlay, stopOverlay, type OverlayStatus,
} from '../utils/gameOverlay';
import { confirmOverlaySlots, handleOverlayFrame, overlayChangeText, type OverlayFrameOutcome } from '../utils/overlayController';
import { TILE_OPTIONS, type ScreenshotTile } from '../utils/mcrScreenshot';
import type { RiverSlot } from '../utils/gameRiver';
import { compareHandSnapshots, reviewedHandKeys } from '../utils/gameSnapshot';
import { HandReview, RiverReview } from './GameTileReview';

interface Props {
  mode: GameMode;
  lang: Language;
  entry: GameState;
  /** Lets the input screen adopt a validated overlay hand when the user asks for it. */
  onAdopt?: (outcome: OverlayFrameOutcome) => void;
}

function meldLabel(meld: Meld, zh: boolean) {
  const first = meld.tiles[0];
  if (meld.type === 'chi') {
    const ranks = meld.tiles.map(t => t.value).sort((a, b) => a - b).join('');
    return zh ? `已吃 ${ranks}${overlayTileText(first).slice(-1)}` : `Chow ${first.suit}${ranks}`;
  }
  if (meld.type === 'gang') return zh ? `已${meld.kongKind === 'concealed' ? '暗' : '明'}杠 ${overlayTileText(first)}` : `Kong ${first.suit}${first.value}`;
  return zh ? `已碰 ${overlayTileText(first)}` : `Pung ${first.suit}${first.value}`;
}

const AssistOverlaySettings = ({ mode, lang, entry, onAdopt }: Props) => {
  const zh = lang === 'zh';
  const [status, setStatus] = useState<OverlayStatus | null>(null);
  const [note, setNote] = useState('');
  const [lastFrame, setOutcome] = useState<OverlayFrameOutcome | null>(null);
  const outcome = status?.running ? lastFrame : null;
  const [busy, setBusy] = useState(false);
  /** Editable copy of the last scan: the user fixes faces here, never in the recognized hand. */
  const [draft, setDraft] = useState<ScreenshotTile[]>([]);
  const [editing, setEditing] = useState(false);
  const [gapChoice, setGapChoice] = useState('');
  const [river, setRiver] = useState<RiverSlot[]>([]);
  const [recordDiscard, setRecordDiscard] = useState(false);
  const [newRound, setNewRound] = useState(false);
  const [meldKind, setMeldKind] = useState<'chi' | 'pong' | 'exposed' | 'concealed'>('pong');
  const [meldKey, setMeldKey] = useState('');
  const meldTiles = TILE_OPTIONS.filter(t => meldKind === 'chi'
    ? t.suit !== Suit.Zihai && t.value <= 7
    : mode !== GameMode.Sichuan || t.suit !== Suit.Zihai);
  const stable = useRef<OverlayFrameOutcome | null>(null);
  const previous = outcome?.previous;
  const keys = reviewedHandKeys(draft, outcome?.gap?.index ?? null, gapChoice);
  const change = previous && !newRound && !river.some(s => s.included) &&
    keys.every((key): key is string => !!key)
    ? compareHandSnapshots(previous.hand.map(t => `${t.suit}${t.value}`), keys, previous.melds.length)
    : null;
  const proposedDiscard = change?.kind === 'discard' ? change.removed[0] : undefined;
  const unknown = draft.filter(slot => !slot.key).length;

  useEffect(() => {
    stable.current = null;
    setOutcome(null);
    setNote('');
  }, [entry, mode, lang]);

  useEffect(() => {
    setDraft(outcome?.slots ?? []);
    setRiver(outcome?.river ?? []);
    setRecordDiscard(false);
    setNewRound(false);
    setMeldKind('pong');
    setMeldKey('');
    setGapChoice(outcome?.gap?.face === null ? 'empty' : outcome?.gap?.face ?? '');
    setEditing(false);
  }, [outcome]);

  const updateSlot = (index: number, key: string) => {
    setRecordDiscard(false);
    setDraft(previous => previous.map(s => s.index === index ? { ...s, key: key || null } : s));
  };

  const needsReview = unknown > 0 || (Boolean(outcome?.gap) && !gapChoice);
  const confirmSlots = async (checkedRiver = river, confirmedMeld?: Meld) => {
    if (needsReview) return;
    const gap = outcome?.gap && { index: outcome.gap.index, face: gapChoice === 'empty' ? null : gapChoice };
    const next = await confirmOverlaySlots(draft, { mode, lang, previous: outcome?.previous }, gap,
      { river: checkedRiver, newRound, confirmedMeld, visibleMelds: outcome?.visibleMelds,
        confirmedDiscard: recordDiscard ? proposedDiscard : undefined });
    if (next.applied) stable.current = next;
    setOutcome(next);
    setNote(next.note);
  };

  const confirmManualMeld = () => {
    const first = meldTiles.find(t => t.key === meldKey);
    if (!first) return;
    const kong = meldKind === 'exposed' || meldKind === 'concealed';
    const tiles = Array.from({ length: kong ? 4 : 3 }, (_, i) =>
      createTile(first.suit, first.value + (meldKind === 'chi' ? i : 0)));
    const meld: Meld = kong
      ? { id: tiles[0].id, type: 'gang', kongKind: meldKind, tiles }
      : { id: tiles[0].id, type: meldKind, tiles };
    void confirmSlots(river, meld);
  };

  const refresh = useCallback(async () => {
    setStatus(await readOverlayStatus());
  }, []);

  useEffect(() => {
    void refresh();
    let disposed = false;
    let frameHandle: { remove: () => Promise<void> } | null = null;
    let stateHandle: { remove: () => Promise<void> } | null = null;
    void onOverlayFrame(frame => {
      if (disposed) return;
      const processing = zh ? '正在看牌…' : 'Reading your hand…';
      if (!frame.automatic) setNote(processing);
      void handleOverlayFrame(frame, {
        mode,
        lang,
        previous: entry,
        last: stable.current,
        onOutcome: result => {
          if (disposed) return;
          if (result.applied) stable.current = result;
          setOutcome(result);
          setNote(result.note);
        },
      }).then(result => {
        if (!disposed && !frame.automatic && !result) setNote(old => old === processing ? '' : old);
      });
    }).then(handle => { if (disposed) void handle?.remove(); else frameHandle = handle; });
    // The service also reports per-tap trouble while it stays running; "运行中" would hide it.
    const stateNote = (running: boolean, reason: string): string => {
      if (!running || reason === 'running') return '';
      if (reason === 'capture-timeout' || reason.startsWith('capture-failed')) {
        return zh ? '没看清手牌，回到牌桌再点一次。' : 'Return to the game and tap the ball again.';
      }
      return '';
    };
    void onOverlayState(state => {
      if (disposed) return;
      if (!state.running || state.reason === 'running') {
        stable.current = null;
        setOutcome(null);
      }
      setNote(stateNote(state.running, state.reason));
      void refresh();
    }).then(handle => { if (disposed) void handle?.remove(); else stateHandle = handle; });
    return () => {
      disposed = true;
      void frameHandle?.remove();
      void stateHandle?.remove();
    };
  }, [entry, lang, mode, refresh, zh]);

  const toggleOverlay = async () => {
    setBusy(true);
    setNote('');
    try {
      const current = await readOverlayStatus();
      setStatus(current);
      if (!current.available) return;
      if (current.running) {
        const stopped = await stopOverlay();
        setStatus(stopped);
        if (stopped.running) setNote(zh ? '请从系统通知停止分享。' : 'Stop sharing from the system notification.');
        else { stable.current = null; setOutcome(null); }
        return;
      }
      if (!current.overlayGranted) {
        const permission = await requestOverlayPermission();
        setStatus(permission);
        if (!permission.overlayGranted) {
          setNote(zh ? '请允许在其他应用上层显示，再开启助手。' : 'Allow display over other apps, then try again.');
          return;
        }
      }
      const next = await startOverlay();
      setStatus(next);
      if (next.reason) setNote(zh ? '尚未共享游戏，点开启可重试。' : 'Game sharing has not started. Tap to retry.');
    } finally {
      setBusy(false);
    }
  };

  if (status?.available === false) {
    return <p className="text-xs text-slate-600">{zh ? '安卓版还可以在游戏中看出牌建议。' : 'In-game advice is available on Android.'}</p>;
  }
  const view = !editing && outcome?.view;
  return (
    <section className="flex flex-col gap-3 rounded-2xl border border-blue-200 bg-white p-3 shadow-sm">
      <header className="flex items-center justify-between gap-2">
        <div>
          <h3 className="font-black text-[#1A237E]">{zh ? '游戏内助手' : 'In-game assistant'}</h3>
          {status?.running && <span className="text-xs font-bold text-emerald-800">{zh ? '正在共享屏幕，退出本玩法时停止' : 'Sharing ends when you leave this mode'}</span>}
        </div>
        <button type="button" disabled={busy || !status} onClick={() => void toggleOverlay()}
          className={`shrink-0 min-h-11 px-4 rounded-xl text-sm font-bold disabled:opacity-60 ${status?.running ? 'text-red-700 bg-red-50' : 'bg-[#1A237E] text-white'}`}>
          {status?.running ? (zh ? '停止分享' : 'Stop sharing') : (zh ? '开启助手' : 'Start')}
        </button>
      </header>

      {view && <div className="rounded-xl bg-blue-50 px-3 py-2 text-sm text-blue-950" aria-live="polite">
        <div className="text-lg font-black">{view.headline}</div>
        {view.summary && <div className="whitespace-pre-line">{view.summary}</div>}
        {!!outcome.riverCheck?.length && <div className="mt-2">
          <div className="flex flex-wrap gap-2">{outcome.riverCheck.map(slot =>
            <img key={slot.index} src={slot.preview} className="h-14 rounded" alt={zh ? '疑似已出待牌' : 'Possible discard'} />)}</div>
          <button type="button" className="mc-btn mt-2" onClick={() => void confirmSlots(
            river.map(slot => ({ ...slot, included: outcome.riverCheck.includes(slot) })))}>
            {zh ? '这几张都对，重新分析' : 'Confirm these tiles and recalculate'}
          </button>
        </div>}
        {view.warning && <div className="text-amber-800">{view.warning}</div>}
        <details className="mt-1">
          <summary className="cursor-pointer py-2 font-bold">{zh ? '看理由和番型' : 'Why and scoring'}</summary>
          {view.patternLine && <div>{view.patternLine}</div>}
          {view.route && <div>{view.route}</div>}
          <ul className="mt-1 flex flex-col gap-1">{view.detailLines.map((line, i) => <li key={i}>{line}</li>)}</ul>
        </details>
      </div>}
      {!outcome && <p className="text-sm leading-relaxed text-slate-600">
        {status?.running
          ? (zh ? '回到游戏，点悬浮球看建议。点建议可回来改牌。' : 'Tap the ball in your game for advice. Tap the advice to edit tiles.')
          : (zh ? '只分享麻将游戏，点悬浮球就能看建议。画面只在本机识别。' :
            'Share just your game. Tap the floating ball for advice. Processing stays on your device.')}
      </p>}
      {note && note !== outcome?.view?.headline && <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-950" role="status">{note}</p>}
      {!!outcome?.meldOptions?.length && <div className="flex flex-col gap-2">
        <p className="text-sm font-bold">{zh ? '选择刚才吃、碰或杠的牌，重新分析' : 'Select your meld to recalculate'}</p>
        <div className="flex flex-wrap gap-2">
          {outcome.meldOptions.map(meld => (
            <button key={meld.id} type="button" className="mc-btn" disabled={!draft.length || needsReview}
              onClick={() => void confirmSlots(river, meld)}>
              {meldLabel(meld, zh)}
            </button>
          ))}
        </div>
      </div>}
      {outcome?.needsMeld === true && !outcome.meldOptions?.length && <fieldset>
        <legend className="text-sm font-bold">{zh ? '确认刚才的副露' : 'Confirm your meld'}</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          <select className="rounded-lg border p-2" aria-label={zh ? '副露类型' : 'Meld type'} value={meldKind}
            onChange={e => { setMeldKind(e.target.value as typeof meldKind); setMeldKey(''); }}>
            {mode === GameMode.MCR && <option value="chi">{zh ? '吃' : 'Chow'}</option>}
            <option value="pong">{zh ? '碰' : 'Pung'}</option>
            <option value="exposed">{zh ? '明杠' : 'Exposed kong'}</option>
            <option value="concealed">{zh ? '暗杠' : 'Concealed kong'}</option>
          </select>
          <select className="rounded-lg border p-2" aria-label={zh ? '副露牌面' : 'Meld tile'} value={meldKey}
            onChange={e => setMeldKey(e.target.value)}>
            <option value="">{meldKind === 'chi' ? (zh ? '选顺子首张' : 'Lowest tile') : (zh ? '选牌面' : 'Choose tile')}</option>
            {meldTiles.map(t => <option key={t.key} value={t.key}>{zh ? t.name : t.key}</option>)}
          </select>
          <button type="button" className="mc-btn" disabled={!meldKey || !draft.length || needsReview}
            onClick={confirmManualMeld}>{zh ? '确认副露并分析' : 'Confirm and analyze'}</button>
        </div>
      </fieldset>}
      {view && <div className="flex flex-wrap gap-2">
        {outcome.state && onAdopt && <button type="button" className="mc-btn" onClick={() => onAdopt(outcome)}>
          {zh ? '用这手牌' : 'Use this hand'}
        </button>}
        {!!draft.length && <button type="button" className="mc-btn" onClick={() => setEditing(true)}>
          {zh ? (river.length ? '改牌或确认弃牌' : '改牌') : 'Check tiles'}
        </button>}
      </div>}
      {outcome && overlayChangeText(outcome, lang) && <p className="text-xs font-bold text-blue-900">
        {overlayChangeText(outcome, lang)}
        {outcome.change?.kind === 'discard' && (zh ? '，核对后可记入牌河' : '. Confirm to count this discard.')}
      </p>}
      {draft.length > 0 && (editing || !outcome?.applied) && (
        <div className="flex flex-col gap-2 border-t pt-2">
          <p className="text-xs opacity-80">
            {zh
              ? `可见 ${draft.length} 张，${unknown} 张待确认。可在下方修正牌面。`
              : `${draft.length} visible tiles, ${unknown} need confirmation. Review the faces below.`}
          </p>
          {outcome?.gap && <label className="text-xs">
            {outcome.gap.index === 0 ? (zh ? '请确认最左侧空位' : 'Check the leftmost gap')
              : zh ? `第 ${outcome.gap.index} 张后有空位，请确认` : `Check the gap after tile ${outcome.gap.index}`}
            <select className="ml-2 rounded border p-1" value={gapChoice} onChange={e => { setGapChoice(e.target.value); setRecordDiscard(false); }}>
              <option value="">{zh ? '请选择' : 'Choose'}</option>
              <option value="empty">{zh ? '此处无牌' : 'There is no tile here'}</option>
              {TILE_OPTIONS.map(opt => <option key={opt.key} value={opt.key}>{opt.name}</option>)}
            </select>
          </label>}
          <HandReview slots={draft} zh={zh} onPick={updateSlot} />
          <RiverReview slots={river} zh={zh} onChange={next => { setRiver(next); setRecordDiscard(false); }} />
          {proposedDiscard && <label className="text-sm">
            <input type="checkbox" checked={recordDiscard} onChange={e => setRecordDiscard(e.target.checked)} />
            {zh ? ` 确认已打出${TILE_OPTIONS.find(t => t.key === proposedDiscard)?.name}，计入牌河`
              : ` I discarded ${proposedDiscard}. Count it in the pool.`}
          </label>}
          <label className="text-xs">
            <input type="checkbox" checked={newRound} onChange={e => { setNewRound(e.target.checked); setRecordDiscard(false); }} />
            {zh ? ' 另开新局，清除旧牌河和副露' : ' Start fresh without previous discards or melds'}
          </label>
          <button className="mc-btn self-start" disabled={needsReview} onClick={() => void confirmSlots()}>
            {zh ? '确认并分析' : 'Confirm tiles and analyze'}
          </button>
        </div>
      )}

    </section>
  );
};

export default AssistOverlaySettings;
