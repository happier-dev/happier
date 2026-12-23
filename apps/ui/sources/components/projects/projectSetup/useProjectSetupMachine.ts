import { useShallow } from 'zustand/react/shallow';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useServerScopedMachine } from '@/sync/store/hooks';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';
import { presentMachineAuthorityV1 } from '@happier-dev/protocol/machines/machineAuthorityV1';
import { describeMachineShareTrust } from '@/components/sharing/machines/machineShareTrust';

type ProjectSetupMachineFacts = Readonly<{
  machineName: string;
  sharedRunAs: string | null;
  sharedTrustDetail: string | null;
}>;

function projectSetupMachineFacts(machine: Machine | null, fallbackMachineId: string): ProjectSetupMachineFacts {
  const machineName = machine ? getMachineSentenceName(machine) : fallbackMachineId;
  const isolation = machine?.daemonState?.agentIsolation;
  const { placement } = presentMachineAuthorityV1({
    platform: machine?.metadata?.platform,
    isolationPolicy: machine?.metadata?.agentIsolation,
    isolation,
  }).separateUsers;
  return {
    machineName,
    sharedRunAs: machine?.isShared
      ? placement === 'daemon' ? machine.metadata?.username ?? null
        : placement === 'sharedAgent' && isolation?.kind === 'effective' ? isolation.agentUser : null
      : null,
    sharedTrustDetail: machine?.isShared ? describeMachineShareTrust(placement, true, machineName).detail : null,
  };
}

/** The Machine a setup review runs on, as the review names it; a teammate's shared Machine also names its OS user. */
export function useProjectSetupMachine(serverId: string | null, machineId: string | null): ProjectSetupMachineFacts {
  const normalizedMachineId = machineId ?? '';
  return useServerScopedMachine(
    serverId,
    normalizedMachineId,
    useShallow((machine: Machine | null) => projectSetupMachineFacts(machine, normalizedMachineId)),
  );
}
