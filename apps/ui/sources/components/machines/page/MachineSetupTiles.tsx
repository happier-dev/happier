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
import { describeMachineIsolationTile, describeMachineIsolationTileDetail } from '@/components/machines/security/isolation/machineIsolationSummary';
import { useMachineAuthority } from '@/components/machines/security/useMachineAuthority';
import { describeMemoryGuardTile } from '@/components/machines/guard/guardPresentation';
import { useMachineResourceSummary } from '@/sync/domains/machines/resources/useMachineResourceSummary';
import { MACHINE_SUB_PAGE_TITLE_KEYS } from './machineSubPages';
import { describeMachineAgentsTile, describeMachineComputerUse, describeMachineSandboxNames } from './machineThisMachineSummaries';
import { useMachineComputerProviderRows } from '@/components/machines/computer/MachineComputerUseSection';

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
    online: boolean;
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
  const authority = useMachineAuthority({ serverId: props.serverId, machineId });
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
  // Observe the sample the vitals already hold; the tiles never create sampling demand.
  const summary = useMachineResourceSummary({ serverId: props.serverId, machineId });
  const reportsPressure = summary?.kind === 'reporting'
    && summary.summary !== null
    && summary.summary.memory.pressure !== 'not_reported';
  const agents = useMachineAgents({
    serverId: props.serverId,
    machineId,
    loadIfMissing: true,
    skipLatestVersion: true,
  });
  // Computer control states real availability from the same provider rows as Settings (one shared capability read).
  const computerRows = useMachineComputerProviderRows({
    serverId: props.serverId,
    machineId,
    online: props.online,
  });
  const cells = React.useMemo((): readonly MachineFactCell[] => {
    const isolation =
      policy && presets.settled
        ? describeMachineIsolationTile({
            policy,
            nameOf: (id) => presets.byEntry.get(id)?.name ?? null,
          })
        : null;
    const here = sandboxes.sandboxes.filter((sandbox) => !sandbox.archivedAt);
    const sandboxCount = here.length;
    const agentsTile = describeMachineAgentsTile(agents.agents, agents.status);
    return [
      {
        key: 'isolation',
        testID: 'machine-setup-tile-isolation',
        icon: 'cube',
        label: t('machineDetailPage.isolation.title'),
        value: isolation ?? ' ',
        detail: policy && isolation ? describeMachineIsolationTileDetail({ policy, authority }) : null,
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
        detail: describeMachineSandboxNames(here),
        onPress: props.onOpenSandboxes,
      },
      {
        key: 'computer',
        testID: 'machine-setup-tile-computer',
        icon: 'cursor',
        label: t(MACHINE_SUB_PAGE_TITLE_KEYS.computer),
        value: describeMachineComputerUse(computerUse, computerRows) ?? ' ',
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
        detail: guardPolicy === null ? null : describeMemoryGuardTile(guardPolicy, reportsPressure, Date.now()),
        onPress: props.onOpenGuard,
      },
      {
        key: 'agents',
        testID: 'machine-setup-tile-agents',
        icon: 'sparkle',
        label: t(MACHINE_SUB_PAGE_TITLE_KEYS.agents),
        value: agentsTile.value ?? ' ',
        detail: agentsTile.signedOut
          ? t('machineDetailPage.setupTiles.agentNeedsSignIn', {
              agent: agentsTile.signedOut,
            })
          : null,
        detailNeedsYou: agentsTile.signedOut !== null,
        onPress: props.onOpenAgents,
      },
    ];
  }, [
    language,
    policy,
    authority,
    presets.settled,
    presets.byEntry,
    sandboxes.sandboxes,
    sandboxes.firstAnswerPending,
    computerUse,
    computerRows,
    guardPolicy,
    reportsPressure,
    agents.agents,
    agents.status,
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
          destination
          onPress={props.onOpenSettings}
        />
      }
    >
      <MachineFactCells cells={cells} />
    </ItemGroup>
  );
});
