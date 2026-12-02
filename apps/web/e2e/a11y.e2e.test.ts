import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, test } from '@playwright/test';
import { openTab, png, runViaApi, signIn } from './support.test';
import { USERS } from './users';

// The main pages, in both themes, carry no serious or critical axe violation (the 2026-11-04 accessibility pass).
const MEMBER_PAGES = ['/explore', '/create', '/try-on', '/image-generation', '/marketing-studio', '/apps', '/apps/ai-fashion-model', '/apps/motion-control', '/apps/multi-angle', '/apps/angle-grid', '/apps/breed-swap', '/apps/pose-generator', '/apps/pet-portrait', '/apps/mockup-pack', '/apps/name-swap', '/apps/product-recolor', '/apps/listing-set', '/apps/hook-effects', '/apps/video-edit', '/apps/storyboard-video', '/apps/print-fix', '/apps/area-fix', '/apps/seamless-pattern', '/library', '/account/sign-in-methods'];
const ADMIN_PAGES = ['/admin', '/admin/users', '/admin/workspaces', '/admin/audit', '/admin/costs', '/admin/costs/teams', '/admin/costs/reconcile', '/admin/settings', '/admin/usage'];

const blocking = async (page: import('@playwright/test').Page) =>
  (await new AxeBuilder({ page }).exclude('nextjs-portal').analyze()).violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`);

for (const scheme of ['light', 'dark'] as const) {
  test(`member pages have no serious accessibility problem (${scheme})`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: scheme });
    await signIn(page, 'member8');
    for (const path of MEMBER_PAGES) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      expect.soft(await blocking(page), path).toEqual([]); // soft: one run lists every page's problems
    }
  });

  test(`Admin pages have no serious accessibility problem (${scheme})`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: scheme });
    await signIn(page, 'admin');
    for (const path of ADMIN_PAGES) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      expect.soft(await blocking(page), path).toEqual([]); // soft: one run lists every page's problems
    }
  });

  // The Góp ý board and an item page, with a bug report so its red tag shows on both.
  test(`the Góp ý board and an item page have no serious accessibility problem (${scheme})`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: scheme });
    await signIn(page, 'member8');
    const res = await page.request.post('/api/feedback', { data: { kind: 'bug', title: `Một lỗi (${scheme})`, body: 'Nội dung.' } });
    expect(res.ok()).toBe(true);
    for (const path of [`/feedback/${((await res.json()) as { id: string }).id}`, '/feedback']) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      await expect(page.locator('.fb-tag.k-bug').first()).toBeVisible();
      expect.soft(await blocking(page), path).toEqual([]);
    }
  });
}

// WCAG 2.5.8: a text button drawn under 24 px tall still takes a click across 24 px, and 44 px on a phone, through its invisible ::after;
// the page answers a click at the edge of that band with the button itself.
test('the small text buttons on a form take a click across 24 px, and 44 px on a phone', async ({ page }) => {
  await signIn(page, 'member8');
  for (const [width, height, band] of [[1440, 900, 24], [390, 844, 44]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto('/try-on');
    await page.waitForLoadState('networkidle'); // the sample strips load late and push the form down
    const controls = [
      page.getByRole('button', { name: 'Thiết lập đã lưu' }),
      page.getByRole('button', { name: 'Lưu thiết lập' }),
      page.getByRole('button', { name: 'Ảnh đã tải cho Trang phục' }),
      page.locator('.prompt-preview summary'),
    ];
    for (const control of controls) {
      // What takes a click at the top and the bottom edge of the band, when it is not the control: scrolled to the middle and measured in one frame.
      const others = await control.evaluate(async (el, edge) => {
        el.scrollIntoView({ block: 'center', behavior: 'instant' });
        await new Promise(requestAnimationFrame);
        const r = el.getBoundingClientRect();
        return [-edge, edge].map((dy) => document.elementFromPoint(r.left + Math.min(r.width / 2, 20), r.top + r.height / 2 + dy)).filter((t) => !el.contains(t)).map((t) => t?.outerHTML.slice(0, 80) ?? `nothing at ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)} in ${innerWidth}x${innerHeight}`);
      }, band / 2 - 1);
      expect(others, `${await control.textContent()} at ${width} px`).toEqual([]);
    }
  }
});

// WCAG 2.5.8 for the standalone controls drawn under 24 px (a prod audit, 2026-11-26): from its middle, each answers a click across 24 px both ways,
// itself or through the label around a checkbox (1 px off for rounding, as in the touch sweep below). The size slider shows from 1024 px only.
test('the tool hint link, the prompt tools, the select boxes, "Chỉ của tôi" and the size slider take a click across 24 x 24 px', async ({ page }) => {
  await signIn(page, 'tapa');
  const prompt = 'a linen shirt folded on a wooden table in soft morning window light, a calm mood, close on the collar stitching';
  const res = await page.request.post('/api/jobs', { data: { feature: 'image', modelId: 'mock-image-e2e', assetIds: [], ratio: '1:1', prompt, enhance: false, params: { resolution: '1K' } } });
  expect(res.status()).toBe(201);
  await expect.poll(async () => ((await (await page.request.get('/api/jobs?mine')).json()) as { jobs: { status: string }[] }).jobs[0]?.status, { timeout: 60_000 }).toBe('succeeded');
  const takes = (control: Locator) =>
    control.evaluate(async (el) => {
      const target = (el.matches('[type=checkbox]') && el.closest('label')) || el;
      target.scrollIntoView({ block: 'center', behavior: 'instant' });
      await new Promise(requestAnimationFrame);
      const r = target.getBoundingClientRect();
      const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
      const reach = (sx: number, sy: number) => { let n = 0; while (n < 30 && target.contains(document.elementFromPoint(x + sx * (n + 1), y + sy * (n + 1)))) n++; return n; };
      return [reach(-1, 0) + reach(1, 0) + 1, reach(0, -1) + reach(0, 1) + 1];
    });
  for (const [width, height] of [[390, 844], [1440, 900]] as const) {
    await page.setViewportSize({ width, height });
    const check = async (control: Locator, name: string) => {
      const [w, h] = await takes(control);
      expect.soft(Math.min(w!, h!), `${name} at ${width} px takes ${w}x${h}`).toBeGreaterThanOrEqual(23); // soft: one run lists every miss
    };
    await page.goto('/try-on');
    await check(page.locator('.tool-hint').getByRole('button', { name: 'So sánh các công cụ' }), 'the tool hint link');
    await page.goto('/image-generation');
    await openTab(page, 'Lịch sử');
    const tools = page.locator('.job-prompt-tools button');
    await expect(tools.getByText('Dịch', { exact: true })).toBeVisible(); // an English prompt: copy and translate at least
    for (const tool of await tools.all()) await check(tool, `${await tool.textContent()}`);
    await page.goto('/library');
    await page.getByRole('button', { name: 'Chọn', exact: true }).click(); // the select mode shows every box
    await check(page.getByRole('checkbox', { name: /^Chọn tất cả 1 mục ngày / }), 'the day box');
    await check(page.getByRole('checkbox', { name: /^Chọn Tạo ảnh/ }), 'the card box');
    if (width >= 1024) await check(page.getByLabel('Cỡ ô'), 'the size slider');
    await page.goto('/feedback');
    await check(page.getByLabel('Chỉ của tôi'), '"Chỉ của tôi"');
  }
});

// On a touch phone every control on the member pages takes a tap across 44 x 44 px, drawn that tall or through an invisible ::after, and no
// control's hit area reaches over another's edge. Links and buttons inside a sentence are exempt (WCAG 2.5.8's inline exception), as is the skip link,
// which sits off screen until focused. The Library's filters stay on one scrolling row.
const tapMisses = (page: import('@playwright/test').Page) =>
  page.evaluate(async () => {
    const CONTROLS = 'a[href], button, summary, select, input:not([type=hidden]), [role=button]';
    const controls = [...document.querySelectorAll<HTMLElement>(CONTROLS)]
      .map((el) => (el.matches('input, select') && el.closest('label')) || el)
      .filter((el, i, all) => all.indexOf(el) === i && !el.matches('.skip-link') && !el.closest('[inert]'))
      .filter((el) => !el.closest('p')) // a link or button in a sentence
      .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(el).visibility !== 'hidden'; });
    const found: string[] = [];
    for (const el of controls) {
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      await new Promise(requestAnimationFrame);
      // The part on screen: a scrolling strip or the viewport may cut a card at its end.
      const r = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
      for (let a: Element | null = el; a; a = a.parentElement) {
        const b = a.getBoundingClientRect(), cs = getComputedStyle(a);
        if (a !== el && cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
        r.left = Math.max(r.left, b.left); r.top = Math.max(r.top, b.top); r.right = Math.min(r.right, b.right); r.bottom = Math.min(r.bottom, b.bottom);
      }
      const width = r.right - r.left, height = r.bottom - r.top;
      const x = r.left + width / 2, y = r.top + height / 2;
      // A tap is the control's own, or lands on another control drawn over it there (the slot's corner link): an overlay, not a hit area reaching over.
      const own = (dx: number, dy: number) => {
        const t = document.elementFromPoint(x + dx, y + dy);
        if (el.contains(t)) return true;
        const b = t?.getBoundingClientRect();
        return !!t && !!b && t.closest(CONTROLS) !== null && x + dx >= b.left && x + dx <= b.right && y + dy >= b.top && y + dy <= b.bottom;
      };
      // How far the control answers from its middle in one direction, up to 30 px: two side-by-side buttons may split their gap unevenly.
      const reach = (sx: number, sy: number) => { let n = 0; while (n < 30 && own(sx * (n + 1), sy * (n + 1))) n++; return n; };
      const name = `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30)}"`;
      const edgeX = Math.max(width / 2 - 2, 0), edgeY = Math.max(height / 2 - 2, 0);
      const taken = ([[0, 0], [0, -edgeY], [0, edgeY], [-edgeX, 0], [edgeX, 0]] as const).find(([dx, dy]) => !own(dx, dy));
      if (taken) { const t = document.elementFromPoint(x + taken[0]!, y + taken[1]!); found.push(`${name}: ${t?.tagName.toLowerCase()}.${[...(t?.classList ?? [])].join('.')} takes a tap at ${taken.join(',')} from its middle`); }
      else if (reach(0, -1) + reach(0, 1) + 1 < 43 || reach(-1, 0) + reach(1, 0) + 1 < 43) found.push(`${name}: ${Math.round(width)}x${Math.round(height)} takes ${reach(-1, 0) + reach(1, 0) + 1}x${reach(0, -1) + reach(0, 1) + 1}`);
    }
    return found;
  });

