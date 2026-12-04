'use client';
// The account button (the sidebar's bottom chip, or the avatar in the phone top bar) and its menu: Settings, today's clip cap, security, help, the switch that
// pauses the sample loops, sign out, and the newest changelog entries.
import Link from 'next/link';
import { type CSSProperties, type KeyboardEvent, useId, useRef, useState } from 'react';
import { api, signOut } from '@/lib/api';
import { type ChangeEntry, entryAnchor } from '@/lib/changelog';
import { loadSeen, unseenEntries } from '@/lib/changelog-seen';
import { isMac } from '@/lib/sidebar';
import { NO_CAP } from '@/lib/caps';
import { savePreviewChoice, usePreviewsPaused } from '@/lib/preview-pause';
import { initials, levelOf, shareOf } from '@/lib/profile';
import { Icon, type IconName } from './Icon';
import type { Section, Usage } from './Settings';

const ITEMS: readonly (readonly [Section, string, IconName])[] = [
  ['profile', 'Cài đặt', 'sliders'],
  ['limits', 'Hạn mức hôm nay', 'gauge'],
  ['security', 'Bảo mật', 'lock'],
  ['support', 'Hỗ trợ', 'help'],
];

/**
 * `news`: the newest changelog entries the member may read, shown under "What's new" as a short timeline (as Notion's help menu has it), an unseen one
 * with the New badge. It replaced the popup that opened by itself on Explore: the news waits here and behind the sidebar dot until the member looks.
 */
