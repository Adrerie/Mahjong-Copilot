import React from 'react';
import { GameMode, Language } from '../types';
import { TEXT, THEME } from '../constants';

interface Props {
  onSelect: (mode: GameMode) => void;
  lang: Language;
}

const ModeSelection: React.FC<Props> = ({ onSelect, lang }) => {
  const t = TEXT[lang];

  return (
    <div className={`mc-screen flex flex-col items-center justify-center overflow-y-auto bg-gradient-to-br ${THEME.bgGradient}`}
      style={{
        paddingTop: 'calc(1.5rem + var(--safe-top))',
        paddingBottom: 'calc(1.5rem + var(--safe-bottom))',
        paddingInline: 'calc(1.5rem + var(--safe-left)) calc(1.5rem + var(--safe-right))',
      }}>
      
      <div className="mb-12 text-center shrink-0">
        <div className="inline-block bg-[#CCFF00] px-4 py-1 rounded-full border-2 border-black shadow-neu-sm mb-4 transform -rotate-2">
            <span className="font-black text-xs tracking-widest uppercase">{lang === 'zh' ? '麻将助手' : 'Mahjong assistant'}</span>
        </div>
        <h1 className="text-5xl font-black text-[#1A237E] mb-2 tracking-tight">
          Mahjong<br/><span className="text-transparent bg-clip-text bg-gradient-to-r from-blue-600 to-purple-600">Copilot</span>
        </h1>
      </div>

      <div className="w-full max-w-md lg:max-w-lg space-y-6">
        {/* Card 1: MCR */}
        <button
          onClick={() => onSelect(GameMode.MCR)}
          className="group w-full relative overflow-hidden bg-white border-2 border-blue-100 hover:border-[#1A237E] rounded-3xl p-6 shadow-sm hover:shadow-neu transition-all duration-200 transform hover:-translate-y-1"
        >
          <div className="absolute top-0 right-0 p-4 opacity-5 group-hover:opacity-10 transition-opacity">
             <span className="text-9xl font-serif">萬</span>
          </div>
          <div className="relative z-10 text-left">
            <div className="flex items-center gap-2 mb-2">
                <span className="w-3 h-3 rounded-full bg-blue-500"></span>
                <h2 className="text-xl font-black text-[#1A237E]">{t.mcr}</h2>
            </div>
            <p className="text-gray-500 font-bold text-sm pl-5">{t.mcrDesc}</p>
          </div>
        </button>

        {/* Card 2: Sichuan */}
        <button
          onClick={() => onSelect(GameMode.Sichuan)}
          className="group w-full relative overflow-hidden bg-white border-2 border-red-100 hover:border-[#FF006E] rounded-3xl p-6 shadow-sm hover:shadow-neu transition-all duration-200 transform hover:-translate-y-1"
        >
          <div className="absolute top-0 right-0 p-4 opacity-5 group-hover:opacity-10 transition-opacity">
            <span className="text-9xl font-serif">🀄</span>
          </div>
          <div className="relative z-10 text-left">
             <div className="flex items-center gap-2 mb-2">
                <span className="w-3 h-3 rounded-full bg-[#FF006E]"></span>
                <h2 className="text-xl font-black text-[#1A237E]">{t.sichuan}</h2>
             </div>
             <p className="text-gray-500 font-bold text-sm pl-5">{t.sichuanDesc}</p>
          </div>
        </button>
      </div>

      <p className="mt-10 text-slate-600 text-sm text-center">
        {lang === 'zh' ? '选择玩法，录入手牌或选截图，看进张和出牌建议。'
          : 'Choose a game, then enter tiles or select a screenshot for advice.'}
      </p>
    </div>
  );
};

export default ModeSelection;
