import * as React from 'react';

import { useMachinePagePresenceOnline } from '@/components/machines/page/machinePagePresence';
import type { MachinePageTabBodyProps } from '@/components/machines/page/machinePageTabQuery';
import {
  machineScheduledStore,
  type MachineScheduledKey,
  type MachineScheduledState,
} from '@/sync/domains/machines/scheduled/machineScheduledStore';
import { useMachineDaemonReadTarget } from '@/sync/domains/machines/useMachineDaemonReadTarget';
import { useServerScopedMachine } from '@/sync/store/hooks';

import { MachineScheduledList } from './MachineScheduledList';

/** The visible row demand per step: the page chooses it (no daemon ceiling); Show more asks for the next step. */
const PAGE_ROWS = 40;
const LOADING: MachineScheduledState = Object.freeze({
  status: 'loading',
  snapshot: null,
});
const NO_SUBSCRIPTION = () => () => {};

/**
 * Machine → Scheduled: the Scheduled store's read for this Machine (machines.scheduled.list/watch), demanded only
 * while the tab is presented; file events push cron/launchd changes, Read again re-reads on demand. No polling.
 * The schedules are the computer owner's own: on somebody else's computer the section isn't there and nothing is read.
 */
export function MachineScheduledTab(props: MachinePageTabBodyProps) {
  const online = useMachinePagePresenceOnline(props.online);
  const { key: { serverId }, accountBinding: binding, enabled, presenceOffline, retry } = useMachineDaemonReadTarget({
    serverId: props.serverId,
    machineId: props.machineId,
    online,
    observeDaemonStateVersion: false,
  });
  const shared = useServerScopedMachine(props.serverId, props.machineId, machine => machine?.isShared === true);
  const [pageSize, setPageSize] = React.useState(PAGE_ROWS);
  const key = React.useMemo<MachineScheduledKey | null>(
    () =>
      binding && serverId && !shared
        ? {
            serverId,
            machineId: props.machineId,
            pageSize,
            accountId: binding.accountId,
            credentialKey: binding.credentialKey,
          }
        : null,
    [binding, pageSize, props.machineId, serverId, shared],
  );
  const observe = React.useMemo(
    () =>
      key
        ? (listener: () => void) => machineScheduledStore.observe(key, listener)
        : NO_SUBSCRIPTION,
    [key],
  );
  const state = React.useSyncExternalStore(observe, () =>
    key ? machineScheduledStore.getState(key) : LOADING,
  );
  React.useEffect(() => {
    if (!key || !enabled) return;
    return machineScheduledStore.subscribe(key, () => {});
  }, [enabled, key]);
  const refresh = React.useCallback(() => {
    if (key && enabled) void machineScheduledStore.refresh(key);
    else retry();
  }, [enabled, key, retry]);
  const more = React.useCallback(() => {
    if (enabled) setPageSize((rows) => rows + PAGE_ROWS);
  }, [enabled]);
  if (shared) return null;
  return (
    <MachineScheduledList
      machineName={props.machineName}
      state={state}
      offline={presenceOffline}
      onRefresh={refresh}
      onMore={more}
    />
  );
}
