import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createTile } from '../constants';
import type { Language, Tile } from '../types';
import { TILE_OPTIONS } from '../utils/mcrScreenshot';
import { keyFromModelLabel, readDetectorStatus, type RawDetection } from '../utils/realTableDetector';
import { readTablePhoto, rotateFace, type Region, type ReviewedBox } from '../utils/realTablePhoto';
import { addTableSamples, matchTableFace, readTableSets, saveTableSets, type TableSet } from '../utils/realTableReferences';

interface Props {
  lang: Language;
  onApply: (hand: Tile[], visibleRiver: Tile[]) => string | null;
}

const regions: Region[] = ['unassigned', 'hand', 'river', 'ignore'];
const optionFor = (key: string | null) => TILE_OPTIONS.find(t => t.key === key);
const nameOf = (key: string | null) => optionFor(key)?.name ?? '?';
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

const RealTableImport: React.FC<Props> = ({ lang, onApply }) => {
  const zh = lang === 'zh';
  const regionNames = zh ? ['未分配', '手牌', '牌河', '忽略'] : ['Unassigned', 'Hand', 'River', 'Ignore'];
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState('');
  const [scan, setScan] = useState<Scan | null>(null);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [missing, setMissing] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sets, setSets] = useState(readTableSets);
  const [setName, setSetName] = useState('');
  const [newName, setNewName] = useState('');
  const [addingSet, setAddingSet] = useState(false);
  const [saved, setSaved] = useState('');
  const editor = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    void readDetectorStatus().then(result => {
      setReady(result.available);
      setStatus(result.available ? '' : result.reason ?? 'Model unavailable');
    });
  }, []);

  const boxes = scan?.boxes ?? [];
  const active = activeId === null ? undefined : boxes[activeId];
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
  const extra = keys.find(k => k && keys.filter(item => item === k).length > 4);
  const canApply = [13, 14].includes(handKeys.length) && !unknown && !extra;
  const samples = boxes.filter(b => b.region !== 'ignore' && b.corrected && b.ink && b.key);

  const read = async (file?: File) => {
    if (!file || busy) return;
    setBusy(true); setError('');
    try {
      const result = await readTablePhoto(file);
      setSaved(''); setMissing([]); setActiveId(null); setShowAll(false);
      setScan(result);
      editor.current?.showModal();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const update = (id: number, patch: Partial<ReviewedBox>) => {
    setError(''); setSaved(''); setActiveId(id);
    setScan(old => old && ({ ...old, boxes: old.boxes.map(b => b.id === id ? { ...b, ...patch } : b) }));
  };
  const choose = (key: string | null) => {
    if (active) update(active.id, { key, corrected: !!key && !!currentSet });
  };
  const selectSet = (name: string) => {
    setSetName(name); setSaved(''); setError('');
    // Changing physical sets keeps the user's edits, but never carries enrolment across sets.
    setScan(old => old && ({ ...old, boxes: old.boxes.map(b => ({ ...b, corrected: false })) }));
  };
  const suggest = (row: number[]) => {
    const ids = row.filter(i => !['river', 'ignore'].includes(boxes[i].region));
    setError(''); setShowAll(false);
    setActiveId(ids.find(i => !boxes[i].key) ?? ids[0] ?? null);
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
    if (!currentSet || !samples.length) return;
    const updated = addTableSamples(currentSet.samples, samples.map(b => ({ key: b.key, ink: b.ink })));
    if (persist(sets.map(s => s === currentSet ? { ...s, samples: updated } : s))) {
      setError('');
      setSaved(zh ? '本次核对的牌面已记入当前牌组。' : 'Reviewed faces saved to this set.');
      setScan({ ...scan, boxes: boxes.map(b => ({ ...b, corrected: false })) });
    }
  };
  const apply = () => {
    if (!canApply) return;
    const reason = onApply(handKeys.map(toTile), river.map(b => toTile(b.key)));
    setError(reason ?? '');
    if (reason) return;
    editor.current?.close();
    saveSamples();
  };

  const candidate = (source: string, b?: RawDetection) => {
    if (!b) return null;
    const key = keyFromModelLabel(b.label);
    return <button type="button" className={actionStyle} onClick={() => choose(key)} disabled={!key}>
      {source} {key ? nameOf(key) : b.label} · {b.confidence.toFixed(2)}
    </button>;
  };

  return (
    <details className="bg-white rounded-2xl border-2 border-blue-100 p-3 text-xs">
      <summary className="cursor-pointer text-sm font-black text-[#1A237E]">
        {zh ? '真实牌桌照片 · 本机 YOLO（实验功能）' : 'Real-table photo · offline YOLO (experimental)'}
      </summary>
      <p className="mt-2 text-gray-600">{zh
        ? '只在本机识别。先试选前排或点框分配，再核对单牌。只把确定的公开弃牌标为牌河。'
        : 'On-device only. Select a row or tap boxes, then check the faces. Mark only confirmed discards as river.'}</p>
      {status && <p className="mt-1 text-gray-500">{status}</p>}
      {ready && <div className="flex flex-wrap items-center gap-2 mt-3">
        <label className="inline-flex rounded-lg bg-[#1A237E] text-white font-bold px-3 py-2.5 cursor-pointer">
          {busy ? (zh ? '识别中…' : 'Reading…') : (zh ? '选择牌桌照片' : 'Choose photo')}
          <input className="sr-only" type="file" accept="image/jpeg,image/png,image/webp"
            disabled={busy} onChange={e => { void read(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
        {scan && <button type="button" className={actionStyle} disabled={busy} onClick={() => editor.current?.showModal()}>
          {zh ? '继续核对上一张' : 'Review last photo'}
        </button>}
      </div>}
      {error && <p role="alert" className="mt-2 text-red-700">{error}</p>}
      {saved && <p role="status" className="mt-2 text-teal-800">{saved}</p>}
      <dialog ref={editor} aria-label={zh ? '核对实拍手牌' : 'Review table photo'}
        className="mc-photo-editor rounded-2xl bg-white text-xs text-slate-800 shadow-xl">
        <header className="sticky top-0 z-20 flex flex-wrap items-center gap-2 border-b bg-white p-3">
          <h3 className="text-base text-[#1A237E] font-black">{zh ? '核对实拍手牌' : 'Review table photo'}</h3>
          <button type="button" className={`${actionStyle} ml-auto`} onClick={() => editor.current?.close()}>
            {zh ? '收起' : 'Close'}
          </button>
        </header>
        <div className="p-3">
          <div className="flex items-center gap-2 flex-wrap">
            <select aria-label={zh ? '现实牌组' : 'Physical set'} className="border rounded-lg p-2 max-w-full"
              value={setName} onChange={e => selectSet(e.target.value)}>
              <option value="">{zh ? '不使用参考库' : 'No references'}</option>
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
            <span>{zh ? '修改牌面会勾选记住。可单独保存，也可导入时保存。忽略的框不记，每种最多 3 份，不存原图。' :
              'Edited faces are checked. Save here or on import. Skips ignored tiles. Up to 3 per tile, no photos.'}</span>
            <button type="button" className="underline" onClick={() => {
              if (window.confirm(zh ? `移除「${setName}」和它的本机参考样本？` : `Remove ${setName} and its local samples?`) &&
                persist(sets.filter(s => s !== currentSet))) selectSet('');
            }}>{zh ? '移除牌组' : 'Remove set'}</button>
          </div>}
          {scan && <div className="mt-3 grid gap-4 lg:grid-cols-[1.15fr_1fr] items-start">
            <div className="min-w-0 lg:sticky lg:top-16">
              <div className="rounded-xl bg-slate-100 px-1 py-2">
                <div className="relative mx-auto w-fit max-w-full">
                  <img src={scan.photo} alt={zh ? '本机牌桌照片' : 'Local table photo'} className="block max-w-full max-h-[42vh] lg:max-h-[62vh] w-auto" />
                  {boxes.map(b => (
                    <button key={b.id} type="button"
                      aria-label={zh ? `第${b.id + 1}张，${regionNames[regions.indexOf(b.region)]}，点按切换` :
                        `Tile ${b.id + 1}, ${b.region}, tap to change`}
                      onClick={() => update(b.id, { region: regions[(regions.indexOf(b.region)+1)%4] })}
                      className={`absolute border-2 rounded-sm ${regionColor[b.region]} ${b === active ? 'ring-2 ring-pink-600 z-10' : ''}`}
                      style={{ left: `${b.x1*100}%`, top: `${b.y1*100}%`, width: `${(b.x2-b.x1)*100}%`, height: `${(b.y2-b.y1)*100}%` }}>
                      <span className="absolute bottom-0 left-0 text-[9px] bg-white/90 text-black">{b.id + 1}</span>
                    </button>
                  ))}
                </div>
              </div>
              <p className="mt-3 text-gray-500" role="status">
                {zh ? `检出 ${boxes.length} 个候选 · 共 ${scan.elapsedMs} ms` : `${boxes.length} candidates · ${scan.elapsedMs} ms total`}
                {' · YOLO '}{scan.firstMs}{scan.secondMs !== null ? ` + ${scan.secondMs}` : ''} ms
              </p>
              <p className="mt-2 text-gray-600">{zh ? '点照片框切换归属，点单牌放大纠错。黄框未分配，绿框手牌，蓝框牌河。' :
                'Tap a photo box to cycle regions. Tap a crop to edit. Amber unassigned, green hand, blue river.'}</p>
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => suggest(scan.rowIds)} disabled={!scan.rowIds.length} className={actionStyle}>
                  {zh ? `试选前排 ${scan.rowIds.length} 张` : `Select front row (${scan.rowIds.length})`}
                </button>
                {scan.rowIds.length === 14 && <button type="button" className={actionStyle}
                  onClick={() => suggest(scan.rowIds.slice(0, 13))}>{zh ? '只选前 13 张' : 'First 13 only'}</button>}
                {[13, 14].includes(boxes.length) && scan.rowIds.length < boxes.length &&
                  <button type="button" className={actionStyle} onClick={() => suggest(boxes.map(b => b.id))}>
                    {zh ? `试选全部 ${boxes.length} 框` : `Select all ${boxes.length} boxes`}
                  </button>}
                <button type="button" className={actionStyle} onClick={() => {
                  setScan({ ...scan, boxes: boxes.map(b => ({ ...b, region: 'unassigned' })) });
                  setActiveId(null); setError('');
                }}>{zh ? '清空归属' : 'Clear regions'}</button>
                <strong className="text-emerald-800">{zh ? `手牌 ${handKeys.length}` : `Hand ${handKeys.length}`}</strong>
                <strong className="text-blue-800">{zh ? `牌河 ${river.length}` : `River ${river.length}`}</strong>
                {!!selected.length && <button type="button" className="ml-auto underline" onClick={() => setShowAll(!showAll)}>
                  {showAll ? (zh ? '只看已选' : 'Selected only') : (zh ? '查看全部' : 'Show all')}
                </button>}
              </div>
              <div className="mt-2 flex gap-1 flex-wrap max-h-48 overflow-y-auto">
                {shown.map(b => <button type="button" key={b.id} aria-pressed={active === b}
                  aria-label={`#${b.id+1} ${nameOf(b.key)}`} onClick={() => setActiveId(b.id)}
                  className={`shrink-0 p-0.5 rounded-lg border-2 ${regionColor[b.region]} ${b === active ? 'outline outline-pink-600 -outline-offset-2' : ''}`}>
                  <img className="w-10 rounded" alt="" src={b.preview} />
                  <span className={b.key ? 'font-bold' : 'font-black text-red-700'}>{b.key ? nameOf(b.key) : (zh ? '待核' : '?')}</span>
                </button>)}
              </div>
              {active && <div className="mt-3 rounded-xl p-2 bg-blue-50">
                <div className="flex items-start gap-3">
                  <div className="shrink-0">
                    <img src={active.preview} alt={zh ? '校正后牌面' : 'Rectified face'} className="w-16 rounded-lg" />
                    <button type="button" className="mt-1 w-full underline py-1" onClick={() => update(active.id, rotateFace(scan.image, active))}>
                      {zh ? '旋转 90°' : 'Turn 90°'}
                    </button>
                  </div>
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex gap-1 items-center flex-wrap">
                      <strong>#{active.id+1}</strong>
                      {regions.map((r, i) => <button type="button" key={r} aria-pressed={active.region === r}
                        className={`rounded-lg px-2 py-2 font-bold ${active.region === r ? 'bg-[#1A237E] text-white' : 'bg-white text-gray-600'}`}
                        onClick={() => update(active.id, { region: r })}>{regionNames[i]}</button>)}
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <select aria-label={zh ? '核对牌面' : 'Review face'} className="rounded-lg border p-2 text-sm font-bold"
                        value={active.key ?? ''} onChange={e => choose(e.target.value || null)}>
                        <option value="">{zh ? '未知 / 红五' : 'Unknown / red five'}</option>
                        {TILE_OPTIONS.map(t => <option key={t.key} value={t.key}>{t.name}</option>)}
                      </select>
                      {currentSet && active.region !== 'ignore' && active.ink && active.key && <label className="flex items-center gap-1">
                        <input type="checkbox" checked={!!active.corrected} onChange={e => update(active.id, { corrected: e.target.checked })} />
                        {zh ? '记住该牌面' : 'Remember face'}</label>}
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {candidate('YOLO', active)}
                      {candidate(zh ? '次选' : 'Alt', active.alternative)}
                      {candidate(zh ? '复读' : 'Crop', active.secondRead)}
                      {active.samePhoto && <button type="button" className={actionStyle} onClick={() => choose(active.samePhoto.key)}>
                        {zh ? '同图复核' : 'Same photo'} · {nameOf(active.samePhoto.key)} · {active.samePhoto.similarity.toFixed(2)}
                      </button>}
                      {active.mark && <button type="button" className={actionStyle} onClick={() => choose(active.mark)}>
                        {zh ? '印纹' : 'Print'} · {nameOf(active.mark)}</button>}
                    </div>
                  </div>
                </div>
                {match && match.similarity >= .60 && <button type="button" onClick={() => choose(match.key)}
                  className="mt-2 w-full rounded-lg border border-teal-300 text-teal-900 bg-white p-2 text-left font-bold">
                  {zh ? `同组参考 · ${nameOf(match.key)} · 相似度 ${match.similarity.toFixed(2)}` :
                    `Reference · ${nameOf(match.key)} · similarity ${match.similarity.toFixed(2)}`}
                  {match.margin === null ? (zh ? ' · 仅一种参考' : ' · one class') :
                    (zh ? ` · 与次选差 ${match.margin.toFixed(2)}` : ` · gap ${match.margin.toFixed(2)}`)}
                  {zh ? ' · 点按采用' : ' · tap to use'}
                </button>}
              </div>}
              {currentSet && !!samples.length && <button type="button" className={`mt-2 ${actionStyle}`} onClick={saveSamples}>
                {zh ? `仅保存 ${samples.length} 个参考，不导入局面` : `Save ${samples.length} references without importing`}
              </button>}
              {saved && <p role="status" className="mt-2 text-teal-800">{saved}</p>}
              <div className="mt-3 flex gap-2 flex-wrap items-center">
                {missing.map((key, i) => <div key={i} className="flex gap-1 rounded-lg border">
                  <select aria-label={zh ? `补录第${i+1}张` : `Missing tile ${i+1}`} className="p-2 rounded-lg" value={key}
                    onChange={e => setMissing(old => old.map((value, n) => i === n ? e.target.value : value))}>
                    <option value="">{zh ? '选择牌面' : 'Choose face'}</option>
                    {TILE_OPTIONS.map(t => <option key={t.key} value={t.key}>{t.name}</option>)}
                  </select>
                  <button type="button" onClick={() => setMissing(old => old.filter((_, n) => i !== n))}
                    className="px-2">{zh ? '删除' : 'Remove'}</button>
                </div>)}
                <button type="button" disabled={handKeys.length >= 14} className={actionStyle}
                  onClick={() => setMissing(old => [...old, ''])}>{zh ? '+ 补一张手牌' : '+ Missing tile'}</button>
              </div>
              {extra && <p role="alert" className="text-red-700 mt-2">{zh ? `${nameOf(extra)}超过四张，请检查手牌和牌河。` :
                `More than four copies of ${nameOf(extra)}. Check both regions.`}</p>}
              {!canApply && <p className="mt-2 text-gray-700" role="status">
                {unknown ? (zh ? `仍有 ${unknown} 张待核对，请选择牌面或取消归属。` : `Check or unassign ${unknown} unknown tiles.`) :
                  !extra && (zh ? '请选择 13 或 14 张本人手牌。' : 'Select your 13 or 14 hand tiles.')}
              </p>}
              <button type="button" disabled={!canApply} onClick={apply}
                className="mt-3 rounded-lg bg-[#CCFF00] border-2 border-black text-black font-black px-3 py-2 text-sm disabled:opacity-40">
                {zh ? `确认导入 ${handKeys.length} 张暗手 + ${river.length} 张已见牌` :
                  `Confirm ${handKeys.length} hand + ${river.length} visible river tiles`}
              </button>
              <p className="mt-2 text-gray-600">{zh ? '替换当前局面，可撤销。未分配和忽略的框不导入，不推断摸打顺序。' :
                'Replaces the current position with undo. Unassigned and ignored boxes are excluded. No play history inferred.'}</p>
              {error && <p role="alert" className="mt-2 text-red-700">{error}</p>}
            </div>
          </div>}
        </div>
      </dialog>
    </details>
  );
};

export default RealTableImport;
