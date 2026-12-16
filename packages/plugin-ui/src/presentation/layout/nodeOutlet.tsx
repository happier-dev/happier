import { useSyncExternalStore, type ReactNode } from 'react';

/**
 * One node that one owner draws and another place shows: the owner `set`s what it would draw, after each of its
 * commits, and only the place that shows it (`HappierNodeOutletView`) re-renders. Used where the drawing owner and
 * the showing place are in different subtrees: Collection's toolbar lends its page actions to the title line and its
 * status to the footer line; Deploy an app's platform editor shows its rows in the chosen Where row.
 */
export type HappierNodeOutlet = Readonly<{
  set: (node: ReactNode) => void;
  subscribe: (listener: () => void) => () => void;
  read: () => ReactNode;
}>;

export function createHappierNodeOutlet(): HappierNodeOutlet {
  let current: ReactNode = null;
  const listeners = new Set<() => void>();
  return {
    set: (node) => {
      if (node === current) return;
      current = node;
      for (const listener of [...listeners]) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    read: () => current,
  };
}

/** Shows what the outlet holds, optionally through `render`. */
export function HappierNodeOutletView(props: Readonly<{ outlet: HappierNodeOutlet; render?: (content: ReactNode) => ReactNode }>): ReactNode {
  const content = useSyncExternalStore(props.outlet.subscribe, props.outlet.read, props.outlet.read);
  return props.render === undefined ? content : props.render(content);
}
