import * as React from 'react';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { MACHINES_ADD_ROUTE } from '@/components/settings/machines/collection/machineCollectionModel';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { t } from '@/text';

import type { PluginReadOnlySnapshotNoticeState, PluginReadOnlySnapshotReason } from './model/pluginMarketplaceModel';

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
    /** The plugin model's notice: for a missing target it carries what the Machine selection still needs. */
    notice: PluginReadOnlySnapshotNoticeState;
    /** What choosing a machine gets on this page ("manage this plugin on it"); the plugin list's sentence otherwise. */
    noTargetDescription?: string;
    /** The Home has no Machine: what adding one is for, where any Machine would not do. */
    noMachineDescription?: string;
    onRetry?: () => void;
}>) {
    const { reason } = props.notice;
    // Retained content is already visible. Routine refresh is not a warning or a second
    // whole-surface loading state; failed reads below retain their recovery action.
    if (reason === 'refreshing') return null;
    // No Machine in the Home: there is nothing to choose, so the notice leads to adding one.
    if (props.notice.reason === 'noTarget' && props.notice.need.kind === 'noMachine') {
        return <PluginNoMachineNotice testID={props.testID} description={props.noMachineDescription} />;
    }
    // Only failed reads from a reachable machine can be retried here.
    const onRetry = reason === 'projectionUnavailable' || reason === 'installationUnavailable' ? props.onRetry : undefined;
    return (
        <AttentionBanner
            testID={props.testID}
            tone="warning"
            title={resolveNoticeTitle(reason)}
            description={resolveNoticeSubtitle(reason, props.noTargetDescription)}
            accessibilityLiveRegion="polite"
            action={onRetry ? { label: t('common.retry'), onPress: onRetry, testID: `${props.testID}-retry` } : null}
        />
    );
});

/** No Machine to choose yet: the chooser above is empty, so the notice names the need and opens Add a machine. */
function PluginNoMachineNotice(props: Readonly<{ testID: string; description?: string }>) {
    const router = useRouter();
    return (
        <AttentionBanner
            testID={props.testID}
            tone="warning"
            title={t('widgetGlances.needsMachineTitle')}
            description={props.description ?? t('settingsPlugins.targetSelection.noMachine')}
            accessibilityLiveRegion="polite"
            action={{ label: t('settings.addMachine'), onPress: () => router.push(MACHINES_ADD_ROUTE) }}
        />
    );
}
