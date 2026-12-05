import { expect, type Page, test } from '@playwright/test';
import { CHANGELOG, entryAnchor } from '../src/lib/changelog';
import { featureTips, visibleEntries } from '../src/lib/changelog-seen';
import { signIn } from './support.test';

const SEEN = 'cvs.changelog.seen';
// The per-entry state the first page after sign-in already wrote from the newest entry's day; cleared so the older mark above is read again.
const SEEN_STATE = ['cvs.changelog.seenIds', 'cvs.changelog.seenFloor'];
const longAgo = '2026-11-11T12:00:00+07:00'; // older than the newest three entries a member may read
// The Vietnam day of the newest entry a member reads, so a new entry on a later day (or a newer admin-only one) does not break the spec.
const NEWEST_DAY = CHANGELOG.find((e) => e.audience === 'all')!.at.slice(0, 10);

const dot = (page: Page) => page.locator('.sidebar nav a[href="/changelog"] .nav-dot');
/** Opens the account menu in the sidebar, where "What's new" lists the newest entries. */
const news = (page: Page) => page.locator('.sidebar .account-chip').click();

/** Opens every earlier day: the page shows ten days at a time. */
async function showAll(page: Page) {
  const more = page.getByRole('button', { name: /ngày trước đó/ });
  while (await more.isVisible()) await more.click();
}

/** Pretends the member last looked at the changelog long ago, so newer entries are unseen (whatever day the newest entry is on). */
async function unseen(page: Page) {
  await page.evaluate(([seen, value, state]) => {
    localStorage.setItem(seen as string, value as string);
    for (const key of state as string[]) localStorage.removeItem(key);
  }, [SEEN, longAgo, SEEN_STATE] as const);
}

