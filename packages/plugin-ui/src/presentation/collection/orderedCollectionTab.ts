import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Platform, type View } from 'react-native';

import { recoverWebFocusAfterBlur, retainUserFocusMoveTracker } from '../interaction/webFocusRecovery.js';
import { listWebFocusableElements } from '../interaction/webFocusableElements.js';
import { useHappierCollectionRowFocus } from './rowFocus.js';

/** The browser owns Tab within mounted rows. Bridge only a gap in its mounted traversal order. */
export function useOrderedCollectionTab(options: Readonly<{
  active: boolean;
  root: RefObject<View | null>;
  index: ReadonlyMap<string, number>;
  keyAt(at: number): string | undefined;
  reveal(key: string): void;
}>) {
  const { active, root } = options;
  const latest = useRef(options);
  latest.current = options;
  const rowFocus = useHappierCollectionRowFocus();
  const [focused, setFocused] = useState<string | null>(null);
  const [requested, setRequested] = useState<string | null>(null);
  const backward = useRef(false);

  useLayoutEffect(() => {
    const node: unknown = root.current;
    if (!active || Platform.OS !== 'web' || typeof HTMLElement === 'undefined' || !(node instanceof HTMLElement)) return;
    const releaseFocusTracker = retainUserFocusMoveTracker();
    const rowOf = (element: EventTarget | null) => element instanceof Element
      ? element.closest<HTMLElement>('[data-collection-row]') : null;
    const onFocus = (event: FocusEvent) => {
      setFocused(rowOf(event.target)?.dataset.collectionRow ?? null);
    };
    const onBlur = (event: FocusEvent) => {
      const successor = event.relatedTarget;
      if (successor instanceof Node && node.contains(successor)) return;
      const target = event.target;
      const row = rowOf(target);
      if ((successor === null || successor === document.body) && row !== null
        && (target instanceof HTMLElement || target instanceof SVGElement)
        && recoverWebFocusAfterBlur(() => {
          if (node.contains(target) && rowOf(target) === row) {
            return { focus: () => target.focus({ preventScroll: true }) };
          }
          return undefined;
        }, () => {
          if (!node.contains(document.activeElement)) setFocused(null);
        })) return;
      setFocused(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const row = rowOf(event.target);
      const key = row?.dataset.collectionRow;
      if (row === null || key === undefined) return;
      const { index, keyAt, reveal } = latest.current;
      const from = index.get(key);
      if (from === undefined) return;
      const next = keyAt(from + (event.shiftKey ? -1 : 1));
      if (next === undefined) return;
      const sibling = (element: Element) => event.shiftKey ? element.previousElementSibling : element.nextElementSibling;
      let adjacent = sibling(row);
      while (adjacent instanceof HTMLElement && adjacent.hasAttribute('data-collection-heading')) adjacent = sibling(adjacent);
      if (adjacent instanceof HTMLElement && adjacent.dataset.collectionRow === next) return;
      const controls = listWebFocusableElements(row);
      if (event.target !== controls[event.shiftKey ? 0 : controls.length - 1]) return;
      event.preventDefault();
      backward.current = event.shiftKey;
      rowFocus.request(next, () => {
        setRequested(next);
        reveal(next);
      });
    };
    node.addEventListener('focusin', onFocus);
    node.addEventListener('focusout', onBlur);
    node.addEventListener('keydown', onKey);
    return () => {
      node.removeEventListener('focusin', onFocus);
      node.removeEventListener('focusout', onBlur);
      node.removeEventListener('keydown', onKey);
      rowFocus.abandon();
      releaseFocusTracker?.();
    };
  }, [active, root, rowFocus]);

  useLayoutEffect(() => {
    if (!active || requested === null) return;
    const node: unknown = root.current;
    if (node instanceof HTMLElement && rowFocus.requestedKey() === requested) {
      const target = Array.from(node.children).find(child =>
        child instanceof HTMLElement && child.dataset.collectionRow === requested);
      if (target instanceof HTMLElement) {
        const controls = listWebFocusableElements(target);
        rowFocus.register(requested, { focus: () => controls[backward.current ? controls.length - 1 : 0]?.focus() });
        rowFocus.register(requested, null);
      } else {
        rowFocus.abandon();
      }
    }
    setRequested(null);
  }, [active, requested, root, rowFocus]);

  return { focused, requested };
}
