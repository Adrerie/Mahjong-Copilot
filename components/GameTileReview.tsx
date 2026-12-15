import React from 'react';
import { TILE_OPTIONS, type ScreenshotTile } from '../utils/mcrScreenshot';
import type { RiverSlot } from '../utils/gameRiver';

const tileName = (key: string) => TILE_OPTIONS.find(opt => opt.key === key)?.name;

export function TileShortcuts({ slot, onPick, zh }: {
  slot: ScreenshotTile; onPick: (key: string) => void; zh: boolean;
}) {
  if (slot.key || !slot.candidates?.length) return null;
  return <div className="mt-1 flex flex-wrap justify-center gap-1">
    {slot.candidates.map(k => <button type="button" key={k}
      aria-label={zh ? `第 ${slot.index+1} 张选 ${tileName(k)}` : `Slot ${slot.index+1} option ${k}`}
      onClick={() => onPick(k)}
      className="min-h-10 rounded-lg border border-blue-200 bg-white px-2 py-2 text-xs font-bold text-[#1A237E]">
      {zh ? tileName(k) : k}
    </button>)}
  </div>;
}

export function HandReview({ slots, zh, onPick }: {
  slots: ScreenshotTile[]; zh: boolean; onPick: (index: number, key: string) => void;
}) {
  return (
    <div className="grid grid-cols-7 gap-1 sm:gap-2">
      {slots.map(slot => (
        <div key={slot.index} className={`relative min-w-0 rounded-lg border text-center ${slot.key ? 'border-slate-200' : 'border-amber-500 bg-amber-50'}`}>
          <label className="block cursor-pointer">
            <img src={slot.preview} alt="" className="mx-auto w-full h-14 sm:h-[4.8rem] object-contain rounded-t-lg" />
            <span className={`flex items-center justify-center min-h-9 text-xs font-bold ${slot.key ? 'text-blue-950' : 'text-amber-900'}`}>
              {slot.key ? (zh ? tileName(slot.key) : slot.key) : (zh ? '选牌' : '?')}
            </span>
            <select aria-label={`${zh ? '修正第' : 'Correct slot'} ${slot.index + 1}`}
              value={slot.key ?? ''} onChange={e => onPick(slot.index, e.target.value)}
              className="absolute inset-0 h-full w-full opacity-0 cursor-pointer">
              <option value="">{zh ? '待确认' : 'Unknown'}</option>
              {TILE_OPTIONS.map(t => <option key={t.key} value={t.key}>{zh ? t.name : t.key}</option>)}
            </select>
          </label>
        </div>
      ))}
      {slots.filter(s => !s.key && s.candidates?.length).map(slot =>
        <div key={slot.index + '-choice'} className="col-span-7 flex items-center gap-2 rounded-lg bg-amber-50 p-2">
          <img src={slot.preview} className="h-11 w-8 object-contain" alt="" />
          <span className="text-xs">{zh ? `第 ${slot.index + 1} 张是` : `Tile ${slot.index + 1}`}</span>
          <TileShortcuts slot={slot} zh={zh} onPick={key => onPick(slot.index, key)} />
        </div>)}
    </div>
  );
}

const sides = {
  self: ['本家', 'You'], across: ['对家', 'Across'], left: ['左侧', 'Left'], right: ['右侧', 'Right'],
};

export function RiverReview({ slots, onChange, zh }: {
  slots: RiverSlot[]; onChange: (slots: RiverSlot[]) => void; zh: boolean;
}) {
  if (!slots.length) return null;
  const selected = slots.filter(s => s.included && s.key).length;
  const update = (index: number, choice: Partial<RiverSlot>) =>
    onChange(slots.map(s => s.index === index ? { ...s, ...choice } : s));
  const select = (slot: RiverSlot, key: string) =>
    update(slot.index, { key: key || null, included: !!key });
  return (
    <details className="my-2 rounded-xl border border-teal-200 bg-teal-50 p-2 text-xs text-teal-950">
      <summary className="cursor-pointer py-1 font-bold">
        {zh ? `核对桌上弃牌（可选）· ${selected}/${slots.length} 张`
          : `Check visible discards · ${selected} of ${slots.length} selected`}
      </summary>
      <p className="my-2">{zh
        ? '请逐张核对四方可见弃牌，跳过吃碰杠和看不清的牌。勾选后将用所选弃牌替换旧牌河。'
        : 'Check visible discards on all four sides. Skip melds and uncertain tiles. Selected discards replace the visible pool, without inferring play order.'}</p>
      <div className="mb-2 flex flex-wrap gap-2">
        <button type="button" className="rounded-lg bg-teal-800 px-3 py-2 text-white"
          disabled={!slots.some(s => s.key)}
          onClick={() => onChange(slots.map(s => ({ ...s, included: !!s.key })))}>
          {zh ? '选中看清的弃牌' : 'Confirm recognized tiles'}
        </button>
        <button type="button" className="rounded-lg border border-teal-500 px-3 py-2"
          onClick={() => onChange(slots.map(s => ({ ...s, included: false })))}>
          {zh ? '取消选择' : 'Deselect all'}
        </button>
      </div>
      <div className="grid grid-cols-3 gap-1 sm:grid-cols-6 lg:grid-cols-8">
        {slots.map(slot => {
          const label = sides[slot.side][zh ? 0 : 1];
          return <div key={slot.index} className={`min-w-0 rounded-lg border bg-white p-1 ${slot.included ? 'border-teal-600' : 'border-transparent'}`}>
            <label className="flex cursor-pointer flex-col items-center gap-1 py-1">
              <img className="h-12 object-contain" src={slot.preview} alt={label} />
              <span><input type="checkbox" disabled={!slot.key} checked={!!slot.included}
                onChange={e => update(slot.index, { included: e.target.checked })} /> {label}</span>
            </label>
            <select aria-label={zh ? `核对牌河第 ${slot.index+1} 张` : `Discard ${slot.index+1}`}
              value={slot.key ?? ''} onChange={e => select(slot, e.target.value)}
              className={`w-full rounded border p-1.5 ${slot.key ? 'bg-white' : 'bg-amber-100'}`}>
              <option value="">{zh ? '待核' : 'Check'}</option>
              {TILE_OPTIONS.map(t => <option key={t.key} value={t.key}>{zh ? t.name : t.key}</option>)}
            </select>
            <TileShortcuts slot={slot} zh={zh} onPick={k => select(slot, k)} />
          </div>;
        })}
      </div>
    </details>
  );
}