/** A finished picture with an input photo in `who`'s History: every control on the card (actions, prompt tools, picture tools, input zoom) takes a 44 px tap.
 * No member page has a card of its own, so the page scans above never reached them (on prod the card's buttons drew 32 and 36 px). */
async function historyCardMisses(page: import('@playwright/test').Page, who: keyof typeof USERS): Promise<string[]> {
  await signIn(page, who);
  const up = await page.request.post('/api/assets', { multipart: { file: { name: 'ref.png', mimeType: 'image/png', buffer: png() } } });
  expect(up.status()).toBe(201);
  const input = ((await up.json()) as { assets: { id: string }[] }).assets[0]!.id;
  const res = await page.request.post('/api/jobs', { data: { feature: 'image', modelId: 'mock-image-e2e', assetIds: [input], ratio: '3:4', prompt: 'a card to tap', enhance: false, params: { resolution: '1K' } } });
  expect(res.status()).toBe(201);
  const { id } = (await res.json()) as { id: string };
  try {
    await expect.poll(async () => ((await (await page.request.get(`/api/jobs/${id}`)).json()) as { status: string }).status, { timeout: 60_000 }).toBe('succeeded');
    await page.goto('/image-generation');
    await openTab(page, 'Lịch sử');
    await expect(page.locator('.job-card').first().getByRole('button', { name: 'Toàn màn hình' })).toBeVisible();
    await page.waitForLoadState('networkidle');
    // The finished job's toast floats over the page for a few seconds by design: its own link and button are measured, a control it covers is not.
    return (await tapMisses(page)).filter((miss) => !miss.includes(': div.toast takes a tap'));
  } finally {
    await page.request.delete(`/api/jobs/${id}`);
  }
}

