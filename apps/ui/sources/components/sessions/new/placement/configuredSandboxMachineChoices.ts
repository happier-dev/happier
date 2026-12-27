import * as React from 'react';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { SessionPlacementSelectionV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';

import {
  resolveMachineIsolationSandboxLifecycle,
  type MachineIsolationWorkKind,
} from '@/components/machines/security/isolation/machineIsolationChoices';
import { readBundledConfiguredSandboxType } from '@/components/machines/security/isolation/machineIsolationSummary';
import { useMachineIsolationPresets } from '@/components/machines/security/isolation/useMachineIsolationSummary';
import type { NewSessionMachineSelectionContentProps } from '@/components/sessions/new/components/NewSessionMachineSelectionContent';
import { readSyncedMachineIsolationPolicy } from '@/sync/domains/machines/machineIsolationPolicy';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';

export type ConfiguredSandboxSelection = NonNullable<Extract<SessionPlacementSelectionV1, { kind: 'machine' }>['configuredSandbox']>;
export type ConfiguredSandboxMachineChoice = Readonly<{
  workKind: MachineIsolationWorkKind;
  selected: ConfiguredSandboxSelection | undefined;
  onSelect: (selection: ConfiguredSandboxSelection | undefined) => void;
}>;

const MACHINE_DEFAULT_OPTION_ID = 'sandbox-default';

function sandboxOptionId(sandbox: ConfiguredSandboxSelection): string {
  return `sandbox:${JSON.stringify([sandbox.configuredSandboxId, buildQualifiedPluginContributionKey(sandbox.provisioner), sandbox.presetId])}`;
}

/** Project only the selected Machine's configured Sandboxes while its shared picker is open. */
export function useConfiguredSandboxMachineChoices(params: Readonly<{
  choice: ConfiguredSandboxMachineChoice | undefined;
  machine: Machine | null;
  serverId: string | null;
  hasManagedPlacement: boolean;
  testIdPrefix: string;
}>): NewSessionMachineSelectionContentProps['leadingOptions'] {
  const { choice, machine, serverId, hasManagedPlacement, testIdPrefix } = params;
  const enabled = choice !== undefined;
  const snapshot = React.useMemo(() => enabled && machine ? readSyncedMachineIsolationPolicy(machine) : null, [enabled, machine]);
  const policy = serverId && snapshot?.status === 'ready' ? snapshot.policy : null;
  const presets = useMachineIsolationPresets(serverId ?? '', policy);
  const entries = Object.entries(policy?.configuredSandboxes ?? {});
  if (!choice || !serverId || (entries.length === 0 && !choice.selected)) return undefined;

  const lifecycle = policy ? resolveMachineIsolationSandboxLifecycle(policy.workKinds[choice.workKind]) : 'fresh';
  const options = entries.map(([configuredSandboxId, entry]) => {
    const saved = choice.selected;
    const sandbox: ConfiguredSandboxSelection = {
      kind: 'sandbox',
      configuredSandboxId,
      lifecycle,
      ...entry,
    };
    const id = sandboxOptionId(sandbox);
    const selection = saved && sandboxOptionId(saved) === id ? saved : sandbox;
    return {
      id,
      label: presets.byEntry.get(configuredSandboxId)?.name ?? readBundledConfiguredSandboxType(entry)
        ?? t('homeSettings.choices.sandbox'),
      subtitle: t(selection.lifecycle === 'fresh' ? 'machineDetailPage.isolation.newEachTime' : 'machineDetailPage.isolation.kept'),
      testID: `${testIdPrefix}-option:sandbox:${configuredSandboxId}`,
      onSelect: () => choice.onSelect(selection),
    };
  });
  return {
    selectedId: choice.selected ? sandboxOptionId(choice.selected) : hasManagedPlacement ? undefined : MACHINE_DEFAULT_OPTION_ID,
    options: [
      {
        id: MACHINE_DEFAULT_OPTION_ID,
        label: t('settingsMachines.defaultsTitle'),
        subtitle: t(`machineDetailPage.isolation.workKinds.${choice.workKind}`),
        testID: `${testIdPrefix}-option:${MACHINE_DEFAULT_OPTION_ID}`,
        onSelect: () => choice.onSelect(undefined),
      },
      ...options,
    ],
  };
}
