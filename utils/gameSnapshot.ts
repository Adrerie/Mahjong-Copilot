/** Compare confirmed tile snapshots without guessing unseen game actions. */
export interface HandDelta {
  added: string[];
  removed: string[];
  kind: 'draw' | 'discard' | 'unchanged' | 'ambiguous';
}

/** A manually supplied tile belongs to the hand, never to the saved image samples. */
export const reviewedHandKeys = (
  slots: ReadonlyArray<{ key: string | null }>, gapIndex: number | null, choice: string,
): Array<string | null> => {
  const keys = slots.map(slot => slot.key);
  if (gapIndex !== null && choice !== 'empty') keys.splice(gapIndex, 0, choice || null);
  return keys;
};

export const compareHandSnapshots = (before: string[], after: string[], meldCount = 0): HandDelta => {
  const counts = new Map<string, number>();
  for (const key of before) counts.set(key, (counts.get(key) ?? 0) - 1);
  for (const key of after) counts.set(key, (counts.get(key) ?? 0) + 1);
  const added: string[] = [];
  const removed: string[] = [];
  for (const [key, count] of counts) {
    for (let i = 0; i < Math.abs(count); i++) (count > 0 ? added : removed).push(key);
  }
  // Each verified meld counts as three, including a kong with a replacement draw.
  const oldSize = before.length + 3 * meldCount;
  const size = after.length + 3 * meldCount;
  const kind: HandDelta['kind'] =
    oldSize === 13 && size === 14 && added.length === 1 && removed.length === 0 ? 'draw' :
    oldSize === 14 && size === 13 && removed.length === 1 && added.length === 0 ? 'discard' :
    before.length === after.length && !added.length && !removed.length ? 'unchanged' : 'ambiguous';
  return { added, removed, kind };
};
