import { useCallback, useMemo, useState } from 'react';
import { Platform } from 'react-native';

import { isHappierTextEntryTarget } from '../interaction/textEntryTarget.js';
import {
  HAPPIER_FOCUS_RING_DELEGATED_STYLE,
  happierFocusRingStyle,
  isHappierFocusVisible,
} from '../interaction/focusVisible.js';
import type {
  HappierFocusable,
  HappierPortableLayerStyle,
} from '../portableTypes.js';
import type { HappierRovingCollectionItem } from './semantics.js';

/**
 * The keys a row that holds its own controls hands to its List. Horizontal arrows are left out: from a control
 * inside the row they belong to that control, and a vertical list's rows are not on that axis.
 */
const ROW_TRAVERSAL_KEYS: ReadonlySet<string> = new Set([
  'ArrowDown',
  'ArrowUp',
  'Home',
  'End',
  'PageDown',
  'PageUp',
  'j',
  'k',
]);

/** The row frame's web handlers: React Native's View types omit `onKeyDown`, so the row names its own shape. */
type FrameProps = Readonly<{
  ref: (node: unknown) => void;
  tabIndex: -1 | 0;
  onFocus: (event: Readonly<{ target?: unknown; currentTarget?: unknown }>) => void;
  onBlur: () => void;
  onKeyDown: (event: KeyEventLike) => void;
}>;

type KeyEventLike = Readonly<{
  key?: unknown;
  defaultPrevented?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  target?: unknown;
  currentTarget?: unknown;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}>;

export type HappierRovingRowStop = Readonly<{
  /** Spread on the row's frame: the roving registration, tab stop, focus report and traversal keys. */
  frameProps: FrameProps;
  /** The row's own keyboard focus ring (its controls draw theirs), or the outline reset while it is not shown. */
  frameStyle: HappierPortableLayerStyle | null;
}>;

/**
 * A row with no press of its own (it holds sibling controls) becomes its collection's roving stop: focusable,
 * registered with the List's traversal, and reached by the traversal keys from the row or from any control inside
 * it. Enter and Space stay with whatever holds focus, so a row with no `onPress` still commits nothing.
 *
 * Arrow keys are a web keyboard fact; native renders the row as before. Returns `null` when the row takes no part.
 */
export function useHappierRovingRowStop(
  input: Readonly<{
    roving: HappierRovingCollectionItem | undefined;
    tabIndex: -1 | 0;
    focusRingColor: string | undefined;
  }>,
): HappierRovingRowStop | null {
  const { roving, tabIndex, focusRingColor } = input;
  const [ringVisible, setRingVisible] = useState(false);
  const register = roving?.register;
  const ref = useCallback(
    (node: unknown) => register?.(node as HappierFocusable | null),
    [register],
  );
  const onKeyDown = roving?.onKeyDown;
  const onFocusReport = roving?.onFocus;

  const handleKeyDown = useCallback(
    (event: KeyEventLike) => {
      if (onKeyDown === undefined || event.defaultPrevented === true) return;
      if (
        event.altKey === true ||
        event.ctrlKey === true ||
        event.metaKey === true
      )
        return;
      const key = event.key;
      if (typeof key !== 'string' || !ROW_TRAVERSAL_KEYS.has(key)) return;
      // DOM containment, not React's tree: a popover a control opens is a React child of the row but not its content.
      const frame = event.currentTarget as Node | null;
      const target = event.target as Node | null;
      if (
        frame === null ||
        target === null ||
        !frame.contains(target) ||
        isHappierTextEntryTarget(target)
      )
        return;
      if (!onKeyDown(key, event)) return;
      event.preventDefault?.();
      event.stopPropagation?.();
    },
    [onKeyDown],
  );

  const handleFocus = useCallback(
    (event: { target?: unknown; currentTarget?: unknown }) => {
      onFocusReport?.();
      setRingVisible(
        event.target === event.currentTarget &&
          isHappierFocusVisible(event.target),
      );
    },
    [onFocusReport],
  );
  const handleBlur = useCallback(() => setRingVisible(false), []);

  const active = roving !== undefined && Platform.OS === 'web';
  const frameProps = useMemo<FrameProps>(
    () =>
      ({
        ref,
        tabIndex,
        onFocus: handleFocus,
        onBlur: handleBlur,
        onKeyDown: handleKeyDown,
      }),
    [ref, tabIndex, handleFocus, handleBlur, handleKeyDown],
  );
  if (!active) return null;
  const ring =
    focusRingColor === undefined
      ? null
      : happierFocusRingStyle({
          visible: ringVisible,
          color: focusRingColor,
          placement: 'inset',
        });
  return { frameProps, frameStyle: ring ?? HAPPIER_FOCUS_RING_DELEGATED_STYLE };
}
