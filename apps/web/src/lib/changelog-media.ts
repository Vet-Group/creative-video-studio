// The picture of a changelog entry, as release notes show one beside the news (notion.com/releases): its own screenshot when it has one, else the
// card art of the app or tool its link opens, so most entries get a picture without anyone making one.
import { appBySlug, appMedia } from './apps';
import type { ChangeEntry } from './changelog';
import { cardSample } from './examples';
import { FEATURES } from './explore-features';

type Art = { video: string | null; poster: string | null };

/** The entry's `media` sample, else the art of the app (/apps/<slug>) or Explore tool its `href` opens, from the uploaded samples `have`; null when there is none. */
export function entryArt(e: Pick<ChangeEntry, 'href' | 'media'>, have: ReadonlySet<string>): Art | null {
  if (e.media && have.has(e.media)) {
    const clip = e.media.replace(/\.\w+$/, '.mp4'); // pnpm changelog-shot --video uploads the clip beside the picture
    return { video: clip !== e.media && have.has(clip) ? `/api/samples/${clip}` : null, poster: `/api/samples/${e.media}` };
  }
  const path = e.href?.split(/[?#]/)[0];
  if (!path) return null;
  const app = appBySlug(/^\/apps\/([^/]+)/.exec(path)?.[1] ?? '');
  const tool = FEATURES.find((f) => f.href === path);
  const art = app ? appMedia(app, have) : tool ? cardSample(have, tool.sample, tool.poster) : null;
  return art?.video || art?.poster ? art : null;
}

/** Whether the entry can have a picture at all (its own `media`, or a link to an app or Explore tool), so its box is kept while the samples load. */
export function mayHaveArt(e: Pick<ChangeEntry, 'href' | 'media'>): boolean {
  const path = e.href?.split(/[?#]/)[0];
  return Boolean(e.media) || (!!path && (Boolean(appBySlug(/^\/apps\/([^/]+)/.exec(path)?.[1] ?? '')) || FEATURES.some((f) => f.href === path)));
}

/** Whether the entry's link opens a place to make something (an app or a creation tool), where "Thử ngay" fits better than "Mở trang". */
export const opensTool = (href: string): boolean => /^\/apps\/[^/?#]+/.test(href) || FEATURES.some((f) => f.href === href.split(/[?#]/)[0] && f.href !== '/library');
