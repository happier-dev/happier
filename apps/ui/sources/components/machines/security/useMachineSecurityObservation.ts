import * as React from 'react';
import { useMachineField } from '@/sync/store/hooks';
import { useMachineUpdates, type UseMachineUpdatesInput } from './useMachineUpdates';

export function useMachineSecurityObservation(input: UseMachineUpdatesInput) {
  const updates = useMachineUpdates(input, true);
  const { projection, failure, publishedUpdates, refresh } = updates;
  const options = { serverId: input.serverId, enabled: input.enabled && input.reachable === true };
  const admin = useMachineField(input.machineId, 'daemonState', 'adminAccess', options);
  const adminMode = useMachineField(input.machineId, 'metadata', 'adminAccess', options)?.mode;
  const isolation = useMachineField(input.machineId, 'daemonState', 'agentIsolation', options);
  const isolationPolicy = useMachineField(input.machineId, 'metadata', 'agentIsolation', options);
  const reachability = useMachineField(input.machineId, 'daemonState', 'reachability', options);
  const last = React.useRef<Readonly<{ refresh: typeof refresh; facts: readonly unknown[] }> | null>(null);
  React.useEffect(() => {
    const before = last.current;
    const facts = [publishedUpdates, admin, adminMode, isolation, isolationPolicy, reachability];
    last.current = { refresh, facts };
    // The initial/open demand already owns its native read. Later owner publications only project settled evidence.
    if (options.enabled && before?.refresh === refresh && facts.some((fact, index) => fact !== before.facts[index])) {
      void refresh('settled');
    }
  }, [admin, adminMode, isolation, isolationPolicy, options.enabled, publishedUpdates, reachability, refresh]);
  const status = input.reachable === false ? 'offline'
    : projection ? 'ready'
    : failure ? 'failed'
    : updates.read.kind === 'settled' ? 'unsupported' : 'reading';
  return { projection, updates, status, failure, refresh };
}
