import * as React from 'react';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildManagedMachineConfigurationRoute } from '@/components/settings/machines/managed/managedMachineConfigurationRoute';
import { useMachinePreset } from '@/components/settings/machines/managed/useMachinePresets';
import { SurfaceFreshnessLine, SurfaceFreshnessOnSheetProvider } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { hasOpenedManagedMachinePresetCreationV1 } from '@/sync/ops/machines/machinePresetCollectionClient';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';

type LineProps = Pick<React.ComponentProps<typeof SurfaceFreshnessLine>, 'testID' | 'reason' | 'action' | 'busy' | 'tone'>;

/** Why plugin triggers can't be listed yet, with the one step that helps: on the menu's foot and under the picked trigger. */
export function PluginTriggerSourceLine(props: LineProps) {
    return <SurfaceFreshnessOnSheetProvider><SurfaceFreshnessLine glyph="clock" {...props} /></SurfaceFreshnessOnSheetProvider>;
}

/** A saved cloud computer that has made no computer yet: plugin triggers are read from one, so this makes it. */
export function PluginTriggersNeedComputerLine(props: Readonly<{ testID: string; serverId: string; presetId: string }>) {
    const router = useRouter();
    const { state: { value: preset } } = useMachinePreset(props.serverId, props.presetId);
    const create = preset && hasOpenedManagedMachinePresetCreationV1(preset) ? buildManagedMachineConfigurationRoute({
        serverId: props.serverId, presetId: preset.id, provisioner: buildQualifiedPluginContributionKey(preset.launch.provider) }) : null;
    return <PluginTriggerSourceLine testID={props.testID} reason={t('workflows.triggers.card.pluginTriggersNeedComputer')}
        {...(create ? { action: { label: t('managedMachines.creation.create'),
            onPress: () => { runGuardedNavigation(() => router.push(create as never)); } } } : {})} />;
}
