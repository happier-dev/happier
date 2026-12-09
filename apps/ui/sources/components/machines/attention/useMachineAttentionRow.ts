import * as React from 'react';

import type { MachineAttentionEntry } from './collectMachineAttention';

function createMachineAttentionRowReader(initial: ReadonlyMap<string, MachineAttentionEntry>) {
  let current = initial;
  const listeners = new Map<string, () => void>();
  return {
    get: (key: string) => current.get(key) ?? null,
    subscribe(key: string, listener: () => void) {
      listeners.set(key, listener);
      return () => { if (listeners.get(key) === listener) listeners.delete(key); };
    },
    update(next: typeof initial) {
      if (current === next) return;
      const previous = current;
      current = next;
      for (const [key, listener] of listeners) {
        if (previous.get(key) !== next.get(key)) listener();
      }
    },
  };
}

export type MachineAttentionRowReader = ReturnType<typeof createMachineAttentionRowReader>;

export function useMachineAttentionRowReader(entries: ReadonlyMap<string, MachineAttentionEntry>) {
  const [reader] = React.useState(() => createMachineAttentionRowReader(entries));
  React.useLayoutEffect(() => reader.update(entries), [entries, reader]);
  return reader;
}

export function useMachineAttentionRow(reader: MachineAttentionRowReader, key: string) {
  const subscribe = React.useCallback((listener: () => void) => reader.subscribe(key, listener), [reader, key]);
  const get = React.useCallback(() => reader.get(key), [reader, key]);
  return React.useSyncExternalStore(subscribe, get, get);
}
