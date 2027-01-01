import * as React from 'react';

/**
 * The launch curtain: the one Loading mark a cold web start shows, from the HTML shell's Still frame until
 * the first destination has drawn. Every surface that is still loading at launch (boot, Account restore, a
 * pane or Home still coming, the opening still preparing) holds it while it is mounted; the curtain leaves
 * once nothing holds it across a painted frame, and never comes back for this page.
 *
 * The HTML shell starts it: `public/index.html` marks the document with `launch-planet`, and shows the Loading mark's
 * Still frame on `#launch-planet`, a poster no script draws, once the Loading moment's grace has passed without the
 * app's code (`launchPoster.ts`). The curtain carries a poster already showing until it leaves.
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
  mark = null;
  handedOff = false;
  if (current() !== 'gone') publish('gone');
}

/** Starts another page's curtain: a page has only one, so tests that need a second one ask for it. */
export function resetLaunchCurtainForTests(): void {
  if (pendingRelease !== null) cancelAnimationFrame(pendingRelease);
  pendingRelease = null;
  state = null;
  holds = 0;
  mountedBodyPathname = undefined;
  launchUsable = null;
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

/**
 * The curtain's live Loading mark while it is on screen: when its clock started (on the performance clock), whether it
 * decoded in from then (`decodesIn`) or continued the shell's poster, and where it stands in the window. The first-open
 * opening carries this very mark on instead of decoding a second one.
 */
export type LaunchCurtainMark = Readonly<{ startMs: number; decodesIn: boolean; origin: Readonly<{ cx: number; cy: number; R: number }> }>;
let mark: LaunchCurtainMark | null = null;
let handedOff = false;

/** The live mark has drawn its first frame (or stopped drawing: `null`). */
export function publishLaunchCurtainMark(next: LaunchCurtainMark | null): void {
  mark = next;
}

/**
 * The first-open opening takes the curtain's mark: the curtain leaves without its fade (the opening draws the same mark
 * in the same place beneath it), and the mark it showed, if any, is returned for the opening to carry on.
 */
export function takeLaunchCurtainMark(): LaunchCurtainMark | null {
  if (current() === 'gone') return null;
  handedOff = true;
  return mark;
}

/** Whether the opening took the curtain's mark, so the curtain leaves at once. */
export function isLaunchCurtainHandedOff(): boolean {
  return handedOff;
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
