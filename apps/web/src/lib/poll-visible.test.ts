import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { pollVisible } from './poll-visible';

// The specs run in node, so the tab is a small fake document: a `hidden` flag and the visibilitychange listeners.
const tab = { hidden: false, listeners: new Set<() => void>() };
const show = (hidden: boolean) => {
  tab.hidden = hidden;
  for (const fn of [...tab.listeners]) fn();
};

beforeEach(() => {
  vi.useFakeTimers();
  tab.hidden = false;
  tab.listeners.clear();
  vi.stubGlobal('document', {
    get hidden() {
      return tab.hidden;
    },
    addEventListener: (_: string, fn: () => void) => tab.listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => tab.listeners.delete(fn),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('a hidden tab makes no call across several intervals, then one call right away when it is visible again, then the interval resumes', async () => {
  const step = vi.fn(async () => true);
  const stop = pollVisible(step, 1000);
  await vi.advanceTimersByTimeAsync(1000);
  expect(step).toHaveBeenCalledTimes(1);

  show(true);
  await vi.advanceTimersByTimeAsync(5000);
  expect(step).toHaveBeenCalledTimes(1); // the tick that fell in the hidden time did nothing and stopped the chain

  show(false);
  expect(step).toHaveBeenCalledTimes(2); // at once, not after the interval
  await vi.advanceTimersByTimeAsync(1000);
  expect(step).toHaveBeenCalledTimes(3);
  stop();
});

test('the first call is immediate when asked for, and waits for the tab when it opens hidden', async () => {
  const step = vi.fn(async () => true);
  const stop = pollVisible(step, 1000, true);
  expect(step).toHaveBeenCalledTimes(1);
  stop();

  tab.hidden = true;
  const hiddenStep = vi.fn(async () => true);
  const stopHidden = pollVisible(hiddenStep, 1000, true);
  await vi.advanceTimersByTimeAsync(3000);
  expect(hiddenStep).not.toHaveBeenCalled();
  show(false);
  expect(hiddenStep).toHaveBeenCalledTimes(1);
  stopHidden();
});

test('a step that answers false ends the polling, and a call still waiting for its answer is not started twice', async () => {
  const done = vi.fn(async () => false);
  const stopDone = pollVisible(done, 1000);
  await vi.advanceTimersByTimeAsync(5000);
  expect(done).toHaveBeenCalledTimes(1);
  show(true);
  show(false);
  expect(done).toHaveBeenCalledTimes(2); // a tab coming back still checks once more
  stopDone();

  let answer: (again: boolean) => void = () => {};
  const slow = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)));
  const stopSlow = pollVisible(slow, 1000, true);
  show(true);
  show(false);
  expect(slow).toHaveBeenCalledTimes(1);
  answer(false);
  stopSlow();
});

test('stopping removes the listener and cancels the next call', async () => {
  const step = vi.fn(async () => true);
  const stop = pollVisible(step, 1000);
  expect(tab.listeners.size).toBe(1);
  stop();
  expect(tab.listeners.size).toBe(0);
  await vi.advanceTimersByTimeAsync(5000);
  expect(step).not.toHaveBeenCalled();
});
