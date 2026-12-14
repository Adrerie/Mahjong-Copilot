import { useCallback, useEffect, useState } from 'react';
import type { GameMode, Language } from '../types';
import {
  onOverlayFrame, onOverlayState, readOverlayStatus, requestOverlayPermission,
  startOverlay, stopOverlay, type OverlayStatus,
} from '../utils/gameOverlay';
import { confirmOverlaySlots, handleOverlayFrame, type OverlayFrameOutcome } from '../utils/overlayController';
import { TILE_OPTIONS, type ScreenshotTile } from '../utils/mcrScreenshot';

interface Props {
  mode: GameMode;
  lang: Language;
  /** Lets the input screen adopt a validated overlay hand when the user asks for it. */
  onAdopt?: (outcome: OverlayFrameOutcome) => void;
}

const AssistOverlaySettings = ({ mode, lang, onAdopt }: Props) => {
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
  const unknown = draft.filter(slot => !slot.key).length;

  useEffect(() => {
    setDraft(outcome?.slots ?? []);
    setGapChoice(outcome?.gap?.face === null ? 'empty' : outcome?.gap?.face ?? '');
    setEditing(false);
  }, [outcome]);

  const confirmSlots = async () => {
    if (unknown || (outcome?.gap && !gapChoice)) return;
    const gap = outcome?.gap && { index: outcome.gap.index, face: gapChoice === 'empty' ? null : gapChoice };
    const next = await confirmOverlaySlots(draft, { mode, lang }, gap);
    setOutcome(next);
    setNote(next.note);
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
      setOutcome(null);
      setNote(zh
        ? `收到一帧 ${frame.width}×${frame.height}（${frame.elapsedMs} ms），正在识别…`
        : `Frame ${frame.width}×${frame.height} (${frame.elapsedMs} ms) received…`);
      void handleOverlayFrame(frame, {
        mode,
        lang,
        onOutcome: result => {
          setOutcome(result);
          setNote(result.note);
        },
      });
    }).then(handle => { if (disposed) void handle?.remove(); else frameHandle = handle; });
    // The service also reports per-tap trouble while it stays running; "运行中" would hide it.
    const stateNote = (running: boolean, reason: string): string => {
      if (!running) return zh ? `悬浮识别已停止（${reason}）` : `Overlay stopped (${reason})`;
      if (reason === 'running') return zh ? '悬浮识别运行中' : 'Overlay running';
      if (reason === 'capture-timeout') {
        return zh ? '这一帧没取到画面，再点一次悬浮球试试' : 'No frame arrived; tap the ball again';
      }
      if (reason.startsWith('capture-failed')) {
        const detail = reason.slice('capture-failed:'.length);
        return zh ? `取帧失败：${detail}` : `Capture failed: ${detail}`;
      }
      return reason;
    };
    void onOverlayState(state => {
      if (!state.running || state.reason === 'running') setOutcome(null);
      setNote(stateNote(state.running, state.reason));
      void refresh();
    }).then(handle => { if (disposed) void handle?.remove(); else stateHandle = handle; });
    return () => {
      disposed = true;
      void frameHandle?.remove();
      void stateHandle?.remove();
    };
  }, [lang, mode, refresh, zh]);

  const run = async (action: () => Promise<OverlayStatus>) => {
    setBusy(true);
    try {
      const next = await action();
      setStatus(next);
      if (next.reason) setNote(next.reason);
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    // Re-read the real state first: a stale failed probe must not block a retry.
    const fresh = await readOverlayStatus();
    setStatus(fresh);
    if (fresh.reason) setNote(fresh.reason);
    if (!fresh.available) return;
    if (!fresh.overlayGranted) await run(requestOverlayPermission);
    await run(startOverlay);
  };

  return (
    <section className="mc-card mt-4 flex flex-col gap-3 p-4">
      <header className="flex items-center justify-between">
        <h3 className="font-bold">{zh ? '游戏内悬浮助手（实验）' : 'In-game overlay (experimental)'}</h3>
        <span className="text-xs opacity-70">
          {status?.available === false
            ? (zh ? '不可用' : 'unavailable')
            : status?.running ? (zh ? '运行中' : 'running') : (zh ? '未运行' : 'stopped')}
        </span>
      </header>

      <p className="text-xs opacity-80">
        {zh
          ? '需要系统截屏授权与悬浮窗权限。只在点悬浮球时取一帧，图片不存盘、不上传，也不自动操作游戏。13 张只报进张，14 张才报弃牌。'
          : 'Needs screen-capture consent and overlay permission. One frame per ball tap, never stored or uploaded, never controls the game.'}
      </p>

      {status?.available === false && <p className="text-xs text-red-600">{status.reason}</p>}

      <div className="flex flex-wrap gap-2">
        <button className="mc-btn" disabled={busy} onClick={() => void run(requestOverlayPermission)}>
          {status?.overlayGranted ? (zh ? '悬浮窗已授权' : 'Overlay granted') : (zh ? '1. 授权悬浮窗' : '1. Grant overlay')}
        </button>
        <button className="mc-btn" disabled={busy || status?.running} onClick={() => void start()}>
          {zh ? '2. 开始识别' : '2. Start'}
        </button>
        <button className="mc-btn" disabled={busy || !status?.running} onClick={() => void run(stopOverlay)}>
          {zh ? '停止' : 'Stop'}
        </button>
        {outcome?.state && onAdopt && !editing && (
          <button className="mc-btn" onClick={() => onAdopt(outcome)}>
            {zh ? '采用这一帧的手牌' : 'Adopt this hand'}
          </button>
        )}
      </div>

      {note && <p className="text-xs">{note}</p>}

      {draft.length > 0 && outcome?.applied && !editing && (
        <button className="mc-btn self-start" onClick={() => setEditing(true)}>
          {zh ? '查看或修正识别牌面' : 'Review tile faces'}
        </button>
      )}
      {draft.length > 0 && (editing || !outcome?.applied) && (
        <div className="flex flex-col gap-2 border-t pt-2">
          <p className="text-xs opacity-80">
            {zh
              ? `可见 ${draft.length} 张，${unknown} 张待确认。可在下方修正牌面。`
              : `${draft.length} visible tiles, ${unknown} need confirmation. Review the faces below.`}
          </p>
          {outcome?.gap && <label className="text-xs">
            {zh ? `第 ${outcome.gap.index} 张后有空位，请确认` : `Check the gap after tile ${outcome.gap.index}`}
            <select className="ml-2 rounded border p-1" value={gapChoice} onChange={e => setGapChoice(e.target.value)}>
              <option value="">{zh ? '请选择' : 'Choose'}</option>
              <option value="empty">{zh ? '此处无牌' : 'There is no tile here'}</option>
              {TILE_OPTIONS.map(opt => <option key={opt.key} value={opt.key}>{opt.name}</option>)}
            </select>
          </label>}
          <div className="grid grid-cols-4 sm:grid-cols-7 gap-2">
            {draft.map(slot => (
              <div key={slot.index} className="min-w-0 rounded border border-gray-200 p-1 text-center">
                <div className="text-[10px] font-bold text-gray-500">
                  {slot.index === draft.length - 1 && draft.length === 14
                    ? (zh ? '摸入' : 'Draw') : `#${slot.index + 1}`}
                </div>
                <img src={slot.preview} alt={`slot ${slot.index + 1}`}
                  className="h-16 w-full rounded bg-green-900 object-contain" />
                <select aria-label={`${zh ? '修正第' : 'Correct slot'} ${slot.index + 1}`}
                  value={slot.key ?? ''}
                  onChange={event => {
                    const key = event.target.value;
                    setDraft(previous => previous.map(s => s.index === slot.index ? { ...s, key } : s));
                  }}
                  className={`mt-1 w-full rounded border px-0.5 py-1 text-xs ${slot.key ? 'border-gray-200 bg-white' : 'border-amber-500 bg-amber-50'}`}>
                  <option value="">{zh ? '待确认' : 'Unknown'}</option>
                  {TILE_OPTIONS.map(opt => <option key={opt.key} value={opt.key}>{opt.name}</option>)}
                </select>
              </div>
            ))}
          </div>
          <button className="mc-btn self-start" disabled={unknown > 0 || (Boolean(outcome?.gap) && !gapChoice)} onClick={() => void confirmSlots()}>
            {zh ? '确认牌面并分析' : 'Confirm tiles and analyze'}
          </button>
        </div>
      )}

      {outcome?.view && (
        <div className="flex flex-col gap-1 border-t pt-2 text-xs">
          <div className="font-bold">{outcome.view.headline}</div>
          {outcome.view.summary && <div>{outcome.view.summary}</div>}
          {outcome.view.patternLine && <div>{outcome.view.patternLine}</div>}
          {outcome.view.route && <div className="opacity-80">{outcome.view.route}</div>}
          {outcome.view.warning && <div className="text-amber-700">⚠ {outcome.view.warning}</div>}
          {outcome.view.detailLines.length > 0 && (
            <details>
              <summary className="cursor-pointer opacity-80">{zh ? '展开分析' : 'More analysis'}</summary>
              <ul className="mt-1 flex flex-col gap-0.5">
                {outcome.view.detailLines.map(line => <li key={line}>{line}</li>)}
              </ul>
            </details>
          )}
        </div>
      )}
    </section>
  );
};

export default AssistOverlaySettings;
