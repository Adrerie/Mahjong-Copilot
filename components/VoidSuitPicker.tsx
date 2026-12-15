import React from 'react';
import { SUIT_LABELS, TEXT } from '../constants';
import { Suit, type Language } from '../types';

interface Props {
  lang: Language;
  value: Suit | null;
  onChange: (suit: Suit | null) => void;
}

export default function VoidSuitPicker({ lang, value, onChange }: Props) {
  const label = TEXT[lang].voidSuit;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-blue-50 px-3 py-1.5">
      <p className="text-sm text-[#1A237E] font-bold">
        {lang === 'zh' ? (value ? '本局定缺' : '先选定缺') : label}
      </p>
      <div className="flex gap-1">
        {[Suit.Man, Suit.Sou, Suit.Pin].map(s => (
          <button key={s} type="button" onClick={() => onChange(s === value ? null : s)}
            aria-pressed={value === s} aria-label={`${label} ${SUIT_LABELS[lang][s]}`}
            className={`min-w-12 px-1 h-10 rounded-lg font-bold text-sm transition-all border-2 ${value === s ? 'bg-[#FF006E] border-[#FF006E] text-white shadow-neu-sm' : 'bg-white border-gray-200 text-slate-600'}`}>
            {SUIT_LABELS[lang][s]}
          </button>
        ))}
      </div>
    </div>
  );
}
