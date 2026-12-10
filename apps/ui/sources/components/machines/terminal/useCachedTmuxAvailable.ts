import * as React from 'react';

import { resolveTmuxAvailable } from '@/capabilities/tmuxAvailability';
import {
  getLatestMachineCapabilityCacheState,
  subscribeLatestMachineCapabilityCacheState,
} from '@/hooks/server/useMachineCapabilitiesCache';

/**
 * Whether the machine reported tmux, as the Terminal page last read it; `null` until that page (or any other reader of
 * `tool.tmux`) has asked. This only observes the shared capability answer and never asks the machine: the Terminal
 * page owns the read, and Settings shows its fact without a probe of its own.
 */
export function useCachedTmuxAvailable(machineId: string, serverId: string): boolean | null {
  const subscribe = React.useCallback(
    (listener: () => void) => subscribeLatestMachineCapabilityCacheState(machineId, serverId, 'tool.tmux', listener),
    [machineId, serverId],
  );
  const read = React.useCallback(() => {
    const state = getLatestMachineCapabilityCacheState(machineId, serverId, 'tool.tmux');
    const snapshot = state && 'snapshot' in state ? state.snapshot : undefined;
    return resolveTmuxAvailable(snapshot?.response);
  }, [machineId, serverId]);
  return React.useSyncExternalStore(subscribe, read, read);
}
