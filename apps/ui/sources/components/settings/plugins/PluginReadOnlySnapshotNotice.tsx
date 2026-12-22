import * as React from 'react';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useAddMachineAction } from '@/components/settings/machines/collection/useAddMachineAction';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { readMachineAdministrationTargetNeed } from '@/sync/domains/machines/administration/targetSelection';
import { t } from '@/text';

import type { PluginReadOnlySnapshotReason } from './model/pluginMarketplaceModel';

function resolveNoticeSubtitle(reason: Exclude<PluginReadOnlySnapshotReason, 'refreshing'>, noTargetDescription: string | undefined): string {
    if (reason === 'noTarget') return noTargetDescription ?? t('settingsPlugins.surfaces.chooseMachineInstalled');
    if (reason === 'installationUnavailable') {
        return t('settingsPlugins.installationReadUnavailable');
    }
    if (reason === 'projectionUnavailable') {
        return t('settingsPlugins.surfaces.projectionFailedBody');
    }
    if (reason === 'accountRecovery') {
        return t('settingsPlugins.readOnlyAccountRecovery');
    }
    return t('settingsPlugins.surfaces.machineOfflineBody');
}

function resolveNoticeTitle(reason: Exclude<PluginReadOnlySnapshotReason, 'refreshing'>): string {
    if (reason === 'noTarget') return t('settingsPlugins.targetSelection.chooseMachine');
    if (reason === 'projectionUnavailable') return t('settingsPlugins.surfaces.projectionFailedTitle');
    if (reason === 'installationUnavailable') return t('settingsPlugins.surfaces.readFailedTitle');
    if (reason === 'accountRecovery') return t('settingsPlugins.detailMissingTitle');
    return t('settingsPlugins.surfaces.machineOfflineTitle');
}

/**
 * The plugin page's read-only notice: the plugin copy for why the list is read-only, shown through the
 * one tinted page notice (`AttentionBanner`) with Retry as its action when a failed read can be retried.
 */
export const PluginReadOnlySnapshotNotice = React.memo(function PluginReadOnlySnapshotNotice(props: Readonly<{
    testID: string;
    reason: PluginReadOnlySnapshotReason;
    /** What choosing a machine gets on this page ("manage this plugin on it"); the plugin list's sentence otherwise. */
    noTargetDescription?: string;
    /** The page's Machine chooser: with none in its Home there is nothing to choose, so the notice leads to adding one. */
    targetSelection?: Parameters<typeof readMachineAdministrationTargetNeed>[0];
    onRetry?: () => void;
}>) {
    // Retained content is already visible. Routine refresh is not a warning or a second
    // whole-surface loading state; failed reads below retain their recovery action.
    if (props.reason === 'refreshing') return null;
    if (props.reason === 'noTarget' && props.targetSelection
        && readMachineAdministrationTargetNeed(props.targetSelection).kind === 'noMachine') {
        return <PluginNoMachineNotice testID={props.testID} />;
    }
    // Only failed reads from a reachable machine can be retried here.
    const onRetry = props.reason === 'projectionUnavailable' || props.reason === 'installationUnavailable' ? props.onRetry : undefined;
    return (
        <AttentionBanner
            testID={props.testID}
            tone="warning"
            title={resolveNoticeTitle(props.reason)}
            description={resolveNoticeSubtitle(props.reason, props.noTargetDescription)}
            accessibilityLiveRegion="polite"
            action={onRetry ? { label: t('common.retry'), onPress: onRetry, testID: `${props.testID}-retry` } : null}
        />
    );
});

/** No Machine to choose yet: the chooser above is empty, so the notice names the need and opens Add a machine. */
function PluginNoMachineNotice(props: Readonly<{ testID: string }>) {
    const addMachine = useAddMachineAction(useRouter());
    return (
        <AttentionBanner
            testID={props.testID}
            tone="warning"
            title={t('widgetGlances.needsMachineTitle')}
            description={t('settingsPlugins.targetSelection.noMachine')}
            accessibilityLiveRegion="polite"
            action={addMachine}
        />
    );
}