test('a first visit shows the dot for the newest day; the page lists entries for members only, and a kind chip filters them', async ({ page }) => {
  await signIn(page, 'chga');
  await page.goto('/explore');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /^Có gì mới/ })).toBeVisible();
  await expect(dot(page)).toHaveCount(1);

  await page.getByRole('link', { name: /^Có gì mới/ }).click();
  await expect(page).toHaveURL(/\/changelog$/);
  await expect(dot(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'Có gì mới' })).toBeVisible();
  // Grouped by day, newest first, ten days at a time.
  const days = page.locator('.changelog-day');
  await expect(days).toHaveCount(10);
  await page.getByRole('button', { name: /ngày trước đó/ }).click();
  await expect(days.nth(10)).toBeFocused(); // the first day it revealed, so the keyboard carries on from there
  await showAll(page);
  await expect(page.getByRole('heading', { level: 3, name: 'Trang Có gì mới', exact: true })).toBeVisible();
  expect(await days.count()).toBeGreaterThan(10);
  await expect(days.first()).toContainText(String(Number(NEWEST_DAY.slice(8))));
  // A member sees no admin entry, no operations chip and no PR numbers.
  await expect(page.getByText('Chỉ quản trị viên')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Vận hành' })).toHaveCount(0);
  await expect(page.locator('.changelog-entry a[href*="/pull/"]')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 3, name: 'Xoá người dùng' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Sửa lỗi' }).click();
  await expect(page.getByRole('button', { name: 'Sửa lỗi' })).toHaveAttribute('aria-pressed', 'true');
  const chips = page.locator('.changelog-entry .kind-chip');
  expect(await chips.count()).toBeGreaterThan(0);
  await expect(chips.filter({ hasNotText: 'Sửa lỗi' })).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/changelog');
  await expect(page.getByRole('heading', { level: 1, name: 'Có gì mới' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('unseen entries show the dot, the Explore card and New badges in the account menu, never a popup; an entry there opens its card', async ({ page }) => {
  await signIn(page, 'chga');
  await unseen(page);
  await page.goto('/library');
  await expect(page.getByRole('heading', { level: 1, name: 'Thư viện' })).toBeVisible();
  await expect(dot(page)).toBeVisible();
  await page.getByRole('navigation', { name: 'Điều hướng chính' }).getByRole('link', { name: 'Khám phá' }).click();
  await expect(page).toHaveURL(/\/explore$/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0); // the news waits behind the dot and the menu

  // Explore shows the three newest entries and a link to all of them.
  const card = page.getByRole('list', { name: 'Thay đổi mới nhất' });
  await expect(card.getByRole('listitem')).toHaveCount(3);

  // The account menu lists the same three, each still unseen, and its first one opens that entry on the page.
  await news(page);
  const items = page.getByRole('group', { name: 'Có gì mới?' }).getByRole('menuitem');
  await expect(items).toHaveCount(4);
  await expect(page.locator('.account-news-badge')).toHaveCount(3);
  await items.first().click();
  await expect(page).toHaveURL(/\/changelog#c\d+$/);
  const id = new URL(page.url()).hash.slice(1);
  await expect(page.locator(`#${id}`)).toBeVisible();
  await expect(page.getByText('Chưa xem').first()).toBeVisible();
  await expect(dot(page)).toHaveCount(0);
  await expect(page.locator(`#${id}`)).toHaveAttribute('data-target', 'true');

  // On the page with a kind filter that hides it, a menu entry still shows its card: the filter goes back to every kind.
  const kind = (await page.locator(`#${id} .kind-chip`).textContent())!.trim();
  await page.getByRole('group', { name: 'Loại thay đổi' }).getByRole('button').filter({ hasNotText: kind }).last().click();
  await expect(page.locator(`#${id}`)).toHaveCount(0);
  await news(page);
  await items.first().click();
  await expect(page.getByRole('button', { name: 'Tất cả' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator(`#${id}`)).toBeInViewport();

  await page.goto('/explore');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(dot(page)).toHaveCount(0);
  await news(page);
  await expect(page.locator('.account-news-badge')).toHaveCount(0);
});

test('"Xem tất cả bản cập nhật" in the account menu opens the page and marks everything seen; an Admin also sees admin entries, operations and PR links', async ({ page, browser }) => {
  await signIn(page, 'chgb');
  await unseen(page);
  await page.goto('/explore');
  await news(page);
  await page.getByRole('menuitem', { name: 'Xem tất cả bản cập nhật' }).click();
  await expect(page).toHaveURL(/\/changelog$/);
  await expect(dot(page)).toHaveCount(0);
  expect(await page.evaluate((key) => localStorage.getItem(key), SEEN)).toMatch(new RegExp(`^${NEWEST_DAY}T`));

  const context = await browser.newContext();
  try {
    const admin = await context.newPage();
    await signIn(admin, 'admin');
    await admin.goto('/changelog');
    await showAll(admin);
    await expect(admin.getByRole('heading', { level: 3, name: 'Xoá người dùng' })).toBeVisible();
    await expect(admin.getByText('Chỉ quản trị viên').first()).toBeVisible();
    await expect(admin.getByRole('button', { name: 'Vận hành' })).toBeVisible();
    await expect(admin.locator('.changelog-entry a[href$="/pull/396"]')).toBeVisible();
  } finally {
    await context.close();
  }
});

test('a member marks an entry helpful or not, a "not helpful" note goes to the feedback board, and an Admin sees the counts', async ({ page }) => {
  await signIn(page, 'chgb');
  await page.goto('/changelog');
  const entry = page.locator('.changelog-entry').first();
  const yes = entry.getByRole('button', { name: 'Hữu ích', exact: true });
  const no = entry.getByRole('button', { name: 'Chưa hữu ích' });
  // An Admin's list can start with an Admin-only entry, so the counts are read on this entry by its id.
  const entryId = await entry.getAttribute('id');
  await yes.click();
  await expect(yes).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(yes).toHaveAttribute('aria-pressed', 'true'); // kept on the server
  await no.click();
  await expect(no).toHaveAttribute('aria-pressed', 'true');
  await expect(yes).toHaveAttribute('aria-pressed', 'false');
  await entry.getByLabel(/Điều gì chưa ổn/).fill('Ảnh minh hoạ chưa rõ chỗ bấm.');
  await entry.getByRole('button', { name: 'Gửi góp ý' }).click();
  await expect(entry.getByRole('status')).toContainText('Đã gửi góp ý');
  await entry.getByRole('link', { name: 'Xem góp ý' }).click();
  await expect(page).toHaveURL(/\/feedback\/[\w-]+$/);
  await expect(page.getByText('Ảnh minh hoạ chưa rõ chỗ bấm.')).toBeVisible();
  await expect(page.locator('a[href*="/changelog#c"]').first()).toBeVisible(); // the note links back to the entry

  await page.context().clearCookies();
  await signIn(page, 'admin');
  await page.goto('/changelog');
  await expect(page.locator(`.changelog-entry[id="${entryId}"] .changelog-vote-counts`)).toHaveText(/0 hữu ích · [1-9]\d* chưa/);
});

test('a feature that just went live shows a one-time card on its page, which leads to its entry and stays closed once closed', async ({ page }) => {
  // The newest app that went live in the last two weeks; none on the day the spec runs leaves nothing to show.
  const entry = featureTips(visibleEntries(CHANGELOG, false)).find((e) => e.href?.startsWith('/apps/'));
  test.skip(!entry, 'no app went live in the last two weeks');
  await signIn(page, 'chga', { tips: true });
  const href = entry!.href!.split(/[?#]/)[0]!;
  await page.goto(href);
  const card = page.getByRole('complementary', { name: 'Tính năng mới trên trang này' });
  await expect(card).toContainText(entry!.title);
  await expect(card).toHaveCSS('position', 'fixed'); // it shows after hydration, so in the page's flow it would push the page down
  await card.getByRole('link', { name: 'Xem chi tiết' }).click();
  await expect(page).toHaveURL(new RegExp(`/changelog#${entryAnchor(entry!.at)}$`));
  await page.goto(href);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(card).toHaveCount(0);

  await page.evaluate(() => localStorage.removeItem('cvs.changelog.tipsClosed'));
  await page.reload();
  await card.getByRole('button', { name: 'Đóng' }).click();
  await expect(card).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(card).toHaveCount(0);
});
