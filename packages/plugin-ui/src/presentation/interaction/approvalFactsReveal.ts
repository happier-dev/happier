import { createContext, useCallback, useContext, useRef, type RefObject } from 'react';
import type { View } from 'react-native';

/** Anything the host can measure against the facts' scroll content (a View ref on every platform). */
export type HappierFactsRevealTarget = Readonly<{
  measureLayout?: (
    relativeTo: unknown,
    onSuccess: (x: number, y: number, width: number, height: number) => void,
    onFail?: () => void,
  ) => void;
}>;

/**
 * A bounded approval prompt's reveal line: a fold that opens inside its scrolling facts (Technical details) hands
 * its opened body here, and the prompt scrolls just enough to bring that body into view instead of leaving it under
 * the decision and the edge fade (design review R4, 2026-11-25). Null outside a bounded prompt.
 */
export const HappierApprovalFactsRevealContext = createContext<
  ((target: HappierFactsRevealTarget | null) => void) | null
>(null);

/**
 * For what a press opens inside a bounded prompt: hand the returned handler to its `onLayout`, and its first layout
 * brings `target` into view once. `undefined` where no prompt scrolls.
 */
export function useHappierApprovalFactsReveal(target: RefObject<View | null>): (() => void) | undefined {
  const reveal = useContext(HappierApprovalFactsRevealContext);
  const revealed = useRef(false);
  const handleLayout = useCallback(() => {
    if (revealed.current) return;
    revealed.current = true;
    reveal?.(target.current as HappierFactsRevealTarget | null);
  }, [reveal, target]);
  return reveal ? handleLayout : undefined;
}

/**
 * Where the facts scroll to show a body at `top`..`top + height` (content coordinates): the least move that brings
 * its end into the window, never past its own start, so a body taller than the window reads from its first line.
 * `clearance` is the edge fade's depth: the body rests that far inside the window, so none of its lines sits under a
 * fade once the scroll stops. `null` when it is already in view.
 */
export function resolveHappierFactsRevealOffset(
  input: Readonly<{
    top: number;
    height: number;
    viewport: number;
    offset: number;
    clearance?: number;
  }>,
): number | null {
  if (input.viewport <= 0) return null;
  const clearance = input.clearance ?? 0;
  let next = input.offset;
  if (input.top + input.height + clearance > next + input.viewport)
    next = input.top + input.height + clearance - input.viewport;
  if (input.top - clearance < next) next = input.top - clearance;
  next = Math.max(0, next);
  return Math.abs(next - input.offset) < 1 ? null : next;
}
