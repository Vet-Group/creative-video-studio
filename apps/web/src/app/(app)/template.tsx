import { type ReactNode, ViewTransition } from 'react';

// A template remounts on every move between pages, so the page leaving fades out and the one arriving fades in (globals.css, "View transitions").
// The sidebar and top bar sit in the layout above, outside this boundary; default="none" keeps every other update from animating.
export default function AppTemplate({ children }: { children: ReactNode }) {
  return (
    <ViewTransition enter="page-in" exit="page-out" default="none">
      {children}
    </ViewTransition>
  );
}
