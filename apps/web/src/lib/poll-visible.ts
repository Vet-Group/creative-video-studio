/**
 * Calls `step` every `ms` while the tab is visible; `step` (which must not reject) resolves true to be called again, false to stop the interval. A hidden tab
 * makes no call and, whenever it comes back, `step` runs once right away (even after a false, so a late video or a run started elsewhere is still seen)
 * and the interval resumes if it answers true. `immediate` makes the first call now instead of after `ms`.
 * Returns the stop function for an effect's cleanup; a step that sets state must check its own `live` flag after awaiting.
 */
export function pollVisible(step: () => Promise<boolean>, ms: number, immediate = false): () => void {
  let live = true;
  let busy = false; // a step still waiting for its answer is not started twice
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    if (!live || busy || document.hidden) return; // a hidden tab waits for visibilitychange
    busy = true;
    void step().then((again) => {
      busy = false;
      if (live && again) timer = setTimeout(run, ms);
    });
  };
  const onVisible = () => {
    if (document.hidden) return;
    clearTimeout(timer);
    run();
  };
  if (immediate) run();
  else timer = setTimeout(run, ms);
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    live = false;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisible);
  };
}
