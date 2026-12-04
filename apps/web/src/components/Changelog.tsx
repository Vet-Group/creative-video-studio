'use client';
// The changelog page: entries by Vietnam day, newest first, ten days at a time, with filter chips by kind. Opening it marks every entry seen.
// Laid out as release notes are (notion.com/releases, linear.app/changelog): the day stays in view beside its entries on a wide screen, a new feature
// shows its picture large, an improvement a small one, and a fix none; each entry's time links to it (#c<digits of its time>) to share.
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { api, sendJson } from '@/lib/api';
import { type ChangeEntry, type ChangeKind, entryAnchor, KIND_LABEL } from '@/lib/changelog';
import { entryArt, mayHaveArt, opensTool } from '@/lib/changelog-media';
import { loadSeen, markSeen, unseenEntries } from '@/lib/changelog-seen';
import { vnDay } from '@/lib/lark-prompt';
import { samplesPending, useSamples } from '@/lib/use-samples';
import { CardMedia } from './CardMedia';
import { ChangelogVote, type Vote, type Votes } from './ChangelogVote';
import { Icon } from './Icon';
import { KindChip } from './KindChip';

const TZ = 'Asia/Ho_Chi_Minh';
const fmtDay = new Intl.DateTimeFormat('vi-VN', { weekday: 'long', day: 'numeric', month: 'numeric', year: 'numeric', timeZone: TZ });
const fmtTime = new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
const PR_URL = 'https://github.com/Vet-Group/creative-video-studio/pull/';
/** Days the page shows at first and adds per press of the more button: the whole list ran to about 100 phone screens. */
const DAYS_STEP = 10;
const NO_ART = { video: null, poster: null }; // CardMedia shows its empty box

