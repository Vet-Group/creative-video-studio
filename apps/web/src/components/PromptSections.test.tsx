import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { PROMPT_TEMPLATES, type PromptTemplate } from '@/lib/prompt-starters';
import { packState } from '@/lib/seasons';
import { PromptSections } from './PromptSections';

// The templates dialog's list as it renders inside the open dialog (a native dialog opens only in a browser).
vi.mock('./Modal', () => ({ Modal: ({ children }: { children: ReactNode }) => <>{children}</> }));

const part = { box: null, text: '', onText: () => {}, ask: null };
const render = (templates: PromptTemplate[]) =>
  renderToStaticMarkup(
    <PromptSections feature="video" mode="free" onMode={() => {}} hook={part} ending={part} templates={templates} packs={packState(new Date('2026-12-01T12:00:00+07:00'))} onTemplate={() => {}} filled={false} onRun={() => {}}>
      <textarea />
    </PromptSections>,
  );

test('the type chips are one row on a phone, the season select groups the niches and the other seasons, and a full list has no empty line', () => {
  const html = render(PROMPT_TEMPLATES.video);
  expect(html).toContain('class="kinds" role="group" aria-label="Lọc theo loại hàng"'); // not kinds-wrap: the shared row scrolls below 768 px
  const select = html.slice(html.indexOf('aria-label="Mùa / ngách"'), html.indexOf('</select>'));
  expect([...select.matchAll(/<optgroup label="([^"]+)"/g)].map((m) => m[1])).toEqual(['Ngách', 'Mùa khác']);
  expect(select.indexOf('Giáng sinh')).toBeLessThan(select.indexOf('<optgroup')); // the nearest seasons stay first, ungrouped
  expect(html).not.toContain('Không có khung nào cho bộ lọc này.');
});

test('a filter that matches no template says so, with a way back to every template', () => {
  const html = render([]);
  expect(html).toMatch(/<p class="muted prompt-template-empty" role="status">Không có khung nào cho bộ lọc này\.[^<]*<button type="button" class="link-button">Bỏ lọc<\/button><\/p>/);
});
