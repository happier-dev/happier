import { useMemo } from 'react';
import { presentMachineAuthorityV1, type MachineAuthorityInputV1 } from '@happier-dev/protocol/machines/machineAuthorityV1';
import { useMachineFields } from '@/sync/store/hooks';

export type UseMachineAuthorityInput = Omit<MachineAuthorityInputV1, 'observation' | 'isolation' | 'desiredAdminAccess' | 'platform' | 'isolationPolicy' | 'serviceManaged'> & Readonly<{
  machineId: string;
  serverId?: string | null;
  enabled?: boolean;
}>;

const AUTHORITY_FIELDS = [
  { section: 'daemonState', field: 'adminAccess' },
  { section: 'daemonState', field: 'agentIsolation' },
  { section: 'metadata', field: 'adminAccess' },
  { section: 'metadata', field: 'platform' },
  { section: 'metadata', field: 'agentIsolation' },
  { section: 'daemonState', field: 'serviceManaged' },
] as const;

/** Mount for a visible consumer. The existing Action/demand owner supplies freshness; this hook never probes. */
export function useMachineAuthority(input: UseMachineAuthorityInput) {
  const options = { enabled: input.enabled, serverId: input.serverId };
  const [observation, isolation, desiredAdminAccess, platform, isolationPolicy, serviceManaged] = useMachineFields(
    input.machineId,
    AUTHORITY_FIELDS,
    options,
  );
  const { freshness, sharedMachine, engine } = input;
  return useMemo(() => {
    const presentation = presentMachineAuthorityV1({ freshness, sharedMachine, engine,
      observation, isolation, desiredAdminAccess, platform, isolationPolicy, serviceManaged });
    // Keep the raw observation for facts the presentation doesn't carry (daemon user, typed reason).
    return { ...presentation, observation: observation ?? null };
  }, [freshness, sharedMachine, engine, observation, isolation, desiredAdminAccess, platform, isolationPolicy, serviceManaged]);
}
