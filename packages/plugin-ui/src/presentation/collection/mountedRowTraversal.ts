import { createContext, useContext, useMemo } from 'react';
import { I18nManager, Platform } from 'react-native';

import { useOptionalHappierUiLocalization } from '../../environment/context.js';
import type { HappierFocusable } from '../portableTypes.js';
import { resolveHappierRovingSelection, resolveHappierRovingTabStop, type HappierRovingCollectionItem } from './semantics.js';

type MountedRowTraversal = ReturnType<typeof createMountedRowTraversal>;

export const MountedRowTraversalContext = createContext<MountedRowTraversal | null>(null);

/** Adapts the shared roving rules to compound rows that mount in their own groups. */
function createMountedRowTraversal(rtl: boolean) {
  const targets = new Map<HTMLElement, boolean>();
  let focused: HTMLElement | null = null;
  let tabStop: HTMLElement | null = null;
  let queued = false;

  const orderedTargets = () => [...targets.keys()].sort((left, right) =>
    left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  const setTabStop = (next: HTMLElement | null) => {
    if (tabStop && tabStop !== next) tabStop.tabIndex = -1;
    if (next) next.tabIndex = 0;
    tabStop = next;
  };
  const scheduleTabStop = () => {
    if (queued) return;
    queued = true;
    // Reconcile once after this commit's row refs have attached, including nested groups.
    queueMicrotask(() => {
      queued = false;
      if (focused && targets.has(focused)) return;
      focused = null;
      const rows = orderedTargets();
      const index = resolveHappierRovingTabStop({ entries: rows.map(() => ({ disabled: false })),
        selectedIndex: rows.findIndex(row => targets.get(row) === true) });
      setTabStop(index === null ? null : rows[index]!);
    });
  };

  return {
    row(selected: boolean): HappierRovingCollectionItem {
      let node: HTMLElement | null = null;
      return {
        // The compound owner sets the single web tab stop after refs attach.
        isTabStop: false,
        register(target: HappierFocusable | null) {
          if (node) targets.delete(node);
          node = target instanceof HTMLElement ? target : null;
          if (node) targets.set(node, selected);
          scheduleTabStop();
        },
        onFocus() {
          if (!node) return;
          focused = node;
          setTabStop(node);
        },
        onKeyDown(key, event) {
          const keyboard = event as KeyboardEvent;
          if (!node || keyboard.altKey || keyboard.ctrlKey || keyboard.metaKey || keyboard.shiftKey ||
            keyboard.target !== keyboard.currentTarget || key === ' ' || key === 'Spacebar') return false;
          const rows = orderedTargets();
          const next = resolveHappierRovingSelection({ entries: rows.map(() => ({ disabled: false })),
            currentIndex: rows.indexOf(node), key, rtl });
          if (next === null) return false;
          rows[next]?.focus();
          return true;
        },
      };
    },
  };
}

export function useMountedRowTraversal(): MountedRowTraversal | null {
  const localization = useOptionalHappierUiLocalization();
  const rtl = localization?.direction === 'rtl' || (!localization && I18nManager.isRTL);
  return useMemo(() => Platform.OS === 'web' ? createMountedRowTraversal(rtl) : null, [rtl]);
}

export function useMountedRowTraversalItem(selected: boolean): HappierRovingCollectionItem | undefined {
  const traversal = useContext(MountedRowTraversalContext);
  return useMemo(() => traversal?.row(selected), [selected, traversal]);
}
