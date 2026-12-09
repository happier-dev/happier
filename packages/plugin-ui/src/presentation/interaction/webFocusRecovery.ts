import type { HappierFocusable } from '../portableTypes.js';

/** On web, whether something other than the page holds focus. */
export function focusIsElsewhere(): boolean {
  if (typeof document === 'undefined') return false;
  const active = document.activeElement;
  return active !== null && active !== document.body;
}

// A press or a Tab legitimately takes focus away from a row (to the page or the next control); only a blur
// neither caused can be the host moving the row's node. A Tab's blur runs while focus still sits on the page,
// before the next control takes it, so without this the row pulled focus back: a keyboard trap. The flag
// lasts for the press's or key's own task.
let focusMoveTimer: ReturnType<typeof setTimeout> | undefined;
let focusTrackerUsers = 0;
const markUserFocusMove = () => {
  clearTimeout(focusMoveTimer);
  focusMoveTimer = setTimeout(() => { focusMoveTimer = undefined; }, 0);
};
const markTabMove = (event: KeyboardEvent) => { if (event.key === 'Tab') markUserFocusMove(); };

export function retainUserFocusMoveTracker() {
  if (typeof document === 'undefined') return;
  const owner = document;
  if (focusTrackerUsers++ === 0) {
    owner.addEventListener('pointerdown', markUserFocusMove, true);
    owner.addEventListener('keydown', markTabMove, true);
  }
  return () => {
    if (--focusTrackerUsers !== 0) return;
    owner.removeEventListener('pointerdown', markUserFocusMove, true);
    owner.removeEventListener('keydown', markTabMove, true);
    clearTimeout(focusMoveTimer);
    focusMoveTimer = undefined;
  };
}

/**
 * When the browser blurs a moved node without choosing a successor, let the host finish its commit
 * before resolving the surviving target. The person or another control may have taken focus by then.
 */
export function recoverWebFocusAfterBlur(readTarget: () => HappierFocusable | undefined, onMiss?: () => void): boolean {
  if (typeof document === 'undefined' || focusMoveTimer !== undefined) return false;
  queueMicrotask(() => {
    const target = focusIsElsewhere() ? undefined : readTarget();
    if (target) target.focus();
    else onMiss?.();
  });
  return true;
}
