import * as React from 'react';
import { getStorage } from '@/sync/domains/state/storageStore';
import { readMachineField, type MachineFieldContent } from './machineFieldRead';
import { subscribeMachineFields } from './machineFieldSubscription';

const EMPTY_PAGE: readonly never[] = Object.freeze([]);
const readEmptyPage = () => EMPTY_PAGE;
const noSubscription = () => () => {};

/** Caller supplies its visible page; no inventory walk or per-row subscription. */
export function useMachineFieldPage<Section extends keyof MachineFieldContent, Field extends keyof MachineFieldContent[Section]>(
  machineIds: readonly string[], section: Section, field: Field,
  options: Readonly<{ serverId: string; enabled: boolean }>,
): readonly (MachineFieldContent[Section][Field] | null)[] {
  const store = getStorage();
  const ids = React.useMemo(() => machineIds.map(id => id.trim()), [machineIds]);
  const serverId = options.serverId.trim();
  const enabled = options.enabled;
  const { getSnapshot, subscribe } = React.useMemo(() => {
    if (!enabled) return { getSnapshot: readEmptyPage, subscribe: noSubscription };
    let current: readonly (MachineFieldContent[Section][Field] | null)[] = EMPTY_PAGE;
    const refresh = () => {
      const state = store.getState();
      const next = ids.map(id => readMachineField(state, id, section, field, serverId));
      if (next.length === current.length && next.every((value, index) => value === current[index])) return false;
      current = next;
      return true;
    };
    refresh();
    return {
      getSnapshot: () => current,
      subscribe(listener: () => void) {
        const publish = () => { if (refresh()) listener(); };
        const unsubscribe = subscribeMachineFields(store, {
          machineIds: ids, serverId, fields: [{ section, field }],
        }, publish);
        // Catch a write between reading the initial snapshot and binding its keyed paths.
        publish();
        return unsubscribe;
      },
    };
  }, [store, ids, section, field, serverId, enabled]);
  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
