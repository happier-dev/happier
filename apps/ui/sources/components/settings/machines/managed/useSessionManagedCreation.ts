import * as React from 'react';

import type { ActionOperationSessionAddress } from '@/sync/domains/actionOperations/qualifiedActionOperation';
import { useSessionCreationActionOperation } from '@/sync/domains/actionOperations/useActionOperations';
import { useServerScopedMachine } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { getSessionMachineLabel } from '@/utils/sessions/machineDisplayNames';
import { t } from '@/text';

import { presentSessionManagedCreation } from './managedCreationProgressPresentation';

/** Both the composer and committed marker observe the destination's existing pushed operation. */
export function useSessionManagedCreation(
  address: ActionOperationSessionAddress,
  session: Session,
  phase: 'all' | 'settled' = 'all',
) {
  const operation = useSessionCreationActionOperation(address, phase);
  const metadata = readSessionOwnerMetadataView(session);
  const machineId = metadata?.machineId ?? '';
  const machineName = useServerScopedMachine(address.serverId ?? '', machineId,
    machine => machineId ? getSessionMachineLabel({ machineId, machine,
      session: { machineId, host: metadata?.host } }) : t('common.machine'));
  return React.useMemo(() => operation ? presentSessionManagedCreation(machineName, operation) : null,
    [machineName, operation]);
}
