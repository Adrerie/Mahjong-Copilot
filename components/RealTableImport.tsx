import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createTile } from '../constants';
import type { Language, Suit, Tile } from '../types';
import VoidSuitPicker from './VoidSuitPicker';
import { TILE_OPTIONS } from '../utils/mcrScreenshot';
import { keyFromModelLabel, readDetectorStatus, detectorUnavailableReason, uncertainDetection, type DetectionClass } from '../utils/realTableDetector';
import { manualFace, readScaledPhoto, readTablePhoto, rotateFace, scaledPhotoChoices, type Region, type ReviewedBox } from '../utils/realTablePhoto';
import { addTableSamples, matchTableFace, readTableSets, saveTableSets, type TableSet } from '../utils/realTableReferences';

interface Props {
  lang: Language;
  meldCount: number;
  voidSuit?: Suit | null;
  onApply: (hand: Tile[], visibleRiver: Tile[], keepMelds: boolean, chosenVoid?: Suit | null) => string | null;
}

const regions: Region[] = ['unassigned', 'hand', 'river', 'ignore'];
const optionFor = (key: string | null) => TILE_OPTIONS.find(t => t.key === key);
// A second label on the same detection can survive the photo reader's 0.10
// threshold even when the main label looks strong. Show it for review only.
const doubtful = (box: ReviewedBox) => !box.key || box.manual || box.reframed || uncertainDetection(box)
  || box.confidence < .55 || (box.topClasses?.[1]?.confidence ?? 0) >= .10
  || !!(box.secondRead && box.secondRead.confidence >= .60 && keyFromModelLabel(box.secondRead.label) !== box.key);
const firstToCheck = (row: ReviewedBox[]) => (row.find(b => !b.key) ?? row.find(doubtful) ?? row[0])?.id ?? null;
const toTile = (key: string): Tile => {
  const entry = optionFor(key)!;
  return createTile(entry.suit, entry.value);
};
const regionColor: Record<Region, string> = {
  hand: 'border-emerald-500 bg-emerald-400/15', river: 'border-blue-500 bg-blue-400/20',
  ignore: 'border-gray-400 opacity-50', unassigned: 'border-amber-400',
};
const actionStyle = 'rounded-lg border border-blue-200 bg-white px-2 py-2 text-xs font-bold text-[#1A237E] disabled:opacity-40';
type Scan = Awaited<ReturnType<typeof readTablePhoto>>;

