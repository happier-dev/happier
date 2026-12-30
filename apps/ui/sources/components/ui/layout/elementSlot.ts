import * as React from 'react';

/**
 * A place elsewhere on the page that one part of the page fills. The part keeps its state and draws the element; only
 * the place reads it, so publishing on each of the part's renders re-renders the place alone, never the page around both.
 */
export type ElementSlot = Readonly<{
  get(): React.ReactNode;
  set(node: React.ReactNode): void;
  subscribe(listener: () => void): () => void;
}>;

export function createElementSlot(): ElementSlot {
  let current: React.ReactNode = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (node) => {
      if (Object.is(node, current)) return;
      current = node;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Fills the slot with `node` for as long as this part is mounted. */
export function useFillElementSlot(slot: ElementSlot | null, node: React.ReactNode): void {
  React.useLayoutEffect(() => {
    slot?.set(node);
  });
  React.useLayoutEffect(() => () => slot?.set(null), [slot]);
}

export function useElementSlot(slot: ElementSlot): React.ReactNode {
  return React.useSyncExternalStore(slot.subscribe, slot.get, slot.get);
}
