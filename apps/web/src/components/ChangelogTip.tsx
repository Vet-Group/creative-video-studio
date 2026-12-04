'use client';
// A one-time card on the page of a feature that went live in the last two weeks: its changelog title, first line and a link to the full entry.
// Closing it (or following the link) keeps it closed for good in this browser; blocked storage shows it again on the next page load.
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { NEW_DAYS } from '@/lib/apps';
import { type ChangeEntry, entryAnchor } from '@/lib/changelog';
import { Icon } from './Icon';

const CLOSED_KEY = 'cvs.changelog.tipsClosed';

/** The newest 'new' entry under NEW_DAYS days old whose link is this page, unless it was closed (an older one for the page does not take its place); never on the changelog page itself. */
export function tipFor(entries: readonly ChangeEntry[], pathname: string, closed: readonly string[], now = Date.now()): ChangeEntry | null {
  if (pathname === '/changelog') return null;
  const tip = entries.find((e) => e.kind === 'new' && e.href?.split(/[?#]/)[0] === pathname && now - Date.parse(e.at) < NEW_DAYS * 86_400_000);
  return tip && !closed.includes(tip.at) ? tip : null;
}

function loadClosed(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(CLOSED_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** `entries` newest first, as the layout passes them. Shown only after hydration, since what was closed lives in localStorage. */
export function ChangelogTip({ entries, pathname }: { entries: readonly ChangeEntry[]; pathname: string }) {
  const [tip, setTip] = useState<ChangeEntry | null>(null);
  useEffect(() => setTip(tipFor(entries, pathname, loadClosed())), [entries, pathname]);
  if (!tip) return null;

  const close = () => {
    try {
      localStorage.setItem(CLOSED_KEY, JSON.stringify([...loadClosed(), tip.at].slice(-50)));
    } catch {
      // Storage off: it shows again next time, which beats never showing it.
    }
    setTip(null);
    document.getElementById('main')?.focus(); // the card goes away, so keyboard focus lands on the page instead of the body
  };

  return (
    <aside className="changelog-tip" aria-label="Tính năng mới trên trang này">
      <Icon name="star" size={18} />
      <div className="changelog-tip-text">
        <strong>{tip.title}</strong>
        {tip.details[0] && <p>{tip.details[0]}</p>}
        <Link href={`/changelog#${entryAnchor(tip.at)}`} onClick={close}>
          Xem chi tiết
        </Link>
      </div>
      <button type="button" className="changelog-tip-close" aria-label="Đóng" onClick={close}>
        <Icon name="x" size={16} />
      </button>
    </aside>
  );
}