const RealTableImport: React.FC<Props> = ({ lang, meldCount, voidSuit, onApply }) => {
  const zh = lang === 'zh';
  const [draftVoid, setDraftVoid] = useState<Suit | null>();
  const chosenVoid = draftVoid === undefined ? voidSuit : draftVoid;
  const regionNames = zh ? ['待选', '手牌', '牌河', '忽略'] : ['Other', 'Hand', 'River', 'Ignore'];
  const nameOf = (key: string | null) => {
    if (!key) return '?';
    if (zh) return optionFor(key)?.name ?? '?';
    return key.startsWith('z') ? ['East', 'South', 'West', 'North', 'White', 'Green', 'Red'][Number(key[1])-1] : key[1]+key[0];
  };
  const [ready, setReady] = useState(false);
  const [keptCount, setKeptCount] = useState(0);
  const [checked, setChecked] = useState<ReviewedBox['corners'][]>([]);
  const keepMelds = meldCount > 0 && keptCount === meldCount;
  const [scan, setScan] = useState<Scan | null>(null);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [missing, setMissing] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState('');
  const [error, setError] = useState('');
  const [sets, setSets] = useState(readTableSets);
  const [setName, setSetName] = useState('');
  const [newName, setNewName] = useState('');
  const [addingSet, setAddingSet] = useState(false);
  const [saved, setSaved] = useState('');
  const [placing, setPlacing] = useState(false);
  const [zoom, setZoom] = useState(1);
  const picker = useRef<HTMLInputElement>(null);
  const editor = useRef<HTMLDialogElement>(null);
  const faceEditor = useRef<HTMLDivElement>(null);
  const scaledRead = useRef<ReturnType<typeof readScaledPhoto> | null>(null);
  const [checkingScale, setCheckingScale] = useState(false);
  const [scaleResult, setScaleResult] = useState<{
    corners: ReviewedBox['corners']; choices: DetectionClass[] | null;
  } | null>(null);

  useEffect(() => {
    void readDetectorStatus().then(result => setReady(result.available));
  }, []);

  const boxes = scan?.boxes ?? [];
  const active = activeId === null ? undefined : boxes[activeId];
  // Corners identify this crop even when deleting a manual box renumbers the rest.
  const scaleReview = active && active.corners === scaleResult?.corners ? scaleResult : null;
  const currentSet = sets.find(s => s.name === setName);
  const match = useMemo(() => active && currentSet ? matchTableFace(active.ink, currentSet.samples) : null,
    [active, currentSet]);
  const hand = boxes.filter(b => b.region === 'hand').sort((a, b) => a.x1 - b.x1);
  const river = boxes.filter(b => b.region === 'river');
  const selected = [...hand, ...river];
  const shown = showAll || !selected.length ? boxes : selected;
  const handKeys = [...hand.map(b => b.key), ...missing];
  const keys = [...handKeys, ...river.map(b => b.key)];
  const unknown = keys.filter(k => !k).length;
  const needsCheck = (b: ReviewedBox) => !b.key || (doubtful(b) && !checked.includes(b.corners));
  const toCheck = selected.filter(needsCheck);
  const pending = toCheck.length;
  const extra = keys.find(k => k && keys.filter(item => item === k).length > 4);
  const required = 13 - (keepMelds ? 3 * meldCount : 0);
  const chooseAll = !handKeys.length && !river.length && [required, required + 1].includes(boxes.length)
    && boxes.every(b => b.region === 'unassigned');
  const canApply = [required, required + 1].includes(handKeys.length) && !unknown && !extra;
  const samples = boxes.filter(b => b.region !== 'ignore' && b.corrected && b.ink && b.key);

  const read = async (file?: File) => {
    if (!file || busy) return;
    setBusy(true); setError(''); setSaved('');
    editor.current?.showModal();
    editor.current?.scrollTo(0, 0);
    try {
      const result = await readTablePhoto(file, setPreview);
      scaledRead.current = null; setScaleResult(null); setCheckingScale(false);
      setMissing([]); setShowAll(false); setKeptCount(0); setChecked([]);
      const draft = [13, 14].includes(result.rowIds.length) ? result.rowIds.map(id => result.boxes[id]) : [];
      draft.forEach(b => { b.region = 'hand'; });
      setActiveId(firstToCheck(draft));
      setScan(result); setPlacing(false); setZoom(1);
    } catch {
      editor.current?.close();
      setError(zh ? '照片读取失败，请重新选图。' : 'Could not read this photo. Choose another.');
    } finally {
      setPreview(''); setBusy(false);
    }
  };

  const checkScale = async (box: ReviewedBox) => {
    if (!scan || busy) return;
    const request = scaledRead.current ??= readScaledPhoto(scan.image);
    setCheckingScale(true); setScaleResult(null);
    try {
      const readings = await request;
      if (scaledRead.current === request) {
        setScaleResult({ corners: box.corners, choices: scaledPhotoChoices(box, readings) });
      }
    } catch {
      if (scaledRead.current !== request) return;
      scaledRead.current = null;
      setScaleResult({ corners: box.corners, choices: null });
    } finally {
      if (!scaledRead.current || scaledRead.current === request) setCheckingScale(false);
    }
  };

  const focusTile = (box: ReviewedBox) => {
    setActiveId(box.id);
    if (doubtful(box)) void checkScale(box);
    requestAnimationFrame(() => faceEditor.current?.scrollIntoView({ block: 'nearest' }));
  };
  const update = (id: number, patch: Partial<ReviewedBox>) => {
    setError(''); setSaved(''); setActiveId(id);
    setScan(old => old && ({ ...old, boxes: old.boxes.map(b => b.id === id ? { ...b, ...patch } : b) }));
  };
  const place = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!placing || !scan) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const box = manualFace(scan.image, boxes, (e.clientX-rect.left)/rect.width, (e.clientY-rect.top)/rect.height);
    setScan({ ...scan, boxes: [...boxes, box] });
    focusTile(box); setPlacing(false); setError(''); setSaved('');
  };
  const removeManual = () => {
    if (!active?.manual) return;
    // Manual boxes are appended after all detections, so rowIds stay intact.
    setScan({ ...scan, boxes: boxes.filter(b => b !== active).map((b, id) => ({ ...b, id })) });
    setActiveId(null); setError(''); setSaved('');
  };
  const choose = (key: string | null) => {
    if (!active) return;
    if (key && !checked.includes(active.corners)) setChecked([...checked, active.corners]);
    update(active.id, { key, corrected: !!key && !!currentSet });
  };
  const rotate = () => {
    if (!active || !scan) return;
    const turned = rotateFace(scan.image, active);
    setChecked(old => old.map(c => c === active.corners ? turned.corners : c));
    update(active.id, turned);
  };
  const selectSet = (name: string) => {
    setSetName(name); setSaved(''); setError('');
    // Changing physical sets keeps the user's edits, but never carries enrolment across sets.
    setScan(old => old && ({ ...old, boxes: old.boxes.map(b => ({ ...b, corrected: false })) }));
  };
  const suggest = (row: number[]) => {
    const ids = row.filter(i => !['river', 'ignore'].includes(boxes[i].region));
    setError(''); setShowAll(false);
    setActiveId(firstToCheck(ids.map(i => boxes[i])));
    setScan({ ...scan, boxes: boxes.map(b => {
      if (ids.includes(b.id)) return { ...b, region: 'hand' };
      return b.region === 'hand' ? { ...b, region: 'unassigned' } : b;
    }) });
  };

  const persist = (next: TableSet[]) => {
    if (!saveTableSets(next)) {
      setError(zh ? '本机空间不足或存储不可用，未保存牌组。' : 'Local storage unavailable. References were not saved.');
      return false;
    }
    setSets(next);
    return true;
  };
  const addSet = () => {
    const name = newName.trim();
    if (!name || sets.some(s => s.name === name)) return;
    if (persist([...sets, { name, samples: [] }])) {
      selectSet(name); setNewName(''); setAddingSet(false);
    }
  };
  const saveSamples = () => {
    if (!currentSet || !samples.length) return true;
    const updated = addTableSamples(currentSet.samples, samples.map(b => ({ key: b.key, ink: b.ink })));
    if (persist(sets.map(s => s === currentSet ? { ...s, samples: updated } : s))) {
      setError('');
      setSaved(zh ? '本次核对的牌面已记入当前牌组。' : 'Reviewed faces saved to this set.');
      setScan({ ...scan, boxes: boxes.map(b => ({ ...b, corrected: false })) });
      return true;
    }
    return false;
  };
  const apply = () => {
    if (!canApply || chosenVoid === null) return;
    const reason = onApply(handKeys.map(toTile), river.map(b => toTile(b.key)), keepMelds, chosenVoid);
    setError(reason ?? '');
    if (reason) return;
    editor.current?.close();
    saveSamples();
  };

  const choices = new Set<string>();
  const candidate = (b?: DetectionClass) => {
    const key = b && keyFromModelLabel(b.label);
    if (key) choices.add(key);
  };
  if (active) {
    if (active.key) choices.add(active.key);
    if (match && match.similarity >= .60) choices.add(match.key);
    scaleReview?.choices?.forEach(candidate);
    candidate(active);
    candidate(active.alternative);
    candidate(active.secondRead);
    if (active.samePhoto) choices.add(active.samePhoto.key);
    if (active.mark) choices.add(active.mark);
    active.topClasses?.slice(1, 3).forEach(candidate);
  }
  const needsAndroid = detectorUnavailableReason() !== null;

  return (
    <div className="min-w-0 text-xs">
      <input ref={picker} type="file" hidden accept="image/jpeg,image/png,image/webp"
        onChange={e => { void read(e.target.files?.[0]); e.target.value = ''; }} />
      <button type="button" disabled={!ready || busy} onClick={() => picker.current?.click()}
        className="flex w-full items-center gap-2 rounded-2xl border-2 border-blue-200 bg-white p-3 text-left text-[#1A237E] disabled:text-slate-500">
        <svg aria-hidden="true" viewBox="0 0 24 24" className="h-6 w-6 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8">
          <path d="M4 6h3l2-3h6l2 3h3a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z" />
          <circle cx="12" cy="13" r="4" />
        </svg>
        <span>
          <strong className="block text-sm font-black">{busy ? (zh ? '识别中…' : 'Reading…') : (zh ? '拍照或选照片' : 'Table photo')}</strong>
          <span className="block mt-0.5 text-xs text-slate-600">{needsAndroid ? (zh ? '需安卓版' : 'Requires Android')
            : !ready ? (zh ? '暂不可用' : 'Unavailable') : (zh ? '识别手边的麻将牌' : 'Read tiles on your table')}</span>
        </span>
      </button>
      {scan && <button type="button" className="mt-1 py-2 text-blue-800 underline" disabled={busy} onClick={() => editor.current?.showModal()}>
        {zh ? '继续核对上一张' : 'Review last photo'}
      </button>}
      {error && <p role="alert" className="mt-2 text-red-700">{error}</p>}
      {saved && <p role="status" className="mt-2 text-teal-800">{saved}</p>}
      <dialog ref={editor} onClose={() => { setPlacing(false); setDraftVoid(undefined); }} aria-label={zh ? '核对手牌' : 'Check your hand'}
        className="mc-photo-editor rounded-2xl bg-white text-xs text-slate-800 shadow-xl">
        {busy ? <div className="space-y-3 p-4">
          <div className="flex items-center gap-3">
            <span className="h-5 w-5 rounded-full border-2 border-blue-200 border-t-blue-800 motion-safe:animate-spin" />
            <strong role="status" className="text-base text-blue-950">{preview
              ? (zh ? '正在识别牌面…' : 'Reading tiles…')
              : (zh ? '正在打开照片…' : 'Opening photo…')}</strong>
            <button type="button" className="ml-auto p-2 text-blue-800" onClick={() => editor.current?.close()}>
              {zh ? '收起' : 'Close'}
            </button>
          </div>
          {preview && <img src={preview} alt="" className="mx-auto max-h-[62vh] max-w-full rounded-xl" />}
        </div> : <>
        <header className="sticky top-0 z-20 border-b bg-white p-2">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-base text-[#1A237E] font-black">{zh ? '核对手牌' : 'Check your hand'}</h3>
            <strong role="status" className={pending ? 'text-red-700' : 'text-teal-800'}>
              {!handKeys.length && boxes.length
                ? (zh ? `找到 ${boxes.length} 张，请选手牌` : `${boxes.length} found. Select your hand`)
                : (zh ? `${handKeys.length} 张 · 待确认 ${pending} 张` : `${handKeys.length} tiles · ${pending} to check`)}
            </strong>
            {!!pending && <button type="button" className={actionStyle} onClick={() => {
              focusTile(toCheck[(toCheck.findIndex(b => b === active) + 1) % pending]);
            }}>{zh ? '核对问号牌' : 'Check marked tiles'}</button>}
            <button type="button" className="ml-auto p-2 text-blue-800" onClick={() => editor.current?.close()}>
              {zh ? '收起' : 'Close'}
            </button>
          </div>
          {chosenVoid !== undefined && <VoidSuitPicker lang={lang} value={chosenVoid}
            onChange={s => { setDraftVoid(s); setError(''); }} />}
          {meldCount > 0 && <label className="flex items-center gap-2 py-1">
            <input type="checkbox" checked={keepMelds} onChange={e => {
              setKeptCount(e.target.checked ? meldCount : 0); setError('');
              if (e.target.checked && !handKeys.length && scan && [13, 14].includes(scan.rowIds.length + 3 * meldCount)) {
                suggest(scan.rowIds);
              }
            }} />
            {zh ? `保留已录的 ${meldCount} 副面子` : `Keep ${meldCount} recorded meld(s)`}
          </label>}
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 text-slate-600">
              {extra ? (zh ? `${nameOf(extra)}超过四张` : `Too many ${nameOf(extra)}`)
                : unknown ? (zh ? '点待确认的牌选牌名' : 'Tap unknown tiles to identify them')
                : canApply && pending ? (zh ? '请核对标有问号的牌' : 'Check the tiles marked ?')
                : canApply ? (zh ? '请核对选中的牌，可撤销' : 'Check selected tiles. You can undo.')
                : chooseAll ? (zh ? '照片里的牌都是你的手牌吗？' : 'Are all these tiles in your hand?')
                : !boxes.length && !handKeys.length ? (zh ? '没找到牌，点补漏牌或换张照片。' : 'No tiles found. Add a tile or try another photo.')
                : (zh ? `选 ${required} 或 ${required+1} 张手牌` : `Select ${required} or ${required+1} tiles`)}
            </span>
            {chooseAll ? <button type="button" onClick={() => suggest(boxes.map(b => b.id))}
              className="shrink-0 rounded-xl bg-blue-800 px-4 py-3 text-sm font-black text-white">
              {zh ? `选全部 ${boxes.length} 张` : `Select all ${boxes.length} tiles`}
            </button> : <button type="button" disabled={!canApply || chosenVoid === null} onClick={apply}
              className="shrink-0 rounded-xl bg-[#CCFF00] px-4 py-3 text-sm font-black text-black disabled:bg-slate-100 disabled:text-slate-500">
              {zh ? '确认并分析' : 'Confirm & analyze'}
            </button>}
          </div>
          {error && <p role="alert" className="mt-2 text-red-700">{error}</p>}
        </header>
        <div className="p-2 sm:p-3">
          {scan && <div className="grid gap-3 lg:grid-cols-[1.15fr_1fr] items-start">
            <div className="min-w-0 lg:sticky lg:top-36">
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <button type="button" className={actionStyle} aria-pressed={placing} onClick={() => setPlacing(!placing)}>
                  {placing ? (zh ? '取消补牌' : 'Cancel') : (zh ? '＋ 补漏牌' : '+ Add on photo')}
                </button>
                {[1, 2, 3].map(n => <button type="button" key={n} aria-pressed={zoom === n}
                  className={actionStyle + (zoom === n ? ' ring-2 ring-blue-500' : '')}
                  onClick={() => setZoom(n)}>{n}×</button>)}
                {placing && <strong role="status" className="text-blue-800">
                    {zh ? '在照片上点一下漏掉的牌，再选牌名。' : 'Tap the missing tile in the photo, then choose its name.'}
                </strong>}
              </div>
              <div className="rounded-xl bg-slate-100 overflow-auto max-h-[28vh] lg:max-h-[62vh] [--photo-h:28vh] lg:[--photo-h:62vh]">
                <div className="relative mx-auto" style={{
                  width: `min(${zoom * 100}%, calc(var(--photo-h) * ${zoom * scan.image.width / scan.image.height}))`,
                }}>
                  <img src={scan.photo} alt={zh ? '本机牌桌照片' : 'Local table photo'} draggable={false}
                    onClick={place} className={`block w-full select-none ${placing ? 'cursor-crosshair' : ''}`} />
                  {boxes.map(b => (
                    <button key={b.id} type="button" disabled={placing}
                      aria-label={zh ? `第${b.id + 1}张，${regionNames[regions.indexOf(b.region)]}，点按切换` :
                        `Tile ${b.id + 1}, ${b.region}, tap to change`}
                      onClick={() => {
                        update(b.id, { region: regions[(regions.indexOf(b.region)+1)%4] });
                        if (doubtful(b)) void checkScale(b);
                      }}
                      className={`absolute disabled:pointer-events-none border-2 rounded-sm ${regionColor[b.region]} ${b === active ? 'ring-2 ring-pink-600 z-10' : ''}`}
                      style={{ left: `${b.x1*100}%`, top: `${b.y1*100}%`, width: `${(b.x2-b.x1)*100}%`, height: `${(b.y2-b.y1)*100}%` }}>
                      <span className="absolute bottom-0 left-0 text-[9px] bg-white/90 text-black">{b.id + 1}</span>
                    </button>
                  ))}
                </div>
              </div>

              <p className="mt-2 text-gray-600">{zh ? '点照片改选。绿色是手牌，蓝色是弃牌。' :
                'Tap to change the selection. Green is your hand, blue is the river.'}</p>
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => suggest(scan.rowIds)} disabled={!scan.rowIds.length} className={actionStyle}>
                  {zh ? `选前排 ${scan.rowIds.length} 张` : `Select front row (${scan.rowIds.length})`}
                </button>
                {scan.rowIds.length === 14 && <button type="button" className={actionStyle}
                  onClick={() => suggest(scan.rowIds.slice(0, 13))}>{zh ? '只选前 13 张' : 'First 13 only'}</button>}
                {!chooseAll && [required, required+1].includes(boxes.length) && hand.length !== boxes.length && scan.rowIds.length < boxes.length &&
                  <button type="button" className={actionStyle} onClick={() => suggest(boxes.map(b => b.id))}>
                    {zh ? `选全部 ${boxes.length} 张` : `Select all ${boxes.length} tiles`}
                  </button>}
                <button type="button" className={actionStyle} onClick={() => {
                  setScan({ ...scan, boxes: boxes.map(b => ({ ...b, region: 'unassigned' })) });
                  setActiveId(null); setError('');
                }}>{zh ? '取消全选' : 'Clear selection'}</button>
                <strong className="text-blue-800">{zh ? `牌河 ${river.length}` : `River ${river.length}`}</strong>
                {!!selected.length && <button type="button" className="ml-auto underline" onClick={() => setShowAll(!showAll)}>
                  {showAll ? (zh ? '只看已选' : 'Selected only') : (zh ? '查看全部' : 'Show all')}
                </button>}
              </div>
              <div className="mt-2 grid grid-cols-7 gap-1 max-h-56 overflow-y-auto">
                {shown.map(b => <button type="button" key={b.id} aria-pressed={active === b}
                  aria-label={`#${b.id+1} ${nameOf(b.key)}`} onClick={() => focusTile(b)}
                  className={`min-w-0 p-0.5 rounded-lg border-2 ${regionColor[b.region]} ${b === active ? 'outline outline-pink-600 -outline-offset-2' : ''}`}>
                  <img className="mx-auto w-full max-w-12 rounded" alt="" src={b.preview} />
                  <span className={needsCheck(b) ? 'font-black text-red-700' : 'font-bold'}>{b.key ? nameOf(b.key) + (needsCheck(b) ? '?' : '') : (zh ? '待确认' : '?')}</span>
                </button>)}
              </div>
              {active && <div ref={faceEditor} className="mt-3 scroll-mt-16 rounded-xl p-2 bg-blue-50">
                <div className="flex items-start gap-3">
                  <div className="shrink-0">
                    <img src={active.preview} alt={zh ? '牌面' : 'Tile face'} className="w-14 rounded-lg" />
                    <button type="button" className="mt-1 w-full underline py-1" onClick={rotate}>
                      {zh ? '旋转 90°' : 'Turn 90°'}
                    </button>
                  </div>
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex gap-1 items-center flex-wrap">
                      <strong>#{active.id+1}</strong>
                      {active.manual && <button type="button" className="p-2 text-red-700 underline" onClick={removeManual}>
                        {zh ? '移除补牌' : 'Remove tile'}
                      </button>}
                      {regions.map((r, i) => <button type="button" key={r} aria-pressed={active.region === r}
                        className={`rounded-lg px-2 py-2 font-bold ${active.region === r ? 'bg-[#1A237E] text-white' : 'bg-white text-gray-600'}`}
                        onClick={() => update(active.id, { region: r })}>{regionNames[i]}</button>)}
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <select aria-label={zh ? '核对牌面' : 'Review face'} className="rounded-lg border p-2 text-sm font-bold"
                        value={active.key ?? ''} onChange={e => choose(e.target.value || null)}>
                        <option value="">{zh ? '未知 / 红五' : 'Unknown / red five'}</option>
                        {TILE_OPTIONS.map(t => <option key={t.key} value={t.key}>{nameOf(t.key)}</option>)}
                      </select>
                      {currentSet && active.region !== 'ignore' && active.ink && active.key && <label className="flex items-center gap-1">
                        <input type="checkbox" checked={!!active.corrected} onChange={e => update(active.id, { corrected: e.target.checked })} />
                        {zh ? '记住该牌面' : 'Remember face'}</label>}
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {Array.from(choices, key => (
                        <button type="button" key={key} className={actionStyle} onClick={() => choose(key)}>
                          {nameOf(key)}
                        </button>
                      ))}
                      {!scaleReview?.choices && <button type="button" className={actionStyle}
                        disabled={checkingScale || busy} onClick={() => checkScale(active)}>
                        {checkingScale ? (zh ? '查找中…' : 'Checking…') : (zh ? '更多候选' : 'More choices')}
                      </button>}
                    </div>
                    {scaleReview && !scaleReview.choices?.length && <p role="status" className="text-slate-600">
                      {scaleReview.choices === null ? (zh ? '查找失败，可重试或手选。' : 'Try again or pick manually.')
                        : (zh ? '没有其他候选，请手选。' : 'No other matches. Pick manually.')}
                    </p>}
                  </div>
                </div>
              </div>}
              {saved && <p role="status" className="mt-2 text-teal-800">{saved}</p>}
              <div className="mt-3 flex gap-2 flex-wrap items-center">
                {missing.map((key, i) => <div key={i} className="flex gap-1 rounded-lg border">
                  <select aria-label={zh ? `补录第${i+1}张` : `Missing tile ${i+1}`} className="p-2 rounded-lg" value={key}
                    onChange={e => setMissing(old => old.map((value, n) => i === n ? e.target.value : value))}>
                    <option value="">{zh ? '选择牌面' : 'Choose face'}</option>
                    {TILE_OPTIONS.map(t => <option key={t.key} value={t.key}>{nameOf(t.key)}</option>)}
                  </select>
                  <button type="button" onClick={() => setMissing(old => old.filter((_, n) => i !== n))}
                    className="px-2">{zh ? '删除' : 'Remove'}</button>
                </div>)}
                <button type="button" disabled={handKeys.length >= 14} className={actionStyle}
                  onClick={() => setMissing(old => [...old, ''])}>{zh ? '+ 补一张手牌' : '+ Missing tile'}</button>
              </div>
            </div>
          </div>}
          <details className="mt-3 rounded-xl bg-slate-50 p-2">
            <summary className="cursor-pointer py-1 font-bold text-slate-700">{zh ? '牌组设置' : 'Tile set settings'}</summary>
            <div className="flex items-center gap-2 flex-wrap">
              <select aria-label={zh ? '牌组' : 'Physical set'} className="border rounded-lg p-2 max-w-full"
                value={setName} onChange={e => selectSet(e.target.value)}>
                <option value="">{zh ? '不记住牌面' : 'Do not save faces'}</option>
                {sets.map(s => <option key={s.name} value={s.name}>{s.name} · {s.samples.length}</option>)}
              </select>
              <button type="button" className={actionStyle} onClick={() => setAddingSet(!addingSet)}>
                {addingSet ? (zh ? '取消' : 'Cancel') : (zh ? '+ 新牌组' : '+ New set')}
              </button>
            </div>
            {addingSet && <div className="mt-2 flex gap-2">
              <input placeholder={zh ? '给这副实体牌取名' : 'Name this physical set'} maxLength={32} value={newName}
                className="border rounded-lg min-w-0 flex-1 p-2" onChange={e => setNewName(e.target.value)} />
              <button type="button" className={actionStyle} onClick={addSet}
                disabled={!newName.trim() || sets.some(s => s.name === newName.trim())}>{zh ? '创建' : 'Create'}</button>
            </div>}
            {currentSet && <div className="mt-2 flex flex-wrap items-center gap-2 text-gray-600">
              <span>{zh ? '改牌后默认记住这张牌，可取消勾选。只保存牌面样本，不保存原照片。' :
                'Edited faces are checked. Save here or on import. Skips ignored tiles. Up to 3 per tile, no photos.'}</span>
              <button type="button" className="underline" onClick={() => {
                if (window.confirm(zh ? `移除「${setName}」和它的本机参考样本？` : `Remove ${setName} and its local samples?`) &&
                  persist(sets.filter(s => s !== currentSet))) selectSet('');
              }}>{zh ? '移除牌组' : 'Remove set'}</button>
            </div>}
                {currentSet && !!samples.length && <button type="button" className={`mt-2 ${actionStyle}`} onClick={saveSamples}>
                  {zh ? `仅保存 ${samples.length} 个参考，不导入局面` : `Save ${samples.length} references without importing`}
                </button>}
          </details>
        </div>
        </>}
      </dialog>
    </div>
  );
};

export default RealTableImport;
