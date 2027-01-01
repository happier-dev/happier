import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { buildTriageEntryDetailLaunchInput } from '@happier-dev/plugins-triage/entries';
import { qualifyPluginContributionReferenceV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { projectPluginUiOpenSurfaceFailureCauseV1 } from '@happier-dev/protocol/plugins/ui';
import { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 } from '@happier-dev/triage-protocol/v1';

import { useAppShellPluginUiProjectionCurrentness } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { AddressedHomePluginUi } from '@/components/plugins/projection/AddressedHomePluginUi';
import { PluginInlineSurfaceHost } from '@/components/plugins/surfaces/PluginSurfaceHost';
import { usePluginSurfaceDestinationNavigationBinding } from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { readAutomationMissedIssueForHistory, type MissedIssueHistorySelection } from '@/sync/domains/automations/automationMissedIssueHistory';
import { selectRenderablePluginInlineSurfacePlacementsForRole } from '@/sync/domains/plugins/ui/surfacePlacementSelectors';
import type { PluginUiProjectionCurrentness } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

/**
 * The issue an assignment missed, read when its History row opens. A row kept without an address, or an issue this
 * reader can't open, adds nothing: the reason above stays the whole answer.
 */
export function MissedIssueLine({ automationId, dispositionId, accountLifetime, testID }: Readonly<{
    automationId: string;
    dispositionId: string;
    accountLifetime: ServerAccountScopeLifetime;
    testID: string;
}>) {
    const openSurface = usePluginSurfaceDestinationNavigationBinding()?.openSurface;
    const address = React.useMemo(() => ({ accountLifetime, automationId, dispositionId }),
        [accountLifetime, automationId, dispositionId]);
    const [read, setRead] = React.useState<Readonly<{ address: typeof address; issue: MissedIssueHistorySelection | null }> | null>(null);
    const issue = read?.address === address && accountLifetime.isCurrent() ? read.issue : null;
    const [refusal, setRefusal] = React.useState<string | null>(null);
    const [opening, setOpening] = React.useState(false);
    React.useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        setRefusal(null);
        void readAutomationMissedIssueForHistory({ scope: accountLifetime.scope, automationId, dispositionId, signal })
            .then(issue => { if (!signal.aborted) setRead({ address, issue }); });
        return () => controller.abort();
    }, [accountLifetime, address, automationId, dispositionId]);
    if (issue === null) return null;

    const open = openSurface ? async () => {
        setRefusal(null);
        setOpening(true);
        let reason = 'plugin_surface_open_unavailable';
        try {
            const { openTriageEntryDetails } = await import('@happier-dev/plugins-triage/entries');
            const outcome = await openTriageEntryDetails({
                entryRef: issue.entryRef,
                sourceInstance: { source: issue.entryRef.source, sourceInstanceId: issue.sourceInstanceId },
                hostApi: {
                    openSurface: async (destination, input, options) => {
                        const opened = await openSurface({
                            destination: qualifyPluginContributionReferenceV1(destination, TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1),
                            ...(input === undefined ? {} : { input }),
                            ...(options?.subPath === undefined ? {} : { subPath: options.subPath }) }, accountLifetime.scope);
                        if (opened.ok) return;
                        reason = opened.reason;
                        throw Object.assign(new Error(opened.reason), { code: opened.code });
                    },
                    openResource: async () => { throw new Error('unavailable'); },
                },
            });
            if (outcome.kind === 'refused') {
                setRefusal(resolveActionExecutionFailureMessage({ ok: false, errorCode: outcome.code ?? 'unavailable',
                    failureCause: projectPluginUiOpenSurfaceFailureCauseV1(reason) },
                t('pluginSurfaces.openRefusal.plugin_surface_open_unavailable')));
            }
        } finally {
            setOpening(false);
        }
    } : undefined;

    return <View style={styles.block} testID={testID} accessibilityLiveRegion="polite">
        <View style={styles.row}>
            <View style={styles.words}>
                <Text style={styles.title} numberOfLines={2}>{issue.title}</Text>
                <Text style={styles.label} numberOfLines={1}>{issue.label}</Text>
            </View>
            {open ? <ToolbarButton testID={`${testID}-open`} label={t('settingsNotifications.activitySurfaces.items.openIssue')}
                busy={opening} disabled={opening} onPress={() => { void open(); }} /> : null}
        </View>
        <MissedEntryFix issue={issue} accountLifetime={accountLifetime} />
        {refusal ? <SurfaceFreshnessLine testID={`${testID}-refusal`} tone="warning" reason={refusal} /> : null}
    </View>;
}

const MISSED_ENTRY_MOUNT = { role: 'workflowMissedEntry', presentation: 'content' } as const;

function MissedEntryFix({ issue, accountLifetime }: Readonly<{
    issue: MissedIssueHistorySelection;
    accountLifetime: ServerAccountScopeLifetime;
}>) {
    const projection = useAppShellPluginUiProjectionCurrentness();
    const launchInput = React.useMemo(() => buildTriageEntryDetailLaunchInput({
        entryRef: issue.entryRef,
        sourceInstance: { source: issue.entryRef.source, sourceInstanceId: issue.sourceInstanceId },
    }), [issue]);
    const renderFix = (runtime: PluginUiProjectionCurrentness) => {
        if (!runtime.pluginUiProjection || !runtime.interactionEnabled) return null;
        const placement = selectRenderablePluginInlineSurfacePlacementsForRole(runtime.pluginUiProjection, MISSED_ENTRY_MOUNT.role)
            .find(item => item.binding.surface.pluginId === TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1);
        return placement === undefined ? null : <PluginInlineSurfaceHost placement={placement}
            inlineMount={MISSED_ENTRY_MOUNT} optionalContent launchInput={launchInput}
            pluginUiProjection={runtime.pluginUiProjection} projectionInteractionEnabled={runtime.interactionEnabled}
            serverId={accountLifetime.scope.serverId} machineId={runtime.machineId} platform={runtime.platform}
            isHostCurrent={() => accountLifetime.isCurrent()} />;
    };
    return areServerAccountScopesEqual(projection.accountLifetime?.scope ?? null, accountLifetime.scope)
        ? renderFix(projection)
        : <AddressedHomePluginUi accountLifetime={accountLifetime}>{renderFix}</AddressedHomePluginUi>;
}

const styles = StyleSheet.create((theme) => ({
    block: {
        gap: theme.space.s8,
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
    },
    words: {
        flex: 1,
        minWidth: 0,
        gap: theme.space.s2,
    },
    title: {
        ...Typography.variant('body', 'semiBold'),
        color: theme.colors.text.primary,
    },
    label: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
}));