test.describe('touch phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });


  test('every control on the member pages takes a 44 px tap and none covers another', async ({ page }) => {
    test.setTimeout(300_000);
    await signIn(page, 'member8');
    for (const path of MEMBER_PAGES) {
      await page.goto(path);
      await page.waitForLoadState('networkidle'); // the sample strips load late and push the form down
      expect.soft(await tapMisses(page), path).toEqual([]); // soft: one run lists every page's misses
      if (path === '/library') expect.soft(await page.locator('.library-filters').evaluate((e) => e.getBoundingClientRect().height), 'the Library filters on one row').toBeLessThanOrEqual(52);
    }
  });

  // A half-width Library card keeps each of its three marks 44 px wide and tall, its label inside the button (on prod, "Đạt" drew 30 px wide).
  test("a Library card's marks each take 44 px", async ({ page }) => {
    await signIn(page, 'phonea');
    await runViaApi(page);
    await expect.poll(async () => ((await (await page.request.get('/api/jobs?mine')).json()) as { jobs: { status: string }[] }).jobs[0]?.status, { timeout: 60_000 }).toBe('succeeded');
    await page.goto('/library');
    await page.getByRole('button', { name: /^Bộ lọc/ }).click(); // a phone's filters are in a sheet
    await page.getByLabel('Người tạo').selectOption({ label: USERS.phonea.name });
    await page.getByRole('button', { name: 'Xong' }).click();
    const marks = page.getByRole('article').first().locator('.verdict-buttons button');
    await expect(marks).toHaveCount(3);
    for (const mark of await marks.all()) {
      const [width, height, fits] = await mark.evaluate((b) => [b.getBoundingClientRect().width, b.getBoundingClientRect().height, b.scrollWidth <= b.clientWidth && b.scrollHeight <= b.clientHeight] as const);
      const label = await mark.textContent();
      expect(width, `${label} wide`).toBeGreaterThanOrEqual(44);
      expect(height, `${label} tall`).toBeGreaterThanOrEqual(44);
      expect(fits, `${label} fits its button`).toBe(true);
    }
    // Fail shows its first word only, so it no longer wraps to two lines, and keeps its whole name for a screen reader.
    const fail = page.getByRole('article').first().getByRole('button', { name: 'Không đạt', exact: true });
    await expect(fail.locator('.verdict-more')).toHaveCSS('clip-path', 'inset(50%)');
    expect(await fail.evaluate((b) => { const r = document.createRange(); r.selectNodeContents(b.firstChild!); return r.getClientRects().length; })).toBe(1);
  });

  // The Góp ý board: its header button, filters, a listed post, and the open form with two photos attached. The list and the upload are routed:
  // other specs post to the shared board, and the photos' remove buttons only need two thumbnails.
  test('every control on the Góp ý page takes a 44 px tap', async ({ page }) => {
    await signIn(page, 'member8');
    const at = new Date().toISOString();
    const item = { id: 'e2e-taps', kind: 'feature', title: 'Một góp ý', body: 'Nội dung góp ý.', status: 'new', adminNote: null, imageAssetIds: [], authorName: USERS.member8.name, mine: true, votes: 1, voted: false, comments: 0, createdAt: at, updatedAt: at, unread: false };
    await page.route(/\/api\/feedback\?/, (route) => route.fulfill({ json: { items: [item] } }));
    await page.route(/\/api\/assets$/, (route) => route.fulfill({ json: { assets: [{ id: 'e2e-taps-a' }, { id: 'e2e-taps-b' }] } }));
    await page.goto('/feedback');
    await expect(page.getByRole('link', { name: 'Một góp ý' })).toBeVisible();
    expect.soft(await tapMisses(page), 'the board').toEqual([]);
    await page.getByRole('button', { name: 'Gửi góp ý' }).click();
    await page.locator('.fb-uploads input[type=file]').setInputFiles([1, 2].map((n) => ({ name: `${n}.png`, mimeType: 'image/png', buffer: Buffer.from('png') })));
    await expect(page.getByRole('button', { name: 'Bỏ ảnh' })).toHaveCount(2);
    expect.soft(await tapMisses(page), 'the open form').toEqual([]);
  });

  // A Góp ý item page as the Admin, who also gets the triage box: the back link, the vote, the reply box's preview toggle, the copy button and the comment form.
  test('every control on a Góp ý item page takes a 44 px tap, the Admin box and its preview included', async ({ page }) => {
    await signIn(page, 'admin');
    const res = await page.request.post('/api/feedback', { data: { kind: 'bug', title: 'Một lỗi cần xem', body: 'Nội dung.' } });
    expect(res.ok()).toBe(true);
    await page.goto(`/feedback/${((await res.json()) as { id: string }).id}`);
    await expect(page.getByRole('group', { name: 'Xử lý (Admin)' })).toBeVisible();
    expect.soft(await tapMisses(page), 'the item').toEqual([]);
    await page.getByRole('button', { name: 'Xem trước' }).click();
    expect.soft(await tapMisses(page), 'the reply preview').toEqual([]);
  });
  test('a History card takes a 44 px tap on every control', async ({ page }) => {
    expect(await historyCardMisses(page, 'touchcardp')).toEqual([]);
  });
});

