import * as React from 'react';

import type { MachineReachV1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';

import { machineReachForKind, MachineReachSection } from '@/components/machines/policy/MachineReachSection';
import { useMachineDriveReach } from '@/components/machines/policy/useMachineDriveReach';
import { useMachineAuthority } from '@/components/machines/security/useMachineAuthority';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import {
  SegmentedChoiceItem,
  type SegmentedChoiceOption,
} from '@/components/ui/lists/SegmentedChoiceItem';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { t } from '@/text';

type MachineReachChoice = 'default' | 'this_machine' | 'machines' | 'any';

function readChoice(own: MachineReachV1 | undefined): MachineReachChoice {
  if (!own) return 'default';
  return own.kind === 'own_machine' ? 'this_machine' : own.kind;
}

function describeInherited(account: MachineReachV1): string {
  if (account.kind === 'any')
    return t(
      'settingsActions.spawnPolicy.machineReach.machine.descriptions.inheritAny',
    );
  if (account.kind === 'own_machine')
    return t(
      'settingsActions.spawnPolicy.machineReach.machine.descriptions.inheritOwnMachine',
    );
  return t(
    'settingsActions.spawnPolicy.machineReach.machine.descriptions.inheritMachines',
    { count: account.machineIds.length },
  );
}

export const MachineAgentReachSection = React.memo(
  function MachineAgentReachSection(
    props: Readonly<{
      serverId: string;
      machineId: string;
      machineName: string;
      shared: boolean;
      canManage: boolean;
      /** Opens Administrator power, where agents' separate users are turned on. */
      onOpenIsolation: () => void;
    }>,
  ) {
    const scope = useActiveServerAccountScope();
    const inScope =
      scope !== null &&
      areServerProfileIdentifiersEquivalent(scope.serverId, props.serverId);
    return inScope && props.canManage && !props.shared ? <MachineAgentReachSectionBody {...props} /> : null;
  },
);

function MachineAgentReachSectionBody(
  props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    shared: boolean;
    canManage: boolean;
    onOpenIsolation: () => void;
  }>,
) {
  const { machineId, machineName } = props;
  const reach = useMachineDriveReach(machineId);
  const own = reach.data?.override;
  const choice = readChoice(own ?? undefined);
  const accountDefault = reach.data?.accountDefault;
  const effective = reach.data?.rule;
  const writeOwn = reach.update;
  const authority = useMachineAuthority({
    machineId,
    serverId: props.serverId,
    sharedMachine: props.shared,
  });
  const isolationCanTurnOn =
    authority.separateUsers.availability.kind === 'can_turn_on' ||
    authority.separateUsers.availability.kind === 'repairable';

  const handleChoice = React.useCallback(
    (next: MachineReachChoice) => {
      if (next === choice) return;
      if (next === 'default') writeOwn(null);
      else if (next === 'this_machine')
        writeOwn(machineReachForKind('own_machine'));
      // A new list starts with this Machine, so its agents keep working here.
      else if (next === 'machines')
        writeOwn(machineReachForKind('machines', [machineId]));
      else writeOwn(machineReachForKind('any'));
    },
    [choice, machineId, writeOwn],
  );
  const handleMachines = React.useCallback(
    (machineIds: readonly string[]) => {
      writeOwn(machineReachForKind('machines', machineIds));
    },
    [writeOwn],
  );

  const options = React.useMemo(
    (): ReadonlyArray<SegmentedChoiceOption<MachineReachChoice>> => [
      {
        id: 'default',
        label: t(
          'settingsActions.spawnPolicy.machineReach.machine.options.default',
        ),
        description: accountDefault ? describeInherited(accountDefault) : undefined,
      },
      {
        id: 'this_machine',
        label: t(
          'settingsActions.spawnPolicy.machineReach.machine.options.thisMachine',
        ),
        description: t(
          'settingsActions.spawnPolicy.machineReach.machine.descriptions.thisMachine',
          { machine: machineName },
        ),
      },
      {
        id: 'machines',
        label: t(
          'settingsActions.spawnPolicy.machineReach.machine.options.machines',
        ),
        description: t(
          'settingsActions.spawnPolicy.machineReach.machine.descriptions.machines',
        ),
      },
      // Show an explicitly stored unrestricted rule so it can be replaced.
      ...(choice === 'any'
        ? [
            {
              id: 'any' as const,
              label: t('settingsActions.spawnPolicy.machineReach.options.any'),
              description: t(
                'settingsActions.spawnPolicy.machineReach.descriptions.any',
              ),
            },
          ]
        : []),
    ],
    [choice, machineName, accountDefault],
  );

  const testID = 'machine-security-agent-reach';
  if (!reach.data || reach.failed) return (
    <ItemGroup title={t('settingsActions.spawnPolicy.machineReach.machine.title')}>
      <Item
        title={t(reach.failed ? 'common.retry' : 'common.loading')}
        onPress={reach.failed ? reach.retry : undefined}
      />
    </ItemGroup>
  );
  return (
    <MachineReachSection
      testID={testID}
      title={t('settingsActions.spawnPolicy.machineReach.machine.title')}
      description={t(
        'settingsActions.spawnPolicy.machineReach.machine.description',
        { machine: machineName },
      )}
      machineIds={own?.kind === 'machines' ? own.machineIds : null}
      disabled={reach.busy}
      onChangeMachineIds={handleMachines}
      choice={
        <SegmentedChoiceItem
          testID={`${testID}:row`}
          testIDPrefix={`${testID}:choice`}
          title={t('settingsActions.spawnPolicy.machineReach.machine.rowTitle')}
          options={options}
          value={choice}
          valueSource={choice === 'default' ? 'inherited' : 'set'}
          disabled={reach.busy}
          onChange={handleChoice}
        />
      }
      notice={
        effective?.kind !== 'any' && isolationCanTurnOn ? (
          <SectionContentRow>
            <AttentionBanner
              testID={`${testID}:isolation`}
              placement="inline"
              tone="neutral"
              title={t(
                'settingsActions.spawnPolicy.machineReach.machine.isolationTitle',
              )}
              description={t(
                'settingsActions.spawnPolicy.machineReach.machine.isolationBody',
                { machine: machineName },
              )}
              action={{
                label: t(
                  'settingsActions.spawnPolicy.machineReach.machine.isolationAction',
                ),
                onPress: props.onOpenIsolation,
              }}
            />
          </SectionContentRow>
        ) : null
      }
    />
  );
}
