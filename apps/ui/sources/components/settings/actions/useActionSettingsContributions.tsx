import * as React from 'react';

import { PluginMark } from '@/components/settings/plugins/PluginMark';
import { usePluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';

import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import { machineAdministrationTargetsEqual } from '@/sync/domains/machines/administration/targetSelection';
import { useMachineAdministrationTargetSelection } from '@/sync/domains/machines/administration/useTargetSelection';

import { ACTION_SETTINGS_PROJECTION_SECTIONS, buildActionSettingsContributedActions, type ActionSettingsContributedAction } from './buildActionSettingsEntries';

/** Draws a plugin category's mark before its heading: the installed package's own mark on the chosen Machine. */
export type PluginCategoryMark = (pluginId: string, title: string) => React.ReactNode;

const NO_ACTIONS: readonly ActionSettingsContributedAction[] = Object.freeze([]);

/**
 * The plugin Actions wherever Actions are listed or chosen: those of the one Machine the person picked for Actions, read
 * from its daemon. A contribution catalog belongs to precisely one daemon, so switching Machine drops the previous rows
 * first; host Actions never depend on it.
 */
export function useActionSettingsContributions(enabled?: boolean) {
    const selection = useMachineAdministrationTargetSelection(MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.actions,
        enabled === undefined ? undefined : { enabled });
    const executionTarget = React.useMemo(() => {
        const selectedTarget = selection.selectedTarget;
        const resolvedTarget = selection.resolveExecutionTarget();
        return selectedTarget !== null && resolvedTarget !== null && machineAdministrationTargetsEqual(selectedTarget, resolvedTarget.target)
            ? resolvedTarget : null;
    }, [selection]);
    const { inputs, phase, failureReason } = useDaemonMergedProjectionInputs({
        machineId: executionTarget?.machine.id ?? null,
        serverId: executionTarget?.serverId ?? null,
        enabled: executionTarget !== null,
        sections: ACTION_SETTINGS_PROJECTION_SECTIONS,
    });
    const localize = usePluginLocalizedTextResolver({ projection: inputs?.pluginUiProjection, enabled: executionTarget !== null });
    const contributedActions = React.useMemo(() => executionTarget && inputs
        ? buildActionSettingsContributedActions(inputs.pluginProjectionById, localize) : NO_ACTIONS,
        [executionTarget, inputs, localize]);
    const pluginTitles = React.useMemo(() => new Map(Object.values(inputs?.pluginProjectionById ?? {})
        .map((plugin) => [plugin.pluginId, plugin.title] as const)), [inputs]);
    // Every host of the Action picker draws a plugin category the same way (lab r5 `x-plugin`).
    const installedPackagesById = inputs?.pluginProjectionV2?.installedPackagesById;
    const machineId = executionTarget?.machine.id;
    const serverId = executionTarget?.serverId;
    const renderPluginMark = React.useCallback<PluginCategoryMark>((pluginId, title) => (
        <PluginMark title={title} pluginId={pluginId} installedPackage={installedPackagesById?.[pluginId]} machineId={machineId}
            serverId={serverId} size="glyph" testID={`settings-actions:plugin:${pluginId}:mark`} />
    ), [installedPackagesById, machineId, serverId]);
    return { selection, executionTarget, inputs, phase, failureReason, contributedActions, pluginTitles, renderPluginMark };
}
