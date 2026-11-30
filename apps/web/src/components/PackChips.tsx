'use client';
// The season and niche pack picker (lib/seasons.ts) over a list: an All chip and the nearest seasons, and with `more` a select of the other packs
// (the niches, then the other seasons). The page orders its list by the active packs; a pick only filters it, and All brings every item back.
import { isPackId, type PackId, packById } from '@/lib/seasons';

export function PackChips({ chips, more, value, onChange }: { chips: PackId[]; more?: PackId[]; value: PackId | null; onChange: (id: PackId | null) => void }) {
  const inMore = value !== null && !chips.includes(value);
  const group = (kind: 'niche' | 'season') => (more ?? []).filter((id) => packById(id)!.kind === kind);
  return (
    <div className="kinds kinds-wrap" role="group" aria-label="Bộ mẫu">
      {[null, ...chips].map((id) => (
        <button key={id ?? 'all'} type="button" aria-pressed={value === id} onClick={() => onChange(id)}>
          {id ? packById(id)!.label : 'Tất cả'}
        </button>
      ))}
      {more && (
        <select className="pack-select" aria-label="Bộ khác" value={inMore ? value : ''} data-picked={inMore || undefined} onChange={(e) => onChange(isPackId(e.target.value) ? e.target.value : null)}>
          <option value="">Bộ khác…</option>
          {(
            [
              ['Ngách', group('niche')],
              ['Mùa khác', group('season')],
            ] as const
          ).map(([label, ids]) => (
            <optgroup key={label} label={label}>
              {ids.map((id) => (
                <option key={id} value={id}>
                  {packById(id)!.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      )}
    </div>
  );
}
