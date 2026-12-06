import * as React from 'react';

/**
 * The launch curtain: the one Loading mark a cold web start shows, from the HTML shell's Still frame until
 * the first destination has drawn. Every surface that is still loading at launch (boot, Account restore, a
 * pane or Home still coming, the opening still preparing) holds it while it is mounted; the curtain leaves
 * once nothing holds it across a painted frame, and never comes back for this page.
 *
 * The HTML shell starts it: `public/index.html` marks the document with `launch-planet` and shows the Loading mark's
 * Still frame on `#launch-planet`, a poster no script draws. The curtain carries that same frame until it leaves, so a
 * cold start requests no animation frame for its mark while the app's code loads and its first destination renders.
 */
export type LaunchCurtainState = 'up' | 'leaving' | 'gone';

const POSTER_CLASS = 'launch-planet';
// Read from the document on first use: the shell's class is the curtain's start.
let state: LaunchCurtainState | null = null;
let holds = 0;
let pendingRelease: number | null = null;
const listeners = new Set<() => void>();

/** The curtain as the document starts it, without starting it: an observer must not fix the first read. */
function peek(): LaunchCurtainState {
  return (
    state ??
    (typeof document !== 'undefined' &&
    document.documentElement?.classList?.contains(POSTER_CLASS)
      ? 'up'
      : 'gone')
  );
}

function current(): LaunchCurtainState {
  state ??= peek();
  return state;
}

function publish(next: LaunchCurtainState) {
  state = next;
  for (const listener of listeners) listener();
}

/** Holds the curtain while the caller is still loading. A curtain that has started leaving is not held back. */
export function holdLaunchCurtain(): () => void {
  if (current() !== 'up') return () => {};
  holds++;
  if (pendingRelease !== null) {
    cancelAnimationFrame(pendingRelease);
    pendingRelease = null;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds--;
    if (holds > 0 || current() !== 'up') return;
    // A loading surface hands over to the next one in the same commit, or in the commit its layout
    // effects schedule, and both land before this frame is drawn: leave on the frame that first
    // draws with no holder, so the fade starts over the destination's first painted frame.
    pendingRelease = requestAnimationFrame(() => {
      pendingRelease = null;
      if (holds === 0 && current() === 'up') publish('leaving');
    });
  };
}

/** The curtain has faded out (or this window never shows one): the shell's Still frame goes with it. */
export function finishLaunchCurtain(): void {
  if (pendingRelease !== null) cancelAnimationFrame(pendingRelease);
  pendingRelease = null;
  if (typeof document !== 'undefined')
    document.documentElement.classList.remove(POSTER_CLASS);
  if (current() !== 'gone') publish('gone');
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

let mountedBodyPathname: string | null | undefined;
/** The addressed destination is on screen and can own the remainder of its launch. */
export function markLaunchDestinationBodyMounted(pathname: string | null = null): void {
  if (state === 'leaving' || state === 'gone' || mountedBodyPathname === pathname) return;
  mountedBodyPathname = pathname;
  for (const listener of listeners) listener();
}
export function useMarkLaunchDestinationBodyMounted(presented: boolean, pathname?: string): void {
  React.useLayoutEffect(() => {
    if (presented) markLaunchDestinationBodyMounted(pathname);
  }, [pathname, presented]);
}
export function useLaunchDestinationBodyMounted(pathname?: string): boolean {
  const read = () => pathname === undefined ? mountedBodyPathname !== undefined : mountedBodyPathname === pathname;
  return React.useSyncExternalStore(subscribe, read, read);
}

let launchUsable: Promise<void> | null = null;
/**
 * Resolves once the first destination is usable: its curtain has started to leave, or this window never
 * shows one. Work that no surface on screen is waiting for starts here, after the destination's first
 * painted frame instead of beside it. A surface that is waiting for such work asks its owner for it and
 * never waits here, so nothing that holds the curtain depends on this.
 */
export function whenLaunchUsable(): Promise<void> {
  if (isLaunchUsable()) return Promise.resolve();
  launchUsable ??= new Promise<void>((resolve) => {
    const check = () => {
      if (!isLaunchUsable()) return;
      listeners.delete(check);
      resolve();
    };
    listeners.add(check);
  });
  return launchUsable;
}

export function isLaunchUsable(): boolean {
  return peek() !== 'up';
}
/** Whether the first destination is usable (see `whenLaunchUsable`). */
export function useLaunchUsable(): boolean {
  return React.useSyncExternalStore(subscribe, isLaunchUsable, isLaunchUsable);
}

export function useLaunchCurtainState(): LaunchCurtainState {
  return React.useSyncExternalStore(subscribe, current, current);
}

/** Holds the launch curtain while `active` (a surface that is still loading). */
export function useLaunchCurtainHold(active: boolean): void {
  React.useLayoutEffect(
    () => (active ? holdLaunchCurtain() : undefined),
    [active],
  );
}
