import * as React from 'react';
import type {
  ProjectExecutionChoiceV1,
  WorkerDestinationV1,
  WorkspaceWorkerPreferenceV1,
} from '@happier-dev/protocol/workspaces/projectWorkerPreferencesV1';

import { useMachinePoolProjections } from '@/sync/engine/machines/useMachinePoolProjections';
import { useIsMachineListSettled, useServerScopedMachine } from '@/sync/store/hooks';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';

const MISSING_MACHINE = Symbol('missing_machine');

function selectMachineDisplayNameOrMissing(machine: Machine | null): string | null | typeof MISSING_MACHINE {
  if (!machine) return MISSING_MACHINE;
  return getMachineDisplayName(machine) ?? null;
}

export type WorkerDestinationLabel = Readonly<{
  /** The destination's own name (a Machine or a Pool), or null while it is not known. */
  name: string | null;
  /** The saved destination no longer resolves on a settled projection: explicit repair, no silent substitute. */
  missing: boolean;
}>;

/**
 * Formats the default destination summary for WorkspaceWorkerSettings per-script rows without
 * interpolating an empty string while loading or when the saved destination is missing.
 */
export function formatWorkerDefaultDestinationSummary(
  destination: WorkerDestinationV1 | undefined,
  label: WorkerDestinationLabel,
): string {
  if (!destination) return t('projectWorkers.primary');
  if (label.missing) return t('projectWorkers.destinationMissing');
  const resolvedName = label.name?.trim() ?? '';
  if (!resolvedName) return t('projectWorkers.loading');
  return destination.kind === 'pool'
    ? t(
        destination.selection === 'ask'
          ? 'projectWorkers.poolAsk'
          : 'projectWorkers.poolAutomatic',
        { pool: resolvedName },
      )
    : resolvedName;
}

/**
 * Formats the Scripts › Workers summary row subtitle without interpolating an empty string while
 * the pool/machine label is loading or when the saved destination is missing.
 */
export function formatWorkersScriptsRowSummary(
  preference: WorkspaceWorkerPreferenceV1 | null,
  label: WorkerDestinationLabel,
): string {
  if (!preference) return t('projectWorkers.loading');
  const destination = preference.destination;
  if (!preference.enabled || !destination) return t('projectWorkers.scriptsRowOff');
  if (label.missing) return t('projectWorkers.destinationMissing');
  const resolvedName = label.name?.trim() ?? '';
  if (!resolvedName) return t('projectWorkers.loading');
  return t('projectWorkers.scriptsRowOn', {
    destination: destination.kind === 'pool'
      ? t(
          destination.selection === 'ask'
            ? 'projectWorkers.scriptsRowAsk'
            : 'projectWorkers.scriptsRowAutomatic',
          { pool: resolvedName },
        )
      : resolvedName,
  });
}

/**
 * Names a saved or chosen Project execution choice from the canonical Machine and Pool projections.
 * The Home's inventory must settle before a saved Machine or Pool is reported missing.
 */
export function useWorkerDestinationLabel(
  serverId: string,
  choice: ProjectExecutionChoiceV1 | null,
  sourceMachineId: string | null,
): WorkerDestinationLabel {
  const destination = choice?.kind === 'workers' ? choice.destination : null;
  const machineId =
    choice?.kind === 'primary'
      ? (sourceMachineId ?? '')
      : destination?.kind === 'machine'
        ? destination.machineId
        : '';
  const machineNameOrMissing = useServerScopedMachine(serverId, machineId, selectMachineDisplayNameOrMissing);
  const machineInventoryReady = useIsMachineListSettled(destination?.kind === 'machine' ? serverId : null);
  const scopes = React.useMemo(
    () => (destination?.kind === 'pool' ? [{ serverId, machines: [] }] : []),
    [destination?.kind, serverId],
  );
  const projection = useMachinePoolProjections(scopes)[0];
  const poolId = destination?.kind === 'pool' ? destination.poolId : null;
  const poolName = poolId ? projection?.pools.find((view) => view.pool.id === poolId)?.pool.name ?? null : null;
  const projectionReady = projection?.ready === true;
  const choiceKind = choice?.kind ?? null;
  const destinationKind = destination?.kind ?? null;
  return React.useMemo((): WorkerDestinationLabel => {
    if (!choiceKind) return { name: null, missing: false };
    if (choiceKind === 'primary') {
      return {
        name: machineNameOrMissing !== MISSING_MACHINE
          ? (machineNameOrMissing ?? t('projectWorkers.primary'))
          : t('projectWorkers.primary'),
        missing: false,
      };
    }
    if (destinationKind === 'machine') {
      return machineNameOrMissing !== MISSING_MACHINE
        ? { name: machineNameOrMissing ?? machineId, missing: false }
        : { name: null, missing: machineInventoryReady };
    }
    if (poolName !== null) return { name: poolName, missing: false };
    return { name: null, missing: projectionReady };
  }, [choiceKind, destinationKind, machineId, machineInventoryReady, machineNameOrMissing, poolName, projectionReady]);
}
