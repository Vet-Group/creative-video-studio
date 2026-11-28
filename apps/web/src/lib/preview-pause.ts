'use client';
// Whether the muted sample loops on cards and tiles are paused (WCAG 2.2.2): the member's own choice on this device, else the system's reduced motion.
import { useSyncExternalStore } from 'react';

export const PREVIEW_KEY = 'cvs.pref.previews';
export type PreviewChoice = 'paused' | 'playing';
const REDUCED = '(prefers-reduced-motion: reduce)';

/** A stored choice wins either way; with none, the loops rest under reduced motion and play otherwise. */
export const previewsPaused = (choice: PreviewChoice | null, reduced: boolean): boolean => (choice ? choice === 'paused' : reduced);

export function readPreviewChoice(): PreviewChoice | null {
  try {
    const v = localStorage.getItem(PREVIEW_KEY);
    return v === 'paused' || v === 'playing' ? v : null;
  } catch {
    return null; // storage can be blocked (private windows, site data off)
  }
}

const listeners = new Set<() => void>();
let blocked: PreviewChoice | null = null; // the choice of a page whose storage refuses writes, kept until it closes

/** Stores the choice and tells every mounted card. */
export function savePreviewChoice(choice: PreviewChoice): void {
  blocked = choice;
  try {
    localStorage.setItem(PREVIEW_KEY, choice);
  } catch {
    // Storage is blocked: the choice lasts until the page is closed.
  }
  listeners.forEach((l) => l());
}

const current = (): boolean => previewsPaused(readPreviewChoice() ?? blocked, matchMedia(REDUCED).matches);

function subscribe(onChange: () => void): () => void {
  const m = matchMedia(REDUCED);
  listeners.add(onChange);
  m.addEventListener('change', onChange);
  window.addEventListener('storage', onChange); // another tab's choice
  return () => {
    listeners.delete(onChange);
    m.removeEventListener('change', onChange);
    window.removeEventListener('storage', onChange);
  };
}

/** True while sample loops must stay still. The server and the first client render say false, so no loop is fetched before the choice is known. */
export const usePreviewsPaused = (): boolean => useSyncExternalStore(subscribe, current, () => false);

/** Stops a loop and shows its poster again: a video that has played keeps its last frame when paused, and `load()` brings the poster back (preload="none" fetches nothing). */
export function restOnPoster(v: HTMLVideoElement): void {
  v.pause();
  if (v.currentTime > 0) v.load();
}
