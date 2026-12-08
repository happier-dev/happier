import * as React from 'react';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useMachineFields } from '@/sync/store/hooks';
import { useMachineUpdates, type UseMachineUpdatesInput } from './useMachineUpdates';

const SECURITY_OBSERVATION_FIELDS = [
  { section: 'daemonState', field: 'adminAccess' },
  { section: 'metadata', field: 'adminAccess' },
  { section: 'daemonState', field: 'agentIsolation' },
  { section: 'metadata', field: 'agentIsolation' },
  { section: 'daemonState', field: 'reachability' },
] as const;

export function useMachineSecurityObservation(input: UseMachineUpdatesInput) {
  const presented = useLayoutPresentationActive();
  const enabled = input.enabled && presented;
  const updates = useMachineUpdates({ ...input, enabled }, true);
  const { projection, failure, publishedUpdates, refresh } = updates;
  const options = { serverId: input.serverId, enabled: enabled && input.reachable === true };
  const [admin, adminMeta, isolation, isolationPolicy, reachability] = useMachineFields(
    input.machineId,
    SECURITY_OBSERVATION_FIELDS,
    options,
  );
  const adminMode = adminMeta?.mode;
  const last = React.useRef<Readonly<{ refresh: typeof refresh; facts: readonly unknown[] }> | null>(null);
  React.useEffect(() => {
    const before = last.current;
    const facts = [publishedUpdates, admin, adminMode, isolation, isolationPolicy, reachability];
    last.current = { refresh, facts };
    if (!options.enabled || before?.refresh !== refresh) return;
    const updatesChanged = publishedUpdates !== before.facts[0];
    const otherFactChanged = facts.slice(1).some((fact, index) => fact !== before.facts[index + 1]);
    if (!updatesChanged && !otherFactChanged) return;
    // The initial/open inspect publishes its own updates observation back to the store.
    // Do not fire a second settled inspect RPC when the echoed updates match the active projection.
    if (!otherFactChanged && updatesChanged && projection?.updates !== undefined
      && sameStrictJsonValue(publishedUpdates, projection.updates)) {
      return;
    }
    void refresh('settled');
  }, [admin, adminMode, isolation, isolationPolicy, options.enabled, projection?.updates, publishedUpdates, reachability, refresh]);
  const status: 'offline' | 'ready' | 'failed' | 'unsupported' | 'reading' = input.reachable === false ? 'offline'
    : projection ? 'ready'
    : failure ? 'failed'
    : updates.read.kind === 'settled' ? 'unsupported' : 'reading';
  return { projection, updates, status, failure, refresh };
}
