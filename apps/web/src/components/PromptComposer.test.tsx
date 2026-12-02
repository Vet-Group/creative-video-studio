import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { packState } from '@/lib/seasons';
import { JobsProvider } from './jobs';
import { PromptComposer } from './PromptComposer';

const packs = packState(new Date('2026-12-01T12:00:00+07:00'));
const render = (props: { value: string; disabled?: boolean }) =>
  renderToStaticMarkup(
    <JobsProvider userId="u1">
      <PromptComposer id="p" label="Mô tả" feature="image" onRun={() => {}} placeholder="" packs={packs} onChange={() => {}} {...props} />
    </JobsProvider>,
  );
const CHIPS = 'role="group" aria-label="Bộ mẫu"';

test('the pack chips sit under the label, above the prompt box, not inside it', () => {
  const html = render({ value: '' });
  expect(html.indexOf('</label>')).toBeLessThan(html.indexOf(CHIPS));
  expect(html.indexOf(CHIPS)).toBeLessThan(html.indexOf('prompt-box'));
  expect(html.slice(html.indexOf('prompt-box'))).not.toContain(CHIPS);
});

test('the pack chips stay once the prompt has text, while the starters inside the box hide', () => {
  const empty = render({ value: '' });
  const typed = render({ value: 'a red mug' });
  expect(typed).toContain(CHIPS);
  expect(empty).toContain('aria-label="Gợi ý nhanh"');
  expect(typed).not.toContain('aria-label="Gợi ý nhanh"');
  // At rest (focus elsewhere) with text, the row folds away like the prompt does; the CSS keys on data-text.
  expect(typed).toMatch(/class="[^"]*packs[^"]*" data-text=""/);
  expect(empty).not.toContain('data-text');
  expect(readFileSync(new URL('./PromptComposer.module.css', import.meta.url), 'utf8')).toContain('.composer:not(:focus-within) .packs[data-text] { display: none; }');
});

test('a disabled composer shows no pack chips', () => {
  expect(render({ value: '', disabled: true })).not.toContain(CHIPS);
});
