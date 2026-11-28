import { flushSync } from 'react-dom';

/** Runs a tab switch inside a short cross-fade of the shown panel (globals.css, "View transitions"). It just runs the switch where the browser has no view transitions or the member asked for less motion. */
export function withTabTransition(update: () => void): void {
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return update();
  try {
    const t = document.startViewTransition({ update: () => flushSync(update), types: ['tab'] });
    t.ready.catch(() => {}); // a skipped transition (a hidden tab, a repeated name) still runs the update
    t.finished.catch(() => {});
  } catch {
    update(); // an older browser takes only a callback
  }
}
