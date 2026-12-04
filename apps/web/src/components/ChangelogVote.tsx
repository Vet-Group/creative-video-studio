// The "helpful?" row under a changelog entry: a member marks it helpful or not (pressing the same button again takes the vote back), and after
// "not helpful" may say why in a few words, which goes to the feedback board as an item linking back to the entry. Admins also see the counts.
import Link from 'next/link';
import { useState } from 'react';
import { api, errorText, sendJson } from '@/lib/api';
import { type ChangeEntry, entryAnchor } from '@/lib/changelog';
import { TITLE_MAX } from '@/lib/feedback';
import { Icon } from './Icon';

export type Vote = 1 | -1;
export interface Votes {
  mine: Record<string, Vote>;
  counts?: Record<string, { up: number; down: number }>;
}

const NOTE_MAX = 1000;

/** The board item a "not helpful" note becomes: a title naming the entry, and the note with a link back to it (a full URL, the only kind the board links). */
function noteItem(entry: Pick<ChangeEntry, 'at' | 'title'>, note: string) {
  const title = `Về cập nhật: ${entry.title}`;
  return {
    kind: 'feedback',
    title: title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title,
    body: `${note.trim()}\n\nCập nhật: ${location.origin}/changelog#${entryAnchor(entry.at)}`,
  };
}

export function ChangelogVote({ entry, votes, onVote }: { entry: ChangeEntry; votes: Votes; onVote: (at: string, vote: Vote | 0) => Promise<boolean> }) {
  const mine = votes.mine[entry.at];
  const counts = votes.counts?.[entry.at];
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [problem, setProblem] = useState('');

  async function press(vote: Vote) {
    setProblem('');
    const next = mine === vote ? 0 : vote;
    if (!(await onVote(entry.at, next))) return setProblem('Chưa lưu được lựa chọn. Hãy thử lại.');
    setAsking(next === -1 && !sent);
  }

  async function send() {
    setSending(true);
    setProblem('');
    try {
      const item = await api<{ id: string }>('/api/feedback', sendJson('POST', noteItem(entry, note)));
      setSent(item.id);
      setAsking(false);
    } catch (e) {
      setProblem(errorText(e, 'Chưa gửi được góp ý. Hãy thử lại.'));
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="changelog-vote">
      <div className="changelog-vote-row" role="group" aria-label={`Thay đổi này có hữu ích không: ${entry.title}`}>
        <span className="changelog-vote-label" aria-hidden="true">
          Hữu ích không?
        </span>
        <button type="button" className="changelog-vote-button" aria-pressed={mine === 1} aria-label="Hữu ích" onClick={() => void press(1)}>
          <Icon name="thumbup" size={16} />
        </button>
        <button type="button" className="changelog-vote-button" aria-pressed={mine === -1} aria-label="Chưa hữu ích" onClick={() => void press(-1)}>
          <Icon name="thumbdown" size={16} />
        </button>
        {counts && (
          <span className="changelog-vote-counts">
            {counts.up} hữu ích · {counts.down} chưa
          </span>
        )}
      </div>
      {asking && (
        <form
          className="changelog-vote-note"
          onSubmit={(e) => {
            e.preventDefault();
            if (note.trim()) void send();
          }}
        >
          <label htmlFor={`note-${entryAnchor(entry.at)}`}>Điều gì chưa ổn? Góp ý sẽ hiện trên bảng Góp ý.</label>
          <textarea id={`note-${entryAnchor(entry.at)}`} rows={2} maxLength={NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="changelog-vote-actions">
            <button type="submit" className="primary" disabled={sending || !note.trim()}>
              {sending ? 'Đang gửi…' : 'Gửi góp ý'}
            </button>
            <button type="button" onClick={() => setAsking(false)}>
              Bỏ qua
            </button>
          </div>
        </form>
      )}
      {sent && (
        <p className="changelog-vote-sent" role="status">
          Đã gửi góp ý, cảm ơn bạn. <Link href={`/feedback/${sent}`}>Xem góp ý</Link>
        </p>
      )}
      {problem && (
        <p className="changelog-vote-problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
