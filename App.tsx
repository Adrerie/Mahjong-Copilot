import React, { useState } from 'react';
import { GameMode, Language } from './types';
import ModeSelection from './components/ModeSelection';
import InputScreen from './components/InputScreen';
import { readOverlayStatus, stopOverlay } from './utils/gameOverlay';

const App: React.FC = () => {
  const [currentMode, setCurrentMode] = useState<GameMode | null>(null);
  const [lang, setLang] = useState<Language>('zh'); // Default to Chinese

  const handleModeSelect = (mode: GameMode) => {
    setCurrentMode(mode);
  };

  const handleBack = async () => {
    // The mode owns the frame listener. Do not keep sharing with no one to read the frames.
    if ((await readOverlayStatus()).running) await stopOverlay();
    setCurrentMode(null);
  };

  return (
    <div className="mc-screen bg-[#F0F8FF] text-[#37474F] antialiased">
      {!currentMode ? (
        <ModeSelection onSelect={handleModeSelect} lang={lang} />
      ) : (
        <InputScreen key={currentMode} mode={currentMode} lang={lang} setLang={setLang} onBack={handleBack} />
      )}
    </div>
  );
};

export default App;
