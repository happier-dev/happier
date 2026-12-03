import * as React from 'react';

import type { MachineReachV1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';

import { machineReachForKind, MachineReachSection } from '@/components/machines/policy/MachineReachSection';
import { useMachineAuthority } from '@/components/machines/security/useMachineAuthority';
import { useSettingActionWriter } from '@/components/settings/catalog/useSettingActionWriter';
import { normalizeSessionAgentSpawnPolicy } from '@/components/settings/actions/SessionAgentSpawnPolicyControls';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import {
  SegmentedChoiceItem,
  type SegmentedChoiceOption,
} from '@/components/ui/lists/SegmentedChoiceItem';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { useSetting } from '@/sync/store/settingsReadHooks';
import { t } from '@/text';

type MachineReachChoice = 'default' | 'this_machine' | 'machines' | 'any';

const REACH_BY_MACHINE = {
  anchor: 'actions.createSession.machineReachByMachineId',
} as const;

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

/**
 * Machine → Security "Where its agents can start work": the Account's agent-start rule for agents running on this
 * Machine. It is my Account's preference keyed by this calling Machine (absent = the Account rule), so it reads the
 * same for me on a shared Machine and never limits what I do myself. Agents that share the daemon's user could read its
 * credential and work around the rule, so a restricted rule recommends separate users where they can be turned on.
 */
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
    return inScope ? <MachineAgentReachSectionBody {...props} /> : null;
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
  const rawPolicy = useSetting('sessionAgentSpawnPolicyV1');
  const policy = React.useMemo(
    () => normalizeSessionAgentSpawnPolicy(rawPolicy),
    [rawPolicy],
  );
  const byMachine = policy.machineReachByMachineId;
  const own = byMachine[machineId];
  const choice = readChoice(own);
  const effective = own ?? policy.machineReach;
  const writeSetting = useSettingActionWriter({ serverId: props.serverId });
  const authority = useMachineAuthority({
    machineId,
    serverId: props.serverId,
    sharedMachine: props.shared,
  });
  const isolationCanTurnOn =
    authority.separateUsers.availability.kind === 'can_turn_on' ||
    authority.separateUsers.availability.kind === 'repairable';

  const writeOwn = React.useCallback(
    (next: MachineReachV1 | null) => {
      const { [machineId]: _previous, ...others } = byMachine;
      void writeSetting(
        REACH_BY_MACHINE,
        next ? { ...others, [machineId]: next } : others,
      );
    },
    [byMachine, machineId, writeSetting],
  );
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
        description: describeInherited(policy.machineReach),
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
      // An unrestricted rule for this Machine is only shown when one is stored (another device or an agent set it).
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
    [choice, machineName, policy.machineReach],
  );

  const testID = 'machine-security-agent-reach';
  return (
    <MachineReachSection
      testID={testID}
      title={t('settingsActions.spawnPolicy.machineReach.machine.title')}
      description={t(
        'settingsActions.spawnPolicy.machineReach.machine.description',
        { machine: machineName },
      )}
      machineIds={own?.kind === 'machines' ? own.machineIds : null}
      onChangeMachineIds={handleMachines}
      choice={
        <SegmentedChoiceItem
          testID={`${testID}:row`}
          testIDPrefix={`${testID}:choice`}
          title={t('settingsActions.spawnPolicy.machineReach.machine.rowTitle')}
          options={options}
          value={choice}
          valueSource={choice === 'default' ? 'inherited' : 'set'}
          onChange={handleChoice}
        />
      }
      notice={
        effective.kind !== 'any' && isolationCanTurnOn && props.canManage ? (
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