// An iPad-sized touch screen gets the phone's 44 px taps too (the rules key on a coarse pointer, not only on a phone's width): the member pages and a History card.
test.describe('touch tablet', () => {
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true });

  test('every control on the member pages takes a 44 px tap and none covers another', async ({ page }) => {
    test.setTimeout(300_000);
    await signIn(page, 'member8');
    for (const path of MEMBER_PAGES) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      expect.soft(await tapMisses(page), path).toEqual([]);
    }
  });

  test('a History card takes a 44 px tap on every control', async ({ page }) => {
    expect(await historyCardMisses(page, 'touchcardt')).toEqual([]);
  });
});

// Text a member reads is never half shown or covered: Explore's tool cards end on a whole line of their description, and on Motion Control
// the History link drawn in the video slot's corner (it shows once the member has a finished clip) clears the slot's hint.
test("Explore's tool cards show whole lines, and the corner History link clears the video slot's hint", async ({ page }) => {
  await signIn(page, 'member8');
  const now = new Date().toISOString();
  const clip = { id: 'a11y-clip', status: 'succeeded', error: null, failureReason: null, twin: null, isMock: true, feature: 'video', ratio: '9:16', durationSec: 5, resolution: null, modelId: 'mock-e2e', retryOf: null, retried: false, outputAssetId: 'a11y-out', posterAssetId: 'a11y-poster', createdAt: now, startedAt: now, providerQueue: null, finishedAt: now, text: null, inputAssetIds: [], garments: null, traits: null, format: null, roles: null, favorite: false, estimateUsd: '0.5000', unbilled: false };
  await page.route(/\/api\/jobs\?mine/, async (route) => {
    const real = (await (await route.fetch()).json()) as { jobs: unknown[] };
    await route.fulfill({ json: { ...real, jobs: [clip, ...real.jobs] } });
  });
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto('/explore');
    const texts = page.locator('.explore-tool-text');
    await expect(texts.first()).toBeVisible();
    for (const box of await texts.all()) {
      const [shown, line] = await box.evaluate((el) => [el.clientHeight, parseFloat(getComputedStyle(el).lineHeight)]);
      expect(shown % line, `${await box.textContent()} at ${width} px`).toBe(0); // a whole number of lines, no sliver of the next
    }
    await page.goto('/apps/motion-control');
    const link = page.getByRole('button', { name: 'Từ Lịch sử' });
    await expect(link).toBeVisible();
    const hint = (await page.locator('.field', { has: link }).locator('.slot-hint').boundingBox())!;
    const corner = (await link.boundingBox())!;
    expect(hint.y + hint.height, `the hint ends above the link at ${width} px`).toBeLessThanOrEqual(corner.y);
  }
});
