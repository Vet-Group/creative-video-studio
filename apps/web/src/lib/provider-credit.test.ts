import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const readFalBalances = vi.hoisted(() => vi.fn());
vi.mock('@cvs/core/providers/balances', () => ({ readFalBalances }));
vi.mock('@/lib/auth', () => ({ pool: { query: vi.fn() } }));
const { falBalance, forgetFalBalance } = await import('./provider-credit');

const usd = (balance: number) => ({ ok: true, balance, currency: 'USD' });
beforeEach(() => {
  vi.useFakeTimers();
  forgetFalBalance();
  readFalBalances.mockReset();
});
afterEach(() => vi.useRealTimers());

test('a picker takes an old read at once and refreshes it behind; a Run waits for a fresh one', async () => {
  readFalBalances.mockResolvedValueOnce(usd(50)).mockResolvedValueOnce(usd(40)).mockResolvedValueOnce(usd(30));
  expect(await falBalance({ picker: true })).toEqual(usd(50));
  vi.advanceTimersByTime(61_000);
  expect(await falBalance({ picker: true })).toEqual(usd(50));
  await vi.waitFor(async () => expect(await falBalance({ picker: true })).toEqual(usd(40)));
  vi.advanceTimersByTime(61_000);
  expect(await falBalance()).toEqual(usd(30));
  expect(readFalBalances).toHaveBeenCalledTimes(3);
});

test('a low old balance, which may lock a model a top-up has unlocked, is read again before the picker answers', async () => {
  readFalBalances.mockResolvedValueOnce(usd(3)).mockResolvedValueOnce(usd(103));
  await falBalance({ picker: true });
  vi.advanceTimersByTime(61_000);
  expect(await falBalance({ picker: true })).toEqual(usd(103));
});
