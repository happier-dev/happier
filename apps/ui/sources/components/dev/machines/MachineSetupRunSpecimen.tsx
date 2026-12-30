import * as React from 'react';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';

import { useAppShellPluginUiDeclarationProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { projectMachineSetupStepChecklist, type MachineSetupOutputAttachment } from '@/components/inbox/actionOperations/actionOperationDetailPresentation';
import { MachineSetupRunRegion } from '@/components/machines/setup/MachineSetupRunRegion';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import type { ActionOperationProjection } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { usePluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';

export type MachineSetupRunSpecimenState =
  | 'running'
  | 'needs-you'
  | 'stopped'
  | 'done';

const OPERATION = 'machine-setup-run-specimen';
const SERVER = 'dev-specimen:machine-setup-run';
const MACHINE = 'specimen-devbox';
const label = (fallback: string) => ({ key: `specimen.${fallback}`, fallback });

/** The lab's Acme dev box run: Redis done, Postgres in progress (or waiting, or failed), the kept 1Password CLI last. */
function stepsFor(state: MachineSetupRunSpecimenState): NonNullable<MachineSetupOutputAttachment['steps']> {
  const postgres =
    state === 'done' ? 'succeeded' : state === 'stopped' ? 'failed' : 'running';
  return [
    {
      planIndex: 0,
      stepId: 'redis',
      label: label('Redis 7'),
      state: 'succeeded',
    },
    {
      planIndex: 0,
      stepId: 'postgres',
      label: label('Postgres 16 → 17'),
      state: postgres,
      ...(state === 'stopped'
        ? { failureCause: 'foreign_effect_conflict' }
        : {}),
    },
    {
      planIndex: 1,
      stepId: 'onepassword',
      label: label('Leave 1Password CLI installed'),
      state: state === 'done' ? 'succeeded' : 'pending',
    },
  ];
}

function setupRunFor(state: MachineSetupRunSpecimenState) {
  const now = Date.now();
  const terminal = state === 'stopped' || state === 'done';
  const attachment: MachineSetupOutputAttachment = {
    kind: 'machineSetup',
    serverId: SERVER,
    machineId: MACHINE,
    preset: { id: 'acme-dev-box', revision: 7, name: 'Acme dev box' },
    steps: stepsFor(state),
    ...(state === 'needs-you' ? {
      setupTask: {
        id: 'specimen-task',
        taskKind: 'machine.setup.apply.v1',
        prompt: { kind: 'sudo.password', adminUsername: 'devbox' },
      },
    } : {}),
  };
  const snapshot: ActionOperationSnapshotV1 = {
    version: 1,
    operationId: OPERATION,
    revision: 1,
    actionId: MACHINE_SETUP_APPLY_ACTION_ID_V1,
    state: state === 'stopped' ? 'failed' : state === 'done' ? 'succeeded' : 'running',
    scope: { accountId: 'specimen-account', machineId: MACHINE },
    title: 'Apply Acme dev box',
    createdAt: now - 95_000,
    startedAt: now - 94_000,
    cancellation: terminal ? 'unsupported' : 'supported',
    ...(terminal ? { settledAt: now - 2_000 } : {}),
    ...(state === 'stopped' ? {
      error: { errorCode: 'machine_setup_setup_failed', error: 'machine_setup_setup_failed' },
    } : {}),
    domainRef: attachment,
  };
  const operation: ActionOperationProjection = {
    serverId: SERVER, snapshot, observation: 'available', isUnavailableProjection: false,
  };
  return { operation, attachment };
}

/** Dev-only: the same run region as the Machine Setup tab, fed by its local scene. */
export function MachineSetupRunSpecimen(props: Readonly<{ state: MachineSetupRunSpecimenState }>) {
  const { state } = props;
  const projection = useAppShellPluginUiDeclarationProjection();
  const localize = usePluginLocalizedTextResolver({ projection });
  const { operation, attachment } = React.useMemo(() => setupRunFor(state), [state]);
  const steps = React.useMemo(
    () => projectMachineSetupStepChecklist(attachment, (value) => localize('', value), null, operation.observation),
    [attachment, localize, operation.observation],
  );
  if (!steps) return null;
  return (
    <ItemList>
      <PageHeader title="Machine Setup run" description={`Specimen · ${state}`} />
      <MachineSetupRunRegion
        serverId={SERVER}
        operation={operation}
        progressOperation={operation}
        steps={steps}
        machineName="devbox"
        onRetry={() => undefined}
      />
    </ItemList>
  );
}