export function Changelog({ entries, isAdmin }: { entries: ChangeEntry[]; isAdmin: boolean }) {
  const [kind, setKind] = useState<ChangeKind | 'all'>('all');
  const have = useSamples();
  const loading = samplesPending();
  /** The member's votes (and an Admin's counts); the vote row waits for them, so a press always knows the vote it changes. */
  const [votes, setVotes] = useState<Votes | null>(null);
  useEffect(() => {
    api<Votes>('/api/changelog/votes').then(setVotes, () => setVotes(null));
  }, []);
  /** The last request per entry: a new vote on that entry waits for it, so the server applies quick presses in the order they were made. */
  const pending = useRef(new Map<string, Promise<unknown>>());
  const inflight = useRef({ n: 0, failed: false });
  async function vote(at: string, v: Vote | 0): Promise<boolean> {
    if (!votes) return false;
    const count = (c: { up: number; down: number } | undefined, from: Vote | undefined, to: Vote | 0) => {
      const n = { ...(c ?? { up: 0, down: 0 }) };
      if (from === 1) n.up--;
      if (from === -1) n.down--;
      if (to === 1) n.up++;
      if (to === -1) n.down++;
      return n;
    };
    setVotes((was) => {
      if (!was) return was;
      const { [at]: from, ...rest } = was.mine;
      return { mine: v ? { ...rest, [at]: v } : rest, counts: was.counts && { ...was.counts, [at]: count(was.counts[at], from, v) } };
    });
    const request = (pending.current.get(at) ?? Promise.resolve()).then(() => api('/api/changelog/votes', sendJson('PUT', { at, vote: v })));
    pending.current.set(at, request.catch(() => undefined));
    const writes = inflight.current;
    writes.n++;
    try {
      await request;
      return true;
    } catch {
      writes.failed = true;
      return false;
    } finally {
      // After a failure, back to what the server kept, but only once no write is pending, and not over a press made while it reads.
      if (--writes.n === 0 && writes.failed) {
        writes.failed = false;
        api<Votes>('/api/changelog/votes').then((v) => writes.n === 0 && setVotes(v), () => undefined);
      }
    }
  }
  /** The entries that were unseen when the page opened, kept marked for this visit although opening it marks them seen. */
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return; // once, on opening: a second run (React's dev double effect) would find nothing unseen
    opened.current = true;
    setFresh(new Set(unseenEntries(entries, loadSeen(entries)).map((e) => e.at)));
    markSeen(entries);
  }, []);
  const kinds: (ChangeKind | 'all')[] = ['all', 'new', 'improved', 'fixed', ...(isAdmin ? (['ops'] as const) : [])];
  const [shown, setShown] = useState(DAYS_STEP);
  /** The first day the more button reveals: focus moves to its heading, as the button itself goes once the last days show. */
  const revealed = useRef<string | null>(null);
  useEffect(() => {
    if (revealed.current) document.getElementById(`changelog-day-${revealed.current}`)?.focus();
    revealed.current = null;
  }, [shown]);
  const days = new Map<string, ChangeEntry[]>();
  for (const e of entries) {
    const day = vnDay(new Date(e.at));
    if (kind === 'all' || e.kind === kind) days.set(day, [...(days.get(day) ?? []), e]);
  }
  const all = [...days];
  // Every day holding an entry still unseen stays in view, however far back it is, and so does one a link (#c...) points at.
  const [target, setTarget] = useState<string | null>(null);
  const [jumps, setJumps] = useState(0);
  useEffect(() => {
    // On opening and on a jump within the page (the account menu sets the hash here), showing every kind so a filter never hides the entry.
    const read = () => {
      const hash = window.location.hash.slice(1) || null;
      setTarget(hash);
      setJumps((n) => n + 1); // scrolls again when the menu picks the entry already open
      if (hash) setKind('all');
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  const limit = Math.max(shown, all.findLastIndex(([, items]) => items.some((e) => fresh.has(e.at) || entryAnchor(e.at) === target)) + 1);
  useEffect(() => {
    if (target) document.getElementById(target)?.scrollIntoView({ block: 'start' });
  }, [jumps, have]); // again once the samples load, as the pictures they add push the entry down
  const left = all.length - limit;
  return (
    <section aria-labelledby="changelog-title" className="changelog">
      <h1 id="changelog-title">Có gì mới</h1>
      <p className="muted changelog-sub">Những thay đổi của Video Studio theo từng ngày: có gì mới, từ khi nào và dùng để làm gì.</p>
      <div className="kinds kinds-wrap" role="group" aria-label="Loại thay đổi">
        {kinds.map((k) => (
          <button key={k} type="button" data-kind={k} aria-pressed={kind === k} onClick={() => setKind(k)}>
            {k === 'all' ? 'Tất cả' : KIND_LABEL[k]}
          </button>
        ))}
      </div>
      {days.size === 0 ? (
        <p className="muted" role="status">
          {entries.length === 0 ? 'Chưa có thay đổi nào.' : 'Chưa có thay đổi nào thuộc loại này.'}
        </p>
      ) : (
        all.slice(0, limit).map(([day, items]) => (
          <section key={day} className="changelog-day-block" aria-labelledby={`changelog-day-${day}`}>
            <h2 id={`changelog-day-${day}`} className="changelog-day" tabIndex={-1}>
              {fmtDay.format(new Date(items[0]!.at))}
            </h2>
            <ol className="changelog-list" aria-labelledby={`changelog-day-${day}`}>
              {items.map((e) => {
                const id = entryAnchor(e.at);
                // While the samples load, an entry that may get a picture keeps an empty box of its size, so the picture does not push the page down.
                const art = e.kind === 'fixed' ? null : (entryArt(e, have) ?? (loading && mayHaveArt(e) ? NO_ART : null));
                return (
                  <li key={e.at} id={id} className="changelog-entry" data-fresh={fresh.has(e.at) || undefined} data-target={id === target || undefined} data-art={art ? (e.kind === 'new' || (e.media && (loading || have.has(e.media))) ? 'large' : 'small') : undefined}>
                    <div className="changelog-text">
                      <p className="changelog-meta">
                        <KindChip kind={e.kind} />
                        {e.audience === 'admin' && <span className="changelog-admin">Chỉ quản trị viên</span>}
                        <a className="changelog-time" href={`#${id}`} title="Liên kết tới thay đổi này">
                          <time dateTime={e.at}>{fmtTime.format(new Date(e.at))}</time>
                        </a>
                        {fresh.has(e.at) && <span className="changelog-fresh">Chưa xem</span>}
                      </p>
                      <h3>{e.title}</h3>
                      {e.details.map((d) => (
                        <p key={d}>{d}</p>
                      ))}
                      {(e.href || (isAdmin && e.prs.length > 0)) && (
                        <p className="changelog-links">
                          {e.href && (
                            <Link href={e.href}>
                              {opensTool(e.href) ? 'Thử ngay' : 'Mở trang'} <Icon name="right" size={14} />
                            </Link>
                          )}
                          {isAdmin &&
                            e.prs.map((n) => (
                              <a key={n} href={`${PR_URL}${n}`} target="_blank" rel="noreferrer" aria-label={`Pull request ${n}`}>
                                #{n}
                              </a>
                            ))}
                        </p>
                      )}
                      {votes && <ChangelogVote entry={e} votes={votes} onVote={vote} />}
                    </div>
                    {art && (
                      <div className="changelog-media">
                        <CardMedia {...art} lazy />
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          </section>
        ))
      )}
      {left > 0 && (
        <button type="button" className="changelog-more" onClick={() => ((revealed.current = all[limit]![0]), setShown(limit + DAYS_STEP))}>
          Xem {Math.min(left, DAYS_STEP)} ngày trước đó (còn {left} ngày)
        </button>
      )}
    </section>
  );
}