export function AccountMenu({ name, email, color, variant, onSettings, news = [] }: { name: string; email: string; color: string; variant: 'chip' | 'avatar'; onSettings: (start: Section) => void; news?: ChangeEntry[] }) {
  const [open, setOpen] = useState(false);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const [clips, setClips] = useState<Usage['clips'] | null | 'failed'>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const stilled = usePreviewsPaused();
  const items = () => [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];

  function show(at: 'first' | 'last') {
    setOpen(true);
    setClips(null);
    setFresh(new Set(unseenEntries(news, loadSeen(news)).map((e) => e.at)));
    void import('./Settings'); // so a slow network does not leave the click on a Settings item looking dead
    api<Usage>('/api/me/limits')
      .then((u) => setClips(u.clips))
      .catch(() => setClips('failed'));
    requestAnimationFrame(() => items().at(at === 'first' ? 0 : -1)?.focus());
  }
  function close(refocus: boolean) {
    setOpen(false);
    if (refocus) button.current?.focus();
  }
  function choose(start: Section) {
    close(true); // focus on the button first, so the dialog returns it there when it closes
    onSettings(start);
  }
  function toggleLoops() {
    close(true);
    savePreviewChoice(stilled ? 'playing' : 'paused');
  }
  function onButtonKey(e: KeyboardEvent) {
    if (e.key === 'Escape' && open) {
      e.stopPropagation();
      return close(false);
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    show(e.key === 'ArrowDown' ? 'first' : 'last');
  }
  function onMenuKey(e: KeyboardEvent) {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      all.at(to % all.length)?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation(); // only the menu closes, not the drawer behind it
      close(true);
    } else if (e.key === 'Tab') close(false);
    else if (e.key === ' ' && document.activeElement instanceof HTMLAnchorElement) {
      e.preventDefault(); // Space opens a link item as it presses a button item, rather than scrolling the page behind
      document.activeElement.click();
    }
  }

  const label = `Tài khoản: ${name}`;
  const share = clips && clips !== 'failed' ? shareOf(clips.used, clips.cap) : 0;
  return (
    <div
      className="account"
      data-variant={variant}
      style={{ '--avatar': color } as CSSProperties}
      onBlur={(e) => open && !e.currentTarget.contains(e.relatedTarget) && close(false)} // a click or focus anywhere else
    >
      <button
        ref={button}
        type="button"
        className={variant === 'chip' ? 'account-chip' : 'account-button'}
        // Holds every word it shows, in order (WCAG 2.5.3 Label in Name): the initials, alone on the avatar and the collapsed chip, then the name and email.
        aria-label={`Tài khoản: ${initials(name)} ${name} ${email}`}
        title={variant === 'chip' ? name : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => (open ? close(false) : show('first'))}
        onKeyDown={onButtonKey}
      >
        <span className="avatar" aria-hidden="true">
          {initials(name)}
        </span>
        {/* The spaces keep the shown words apart, as the label has them; a flex or grid box does not draw them. */}
        {variant === 'chip' && (
          <>
            {' '}
            <span className="account-who">
              <span className="account-name">{name}</span>{' '}
              <span className="account-email">{email}</span>
            </span>
            <span className="account-chevron">
              <Icon name="up" size={14} />
            </span>
          </>
        )}
      </button>
      {open && (
        <div ref={menu} id={id} className="account-menu" role="menu" aria-label={label} onKeyDown={onMenuKey}>
          {ITEMS.map(([start, text, icon]) => (
            <button key={start} type="button" role="menuitem" tabIndex={-1} aria-keyshortcuts={start === 'profile' ? (isMac() ? 'Meta+Comma' : 'Control+Comma') : undefined} onClick={() => choose(start)}>
              <Icon name={icon} size={16} />
              {start === 'limits' ? (
                <span className="account-meter" data-level={clips && clips !== 'failed' ? levelOf(share) : undefined}>
                  <span>{text}</span>
                  <span className="account-meter-row">
                    {!(clips && clips !== 'failed' && clips.cap >= NO_CAP) && (
                      <span className="today-bar" aria-hidden="true">
                        <span style={{ width: `${share * 100}%` }} />
                      </span>
                    )}
                    <span className="account-meter-value">
                      {clips === 'failed' ? 'Không tải được' : clips ? (clips.cap >= NO_CAP ? `${clips.used} clip, không giới hạn` : `${clips.used} / ${clips.cap} clip`) : '...'}
                    </span>
                  </span>
                </span>
              ) : (
                <span className="account-item-text">{text}</span>
              )}
              {start === 'profile' && <kbd className="account-hint">{isMac() ? '⌘,' : 'Ctrl+,'}</kbd>}
            </button>
          ))}
          {news.length > 0 && (
            <>
              <hr />
              <div className="account-news" role="group" aria-labelledby={`${id}-news`}>
                <p className="account-news-head" id={`${id}-news`}>
                  Có gì mới?
                </p>
                {news.map((e) => (
                  <Link key={e.at} href={`/changelog#${entryAnchor(e.at)}`} role="menuitem" tabIndex={-1} className="account-news-item" onClick={(ev) => {
                    close(false);
                    // Already on the page: a plain hash change, which the page listens for, rather than a client navigation it cannot see.
                    if (location.pathname === '/changelog') {
                      ev.preventDefault();
                      if (location.hash === `#${entryAnchor(e.at)}`) window.dispatchEvent(new HashChangeEvent('hashchange'));
                      else location.hash = entryAnchor(e.at);
                    }
                  }}>
                    <span className="account-news-dot" aria-hidden="true" />
                    {fresh.has(e.at) && <span className="account-news-badge">Mới</span>}
                    <span className="account-news-title">{e.title}</span>
                  </Link>
                ))}
                <Link href="/changelog" role="menuitem" tabIndex={-1} className="account-news-item account-news-all" onClick={() => close(false)}>
                  <Icon name="preset" size={16} />
                  <span className="account-news-title">Xem tất cả bản cập nhật</span>
                </Link>
              </div>
            </>
          )}
          <hr />
          <button type="button" role="menuitem" tabIndex={-1} onClick={toggleLoops}>
            <Icon name={stilled ? 'play' : 'pause'} size={16} />
            <span className="account-item-text">{stilled ? 'Phát video xem trước' : 'Tạm dừng video xem trước'}</span>
          </button>
          <button type="button" role="menuitem" tabIndex={-1} onClick={() => void signOut()}>
            <Icon name="logout" size={16} />
            <span className="account-item-text">Đăng xuất</span>
          </button>
        </div>
      )}
    </div>
  );
}
