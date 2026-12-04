import * as React from 'react';

import { useMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import {
  MachineFactCells,
  type MachineFactCell,
} from '@/components/machines/MachineFactCells';
import { useHostMachineSandboxes } from '@/components/settings/machines/managed/useHostMachineSandboxes';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { useMachineIsolationPolicy } from '@/hooks/machine/useMachineIsolationPolicy';
import { readComputerUseSettingsForMachine } from '@happier-dev/protocol/computer/v1';
import { isMachineGuardOn } from '@/sync/domains/machines/guard/useMachineGuardView';
import { useMachineResourcesPolicy } from '@/sync/domains/machines/resources/useMachineResourcesPolicy';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useSettingsSelector } from '@/sync/store/hooks';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';

import { useMachineIsolationPresets } from '@/components/machines/security/isolation/useMachineIsolationSummary';
import { describeMachineIsolationTile } from '@/components/machines/security/isolation/machineIsolationSummary';
import { MACHINE_SUB_PAGE_TITLE_KEYS } from './machineSubPages';
import { describeMachineComputerUse } from './machineThisMachineSummaries';

/**
 * How it's set up (machine-surfaces-1204 b1): five facts that decide what work here can do, each read from its owner
 * and each opening its setting. Isolation says where sessions run in the isolation owner's words ("Directly", or the
 * sandbox's name); Computer control names the providers turned on, the default first; Guard is on or off; Agents
 * counts the ready ones and names one that needs a sign-in.
 */
export const MachineSetupTiles = React.memo(function MachineSetupTiles(
  props: Readonly<{
    serverId: string;
    machine: Machine;
    onOpenIsolation: () => void;
    onOpenSandboxes: () => void;
    onOpenComputer: () => void;
    onOpenGuard: () => void;
    onOpenAgents: () => void;
    onOpenSettings: () => void;
  }>,
) {
  const language = usePreferredLanguage();
  const machineId = props.machine.id;
  const { policy } = useMachineIsolationPolicy({
    serverId: props.serverId,
    machine: props.machine,
  });
  const presets = useMachineIsolationPresets(props.serverId, policy);
  const controller = React.useMemo(
    () =>
      props.machine.installationId
        ? { machineId, installationId: props.machine.installationId }
        : undefined,
    [machineId, props.machine.installationId],
  );
  const sandboxes = useHostMachineSandboxes({
    serverId: props.serverId,
    controller,
  });
  const computerUse = useSettingsSelector(
    (settings) => readComputerUseSettingsForMachine(settings, machineId),
    ['computerUseByMachineId'],
  );
  const guardPolicy =
    useMachineResourcesPolicy({ serverId: props.serverId, machineId }).policy
      ?.guard ?? null;
  const agents = useMachineAgents({
    serverId: props.serverId,
    machineId,
    load: false,
  });
  const cells = React.useMemo((): readonly MachineFactCell[] => {
    const isolation =
      policy && presets.settled
        ? describeMachineIsolationTile({
            policy,
            nameOf: (id) => presets.byEntry.get(id)?.name ?? null,
          })
        : null;
    const sandboxCount = sandboxes.sandboxes.filter(
      (sandbox) => !sandbox.archivedAt,
    ).length;
    const ready = agents.agents.filter(
      (agent) => agent.state === 'ready' || agent.state === 'updateAvailable',
    );
    const signedOut =
      agents.agents.find((agent) => agent.state === 'needsSignIn') ?? null;
    return [
      {
        key: 'isolation',
        testID: 'machine-setup-tile-isolation',
        icon: 'cube',
        label: t('machineDetailPage.isolation.title'),
        value: isolation ?? ' ',
        onPress: props.onOpenIsolation,
      },
      {
        key: 'sandboxes',
        testID: 'machine-setup-tile-sandboxes',
        icon: 'stack',
        label: t('machineDetailPage.isolation.host.tab'),
        value: sandboxes.firstAnswerPending
          ? ' '
          : sandboxCount === 0
            ? t('machineDetailPage.setupTiles.noSandboxes')
            : t('machineDetailPage.setupTiles.sandboxesHere', {
                count: sandboxCount,
              }),
        onPress: props.onOpenSandboxes,
      },
      {
        key: 'computer',
        testID: 'machine-setup-tile-computer',
        icon: 'cursor',
        label: t(MACHINE_SUB_PAGE_TITLE_KEYS.computer),
        value: describeMachineComputerUse(computerUse),
        onPress: props.onOpenComputer,
      },
      {
        key: 'guard',
        testID: 'machine-setup-tile-guard',
        icon: 'shield',
        label: t('machineGuard.tab'),
        value:
          guardPolicy === null
            ? ' '
            : isMachineGuardOn(guardPolicy)
              ? t('machineGuard.on')
              : t('machineGuard.off'),
        onPress: props.onOpenGuard,
      },
      {
        key: 'agents',
        testID: 'machine-setup-tile-agents',
        icon: 'sparkle',
        label: t(MACHINE_SUB_PAGE_TITLE_KEYS.agents),
        value:
          agents.agents.length === 0
            ? ' '
            : t('machineDetailPage.setupTiles.agentsReady', {
                count: ready.length,
              }),
        detail: signedOut
          ? t('machineDetailPage.setupTiles.agentNeedsSignIn', {
              agent: signedOut.title,
            })
          : null,
        detailNeedsYou: signedOut !== null,
        onPress: props.onOpenAgents,
      },
    ];
  }, [
    language,
    policy,
    presets.settled,
    presets.byEntry,
    sandboxes.sandboxes,
    sandboxes.firstAnswerPending,
    computerUse,
    guardPolicy,
    agents.agents,
    props.onOpenIsolation,
    props.onOpenSandboxes,
    props.onOpenComputer,
    props.onOpenGuard,
    props.onOpenAgents,
  ]);
  return (
    <ItemGroup
      title={t('machineDetailPage.setupTiles.title')}
      testID="machine-setup-tiles"
      action={
        <SectionActionButton
          testID="machine-setup-tiles-settings"
          title={t('machineDetailPage.tabs.settings')}
          icon="caret-right"
          onPress={props.onOpenSettings}
        />
      }
    >
      <MachineFactCells cells={cells} />
    </ItemGroup>
  );
});
