import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readDemoUnavailableSurfaceCopy } from '@/components/ui/surfaces/demoUnavailablePresentation';
import { resolvePluginDiagnosticRemediationMessage } from '@/components/settings/plugins/diagnostics/pluginDiagnosticRemediation';
import * as React from 'react';
import { AccessibilityInfo, Platform, Pressable, View } from 'react-native';
import type { ViewToken } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { Switch } from '@/components/ui/forms/Switch';
import { resolveHappierFocusRingVisible } from '@happier-dev/plugin-ui/presentation';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { Item } from '@/components/ui/lists/Item';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { usePageNoticeActive } from '@/components/ui/lists/listPresentation';
import { VirtualizedItemList } from '@/components/ui/lists/VirtualizedItemList';
import { PluginDiagnosticsSection } from '@/components/settings/plugins/diagnostics/PluginDiagnosticsSection';
import { Modal } from '@/modal';
import { t } from '@/text';
import { restoreFocusToBestTarget } from '@/keyboard/focusReturn';
import type { PluginDiagnosticDataV1 } from '@happier-dev/protocol/daemon/pluginContributionIntrospection';
import { formatSessionHookInstallPreview as formatInstallPreview } from './formatSessionHookInstallPreview';
import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { HappyError } from '@/utils/errors/errors';
import { alertActionFailure, readSafeFailureDetails } from '@/utils/errors/alertActionFailure';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';

import {
    filterExternalSessionsAutoLinkSources,
    filterExternalSessionsIntegrations,
    isExternalSessionsIntegrationInventoryActionable,
    readExternalSessionsIntegrationDiagnostic,
    resolveExternalSessionsIntegrationActions,
    type ExternalSessionsAutoLinkSourceDescriptor,
    type ExternalSessionsIntegrationAction,
    type ExternalSessionsIntegrationDescriptor,
    type ExternalSessionsIntegrationOperations,
    type ExternalSessionsQualifiedAgent,
} from './externalSessionsIntegrationModel';
import type {
    ExternalSessionsIntegrationInventoryState,
} from './externalSessionsIntegrationController';

export type ExternalSessionsSettingsSupplementalRow = Readonly<{
    key: string;
    /** Drawn before the Machine's monitoring (an account preference); otherwise after it. */
    leading?: boolean;
    render: () => React.ReactElement;
}>;

type ExternalSessionsIntegrationVirtualizedRow =
    | Readonly<{
        kind: 'integration_chunk';
        key: string;
        integrations: readonly ExternalSessionsIntegrationDescriptor[];
        first: boolean;
        last: boolean;
    }>
    | Readonly<{
        kind: 'diagnostic';
        key: string;
        integration: ExternalSessionsIntegrationDescriptor;
    }>
    | Readonly<{ kind: 'integrations_empty'; key: string; last: boolean }>
    | Readonly<{ kind: 'unsupported_fold'; key: string }>
    | Readonly<{ kind: 'sync_group'; key: string }>
    | Readonly<{ kind: 'integrations_offline'; key: string }>
    | Readonly<{ kind: 'inventory_continuation'; key: string }>
    | Readonly<{ kind: 'privacy'; key: string }>
    | Readonly<{
        kind: 'auto_link_chunk';
        key: string;
        sources: readonly ExternalSessionsAutoLinkSourceDescriptor[];
        first: boolean;
        last: boolean;
    }>
    | Readonly<{
        kind: 'supplemental';
        key: string;
        render: () => React.ReactElement;
    }>;

type ExternalSessionsPendingFocusReturn =
    | Readonly<{
        kind: 'integration';
        agentIdentity: string;
        action: ExternalSessionsIntegrationAction;
        pendingKey: string;
    }>
    | Readonly<{
        kind: 'auto_link';
        sourceKey: string;
        pendingKey: string;
    }>;

function autoLinkSourceKey(source: ExternalSessionsAutoLinkSourceDescriptor): string {
    return [
        source.machineId,
        source.agent.pluginId,
        source.agent.localId,
        source.sourcePolicyId,
    ].join('\u0000');
}

function integrationAgentIdentity(
    integration: ExternalSessionsIntegrationDescriptor,
): string {
    return [integration.machineId, integration.agent.pluginId, integration.agent.localId].join('\u0000');
}

function resolveStatusTitle(state: ExternalSessionsIntegrationDescriptor['state']): string {
    switch (state) {
        case 'not_installed':
            return t('externalSessions.settingsIntegrationStatusNotInstalled');
        case 'installed_enabled':
            return t('externalSessions.settingsIntegrationStatusEnabled');
        case 'installed_disabled':
            return t('externalSessions.settingsIntegrationStatusDisabled');
        case 'needs_attention':
            return t('externalSessions.settingsIntegrationStatusNeedsAttention');
        case 'unsupported':
            return t('externalSessions.settingsIntegrationStatusUnsupported');
        case 'unavailable':
            return t('externalSessions.settingsIntegrationStatusUnavailable');
    }
}

function resolveDiagnosticMessage(diagnostic: PluginDiagnosticDataV1): string {
    const message = diagnostic.message
        ?? t('externalSessions.settingsIntegrationDiagnosticMessageUnavailable');
    const remediation = resolvePluginDiagnosticRemediationMessage(diagnostic.remediation);
    return remediation ? `${message} ${remediation}` : message;
}

function resolveActionTitle(action: ExternalSessionsIntegrationAction): string {
    switch (action) {
        case 'review_install':
            return t('externalSessions.settingsIntegrationActionReviewInstall');
        case 'disable':
            return t('externalSessions.settingsIntegrationActionDisable');
        case 'enable':
            return t('externalSessions.settingsIntegrationActionEnable');
        case 'uninstall':
            return t('externalSessions.settingsIntegrationActionUninstall');
        case 'check_again':
            return t('externalSessions.settingsIntegrationActionCheckAgain');
    }
}

function resolveActionOperation(
    action: Exclude<ExternalSessionsIntegrationAction, 'review_install'>,
    operations: ExternalSessionsIntegrationOperations,
): (integration: ExternalSessionsIntegrationDescriptor) => Promise<void> {
    switch (action) {
        case 'disable':
            return operations.disable;
        case 'enable':
            return operations.enable;
        case 'uninstall':
            return operations.uninstall;
        case 'check_again':
            return operations.checkAgain;
    }
}

function isMonitoringToggleAction(action: ExternalSessionsIntegrationAction): boolean {
    return action === 'review_install' || action === 'enable' || action === 'disable';
}

/**
 * One Agent's monitoring on the selected Machine (providers-gaps r1 es-b): the Agent's mark and name, its state, one
 * switch for the on/off the state allows (turning on first reviews the install), and Uninstall and Check again in its
 * "…". The actions are the model's `resolveExternalSessionsIntegrationActions`; this row only places them.
 */
function IntegrationMonitoringRow(props: Readonly<{
    integration: ExternalSessionsIntegrationDescriptor;
    operations: ExternalSessionsIntegrationOperations | null | undefined;
    pendingKeys: ReadonlySet<string>;
    disabled: boolean;
    onAction: (integration: ExternalSessionsIntegrationDescriptor, action: ExternalSessionsIntegrationAction) => void | Promise<void>;
    /** Set by the enclosing `ItemGroup` on its rows. */
    showDivider?: boolean;
}>) {
    const { integration } = props;
    const actions = resolveExternalSessionsIntegrationActions(integration, props.operations);
    const toggle = actions.find(isMonitoringToggleAction);
    const menu = actions.filter((action) => action === 'uninstall' || action === 'check_again');
    const pending = actions.some((action) => props.pendingKeys.has(`${integration.key}:${action}`));
    const title = integration.agentTitle;
    // The switch's state in a word, then what the Agent is ("On · Claude Code 2.1.3"); other states keep their own words.
    const stateWord = integration.state === 'installed_enabled' ? t('externalSessions.settingsMonitoringOn')
        : integration.state === 'installed_disabled' || integration.state === 'not_installed' ? t('externalSessions.settingsMonitoringOff')
            : resolveStatusTitle(integration.state);
    const status = integration.detail ? `${stateWord} · ${integration.detail}` : stateWord;
    const menuActions = React.useMemo(() => menu.map((action) => ({
        id: action,
        title: resolveActionTitle(action),
        icon: action === 'uninstall' ? 'trash' as const : 'arrow-clockwise' as const,
        destructive: action === 'uninstall',
        disabled: props.disabled,
        onPress: () => { void props.onAction(integration, action); },
    })), [integration, menu.join('|'), props.disabled, props.onAction]);
    return (
        <Item
            testID={`settings-external-sessions-integration-${integration.key}`}
            {...(props.showDivider === undefined ? {} : { showDivider: props.showDivider })}
            title={title}
            subtitle={status}
            icon={<AgentIcon agentId={integration.agent.localId} size={ICON_SIZE.lg} />}
            loading={pending}
            showChevron={false}
            rightElementOutsidePressable
            rightElement={(
                <View style={MONITORING_ROW_CONTROLS}>
                    {menuActions.length > 0 ? (
                        <ItemRowActions title={title} actions={menuActions} overflowOnly
                            overflowTriggerTestID={`settings-external-sessions-integration-${integration.key}-more`} />
                    ) : null}
                    {toggle ? (
                        <Switch
                            testID={`settings-external-sessions-action-${integration.key}-${toggle}`}
                            accessibilityLabel={t('externalSessions.settingsMonitoringToggle', { agent: title })}
                            value={integration.state === 'installed_enabled'}
                            disabled={props.disabled || pending}
                            onValueChange={() => { void props.onAction(integration, toggle); }}
                        />
                    ) : null}
                </View>
            )}
            {...(toggle ? { onPress: () => { if (!props.disabled && !pending) void props.onAction(integration, toggle); } } : {})}
        />
    );
}

const MONITORING_ROW_CONTROLS = { flexDirection: 'row', alignItems: 'center', columnGap: 8 } as const;

/** The integrations group while its Machine is offline: one quiet line, the group keeps its place. */
function IntegrationsOfflineGroup() {
    return (
        <ItemGroup title={t('externalSessions.settingsIntegrationsGroupTitle')}>
            <SurfaceStateCard
                testID="settings-external-sessions-integrations-offline"
                size="line"
                kind="unavailable"
                title={t('externalSessions.settingsIntegrationsMachineOffline')}
            />
        </ItemGroup>
    );
}

export const ExternalSessionsIntegrationSection = React.memo(function ExternalSessionsIntegrationSection(
    props: Readonly<{
        integrations?: readonly ExternalSessionsIntegrationDescriptor[] | null;
        autoLinkSources?: readonly ExternalSessionsAutoLinkSourceDescriptor[] | null;
        machineId: string | null;
        agent: ExternalSessionsQualifiedAgent | null;
        agentTitle?: string;
        operations?: ExternalSessionsIntegrationOperations | null;
        inventoryState?: ExternalSessionsIntegrationInventoryState;
        onRetryInventory?: (() => void | Promise<void>) | null;
        virtualized?: boolean;
        virtualizedHeader?: React.ReactElement | null;
        /** The selected Machine's name, for "Monitoring on <Machine>" and each source's line. */
        machineName?: string | null;
        /** "Keep sessions in sync": its lead rows, then each source's automatic adding, in one section. */
        syncGroup?: Readonly<{ title: string; description: string; lead: React.ReactNode }>;
        supplementalRows?: readonly ExternalSessionsSettingsSupplementalRow[];
        hasMoreInventory?: boolean;
        loadingMoreInventory?: boolean;
        onLoadMoreInventory?: (() => void | Promise<void>) | null;
        /** The chosen Machine is offline, so its integrations cannot be read: the section stays and says so. */
        targetOffline?: boolean;
    }>,
) {
    const { theme } = useUnistyles();
    const pageNoticeActive = usePageNoticeActive();
    const showMachinePrivacy = props.machineId !== null;
    const integrations = React.useMemo(
        () => props.integrations == null
            ? null
            : filterExternalSessionsIntegrations({
                integrations: props.integrations,
                machineId: props.machineId,
                agent: props.agent,
            }),
        [props.agent, props.integrations, props.machineId],
    );
    const monitoringTitle = props.machineName
        ? t('externalSessions.settingsMonitoringGroupTitle', { machine: props.machineName })
        : t('externalSessions.settingsIntegrationsGroupTitle');
    // Agents that cannot report sessions fold into one line with Show (providers-gaps r1 es-b).
    const [unsupportedShown, setUnsupportedShown] = React.useState(false);
    const unsupportedCount = integrations?.filter((integration) => integration.state === 'unsupported').length ?? 0;
    const shownIntegrations = React.useMemo(() => integrations === null || unsupportedShown ? integrations
        : integrations.filter((integration) => integration.state !== 'unsupported'), [integrations, unsupportedShown]);
    const unsupportedFold = unsupportedCount > 0 ? (
        <Item
            testID="settings-external-sessions-unsupported-fold"
            mode="info"
            title={t('externalSessions.settingsUnsupportedFold', { count: unsupportedCount })}
            showChevron={false}
            rightElementOutsidePressable
            rightElement={(
                <TextLinkButton testID="settings-external-sessions-unsupported-toggle"
                    label={unsupportedShown ? t('externalSessions.settingsUnsupportedHide') : t('externalSessions.settingsUnsupportedShow')}
                    onPress={() => setUnsupportedShown((shown) => !shown)} />
            )}
        />
    ) : null;
    const autoLinkSources = React.useMemo(
        () => props.autoLinkSources == null
            ? null
            : filterExternalSessionsAutoLinkSources({
                sources: props.autoLinkSources,
                machineId: props.machineId,
                agent: props.agent,
            }),
        [props.agent, props.autoLinkSources, props.machineId],
    );
    const pendingKeysRef = React.useRef(new Set<string>());
    /**
     * A successful management action rewrites the row it was pressed on — Enable becomes
     * Disable, Review and Install becomes the installed actions — so the control the user
     * activated is gone by the time the result lands and nothing tells a screen-reader
     * user what happened. Remember the state each acted integration was in, keyed by its
     * stable Agent identity (its row key changes when an installation id appears), and
     * announce the new stable status once the mutation is actually reflected.
     */
    const announcedStateByAgentIdentityRef = React.useRef(new Map<string, ExternalSessionsIntegrationDescriptor['state']>());
    const [pendingKeys, setPendingKeys] = React.useState<ReadonlySet<string>>(() => new Set());
    const [sectionFallbackFocused, setSectionFallbackFocused] = React.useState(false);
    // Inset: the fallback region fills the pane, which clips anything drawn outside it.
    const sectionFallbackRing = focusRingStyle({
        focused: resolveHappierFocusRingVisible(sectionFallbackFocused),
        color: theme.colors.border.focus,
        placement: 'inset',
    });
    const replacementActionRef = React.useRef<React.ComponentRef<typeof Pressable> | null>(null);
    const sectionFocusFallbackRef = React.useRef<React.ComponentRef<typeof View> | null>(null);
    const pendingFocusReturnRef = React.useRef<ExternalSessionsPendingFocusReturn | null>(null);
    const operations = props.operations;
    const inventoryActionsDisabled = Boolean(
        props.inventoryState
        && !isExternalSessionsIntegrationInventoryActionable(props.inventoryState.status),
    );

    const armIntegrationFocusReturn = React.useCallback((
        integration: ExternalSessionsIntegrationDescriptor,
        action: ExternalSessionsIntegrationAction,
        pendingKey: string,
    ) => {
        replacementActionRef.current = null;
        pendingFocusReturnRef.current = {
            kind: 'integration',
            agentIdentity: integrationAgentIdentity(integration),
            action,
            pendingKey,
        };
    }, []);
    const armAutoLinkFocusReturn = React.useCallback((sourceKey: string, pendingKey: string) => {
        replacementActionRef.current = null;
        pendingFocusReturnRef.current = {
            kind: 'auto_link',
            sourceKey,
            pendingKey,
        };
    }, []);
    const discardPendingFocusReturn = React.useCallback((pendingKey: string) => {
        if (pendingFocusReturnRef.current?.pendingKey === pendingKey) {
            pendingFocusReturnRef.current = null;
        }
    }, []);

    const runAction = React.useCallback(async (
        integration: ExternalSessionsIntegrationDescriptor,
        action: ExternalSessionsIntegrationAction,
    ) => {
        const pendingKey = `${integration.key}:${action}`;
        if (
            !operations
            || inventoryActionsDisabled
            || pendingKeysRef.current.has(integration.key)
        ) return;

        pendingKeysRef.current.add(integration.key);
        setPendingKeys((current) => new Set(current).add(pendingKey));
        announcedStateByAgentIdentityRef.current.set(
            integrationAgentIdentity(integration),
            integration.state,
        );
        try {
            if (action === 'review_install') {
                armIntegrationFocusReturn(integration, action, pendingKey);
                await operations.reviewAndInstall(
                    integration,
                    async (preview) => {
                        return await Modal.confirm(
                            t('externalSessions.settingsIntegrationReviewTitle', { agent: integration.agentTitle }),
                            t('externalSessions.settingsIntegrationReviewBody', {
                                entries: formatInstallPreview(preview),
                            }),
                            {
                                confirmText: t('externalSessions.settingsIntegrationActionInstall'),
                            },
                        );
                    },
                );
                return;
            }
            armIntegrationFocusReturn(integration, action, pendingKey);
            await resolveActionOperation(action, operations)(integration);
        } catch (error) {
            discardPendingFocusReturn(pendingKey);
            if (error instanceof HappyError) {
                if (isActionApprovalDeclinedErrorCode(error.code)
                    || error.code === 'approval_request_created' || error.code === 'cancelled') return;
                alertActionFailure({
                    reason: resolveActionExecutionErrorMessage(error, t('externalSessions.settingsIntegrationActionFailed'), {
                        closedCodesOnly: true,
                    }),
                    code: error.code ?? null,
                    requestId: error.requestId,
                    failureCause: error.failureCause,
                    context: { ...readSafeFailureDetails(error.details), retryable: error.canTryAgain },
                });
                return;
            }
            await Modal.alertAsync(
                t('common.error'),
                t('externalSessions.settingsIntegrationActionFailed'),
            );
        } finally {
            pendingKeysRef.current.delete(integration.key);
            setPendingKeys((current) => {
                if (!current.has(pendingKey)) return current;
                const next = new Set(current);
                next.delete(pendingKey);
                return next;
            });
        }
    }, [
        armIntegrationFocusReturn,
        discardPendingFocusReturn,
        inventoryActionsDisabled,
        operations,
    ]);

    React.useEffect(() => {
        const awaited = announcedStateByAgentIdentityRef.current;
        if (awaited.size === 0 || !integrations) return;
        for (const integration of integrations) {
            const identity = integrationAgentIdentity(integration);
            if (!awaited.has(identity)) continue;
            if (awaited.get(identity) === integration.state) continue;
            awaited.delete(identity);
            announceAccessibilityMessage(
                `${integration.agentTitle} · ${resolveStatusTitle(integration.state)}`,
            );
        }
    }, [integrations]);

    const runAutoLinkChange = React.useCallback(async (
        source: ExternalSessionsAutoLinkSourceDescriptor,
        enabled: boolean,
    ) => {
        const sourceKey = autoLinkSourceKey(source);
        const pendingKey = `${sourceKey}:auto_link`;
        if (
            !source.canChange
            || pendingKeysRef.current.has(sourceKey)
        ) return;
        pendingKeysRef.current.add(sourceKey);
        setPendingKeys((current) => new Set(current).add(pendingKey));
        try {
            armAutoLinkFocusReturn(sourceKey, pendingKey);
            await source.setEnabled(enabled);
        } catch {
            discardPendingFocusReturn(pendingKey);
            await Modal.alertAsync(
                t('common.error'),
                t('externalSessions.settingsAutoLinkUpdateFailed'),
            );
        } finally {
            pendingKeysRef.current.delete(sourceKey);
            setPendingKeys((current) => {
                if (!current.has(pendingKey)) return current;
                const next = new Set(current);
                next.delete(pendingKey);
                return next;
            });
        }
    }, [armAutoLinkFocusReturn, discardPendingFocusReturn]);

    React.useEffect(() => {
        const pendingFocusReturn = pendingFocusReturnRef.current;
        if (!pendingFocusReturn || pendingKeys.has(pendingFocusReturn.pendingKey)) return;

        if (pendingFocusReturn.kind === 'integration') {
            if (integrations === null) return;
            const integration = integrations.find((candidate) => (
                integrationAgentIdentity(candidate) === pendingFocusReturn.agentIdentity
            ));
            const actions = integration
                ? resolveExternalSessionsIntegrationActions(integration, operations)
                : [];

            // A refresh can leave Check Again (or a stale action) in place. It is still the
            // current control, so moving focus would take it away from the user.
            // The row's switch is one control for Review and Install, Enable and Disable: while the row still offers one of
            // them, the switch the person pressed is still there and keeps focus.
            if (actions.includes(pendingFocusReturn.action)
                || (isMonitoringToggleAction(pendingFocusReturn.action) && actions.some(isMonitoringToggleAction))) {
                pendingFocusReturnRef.current = null;
                return;
            }

            pendingFocusReturnRef.current = null;
            restoreFocusToBestTarget(replacementActionRef, sectionFocusFallbackRef);
            return;
        }

        if (autoLinkSources === null) return;
        if (autoLinkSources.some((source) => (
            autoLinkSourceKey(source) === pendingFocusReturn.sourceKey
        ))) {
            pendingFocusReturnRef.current = null;
            return;
        }

        pendingFocusReturnRef.current = null;
        restoreFocusToBestTarget(replacementActionRef, sectionFocusFallbackRef);
    }, [autoLinkSources, integrations, operations, pendingKeys]);

    const inventoryStatus = props.inventoryState?.status;
    const showInventoryStatus = props.inventoryState !== undefined
        && inventoryStatus !== 'idle' && inventoryStatus !== 'ready'
        && !(pageNoticeActive && inventoryStatus === 'error');
    const inventoryComplete = props.inventoryState === undefined
        || props.inventoryState.status === 'ready';
    const inventoryDemoCopy = inventoryStatus === 'error'
        ? readDemoUnavailableSurfaceCopy(props.inventoryState?.diagnosticCodes[0]) : null;
    const inventoryTitle = inventoryDemoCopy?.title ?? (inventoryStatus === 'loading'
        ? t('externalSessions.settingsIntegrationInventoryLoadingTitle')
        : inventoryStatus === 'partial'
            ? t('externalSessions.settingsIntegrationInventoryPartialTitle')
            : inventoryStatus === 'error'
                ? t('externalSessions.settingsIntegrationInventoryErrorTitle')
                : null);
    const sourceDiagnostic = props.inventoryState?.autoLinkSourceDiagnostic;
    const partialInventorySubtitle = sourceDiagnostic
        ? sourceDiagnostic.code === 'permission_denied'
            ? t('errors.permissionDenied')
            : t('externalSessions.settingsAutoLinkUnavailableTitle')
        : t('externalSessions.settingsIntegrationInventoryPartialSubtitle');
    const inventorySubtitle = inventoryDemoCopy?.reason ?? (inventoryStatus === 'loading'
        ? t('externalSessions.settingsIntegrationInventoryLoadingSubtitle')
        : inventoryStatus === 'partial'
            ? partialInventorySubtitle
            : inventoryStatus === 'error'
                ? t('externalSessions.settingsIntegrationInventoryErrorSubtitle')
                : null);
    const inventoryAnnouncement = showInventoryStatus && inventoryTitle && inventorySubtitle
        ? `${inventoryTitle}. ${inventorySubtitle}`
        : null;
    const lastIosInventoryAnnouncementRef = React.useRef<string | null>(null);

    React.useEffect(() => {
        if (Platform.OS !== 'ios') return;
        if (!inventoryAnnouncement) {
            lastIosInventoryAnnouncementRef.current = null;
            return;
        }
        if (lastIosInventoryAnnouncementRef.current === inventoryAnnouncement) return;
        lastIosInventoryAnnouncementRef.current = inventoryAnnouncement;
        try {
            AccessibilityInfo.announceForAccessibility(inventoryAnnouncement);
        } catch {
            // Accessibility announcements are best effort on native platforms.
        }
    }, [inventoryAnnouncement]);

    const virtualizedRows = React.useMemo<readonly ExternalSessionsIntegrationVirtualizedRow[]>(() => {
        if (!props.virtualized) return [];
        const rows: ExternalSessionsIntegrationVirtualizedRow[] = [];
        const supplementalRow = (row: ExternalSessionsSettingsSupplementalRow) => ({
            kind: 'supplemental' as const, key: `supplemental:${row.key}`, render: row.render });
        rows.push(...(props.supplementalRows ?? []).filter((row) => row.leading).map(supplementalRow));
        if (props.syncGroup) rows.push({ kind: 'sync_group', key: 'sync-group' });
        if (integrations === null && props.targetOffline) rows.push({ kind: 'integrations_offline', key: 'integrations-offline' });
        if (integrations !== null) {
            const hasInventoryContinuation = props.hasMoreInventory || props.loadingMoreInventory;
            if (integrations.length === 0 && inventoryComplete) {
                rows.push({
                    kind: 'integrations_empty',
                    key: 'integrations-empty',
                    last: !hasInventoryContinuation,
                });
            } else {
                const chunkSize = 4;
                const shown = shownIntegrations ?? [];
                for (let offset = 0; offset < shown.length; offset += chunkSize) {
                    const chunk = shown.slice(offset, offset + chunkSize);
                    rows.push({
                        kind: 'integration_chunk',
                        key: `integration:${offset}:${chunk[0]!.key}`,
                        integrations: chunk,
                        first: offset === 0,
                        last: offset + chunkSize >= shown.length && !hasInventoryContinuation && unsupportedCount === 0,
                    });
                }
                if (unsupportedCount > 0) rows.push({ kind: 'unsupported_fold', key: 'unsupported-fold' });
            }
            if (hasInventoryContinuation) {
                rows.push({
                    kind: 'inventory_continuation',
                    key: 'inventory-continuation',
                });
            }
            rows.push(...integrations.flatMap((integration) => (
                readExternalSessionsIntegrationDiagnostic(integration)
                    ? [{
                        kind: 'diagnostic' as const,
                        key: `diagnostic:${integration.key}`,
                        integration,
                    }]
                    : []
            )));
        }
        const autoLinkChunkSize = 4;
        for (let offset = 0; !props.syncGroup && offset < (autoLinkSources?.length ?? 0); offset += autoLinkChunkSize) {
            const sources = autoLinkSources!.slice(offset, offset + autoLinkChunkSize);
            rows.push({
                kind: 'auto_link_chunk',
                key: `auto-link:${autoLinkSourceKey(sources[0]!)}`,
                sources,
                first: offset === 0,
                last: offset + autoLinkChunkSize >= autoLinkSources!.length,
            });
        }
        if (showMachinePrivacy && !props.syncGroup) {
            rows.push({ kind: 'privacy', key: 'privacy' });
        }
        rows.push(...(props.supplementalRows ?? []).filter((row) => !row.leading).map(supplementalRow));
        return rows;
    }, [
        autoLinkSources,
        integrations,
        shownIntegrations,
        unsupportedCount,
        props.syncGroup,
        inventoryComplete,
        props.hasMoreInventory,
        props.loadingMoreInventory,
        props.supplementalRows,
        props.targetOffline,
        props.virtualized,
        showMachinePrivacy,
    ]);

    const requestMoreInventory = React.useCallback(() => {
        if (!props.hasMoreInventory || props.loadingMoreInventory) return;
        void props.onLoadMoreInventory?.();
    }, [
        props.hasMoreInventory,
        props.loadingMoreInventory,
        props.onLoadMoreInventory,
    ]);
    const handleViewableItemsChanged = React.useCallback(({
        viewableItems,
    }: Readonly<{ viewableItems: readonly ViewToken[] }>) => {
        if (viewableItems.some((token) => (
            (token.item as ExternalSessionsIntegrationVirtualizedRow | undefined)?.kind
                === 'inventory_continuation'
        ))) {
            requestMoreInventory();
        }
    }, [requestMoreInventory]);

    const renderAutoLinkSource = (source: ExternalSessionsAutoLinkSourceDescriptor) => {
        const sourceKey = autoLinkSourceKey(source);
        const pending = pendingKeys.has(`${sourceKey}:auto_link`);
        const title = t('externalSessions.settingsAgentAutoLinkTitle', {
            agent: props.agentTitle ?? source.agentTitle,
        });
        return (
            <Item
                key={sourceKey}
                testID="settings-external-sessions-auto-link-source"
                title={title}
                subtitle={source.sourceDisplayLabel && props.machineName
                    ? t('externalSessions.settingsAutoLinkSourceOn', { source: source.sourceDisplayLabel, machine: props.machineName })
                    : source.sourceDisplayLabel ?? t('externalSessions.settingsAutoLinkSubtitle')}
                loading={pending}
                disabled={!source.canChange || pending}
                rightElement={(
                    <Switch
                        testID="settings-external-sessions-auto-link-toggle"
                        accessibilityLabel={title}
                        accessibilityHint={t('externalSessions.settingsAutoLinkHint')}
                        value={source.enabled}
                        disabled={!source.canChange || pending}
                        onValueChange={(enabled) => {
                            void runAutoLinkChange(source, enabled);
                        }}
                    />
                )}
                rightElementOutsidePressable
                showChevron={false}
                onPress={() => {
                    void runAutoLinkChange(source, !source.enabled);
                }}
            />
        );
    };
    const renderVirtualizedRow = React.useCallback(({
        item,
    }: Readonly<{ item: ExternalSessionsIntegrationVirtualizedRow }>) => {
        if (item.kind === 'supplemental') return item.render();
        if (item.kind === 'integrations_offline') return <IntegrationsOfflineGroup />;
        if (item.kind === 'sync_group' && props.syncGroup) {
            // The account preference and each source's automatic adding are one section (providers-gaps r1 es-b).
            return (
                <ItemGroup title={props.syncGroup.title} description={props.syncGroup.description}>
                    {props.syncGroup.lead}
                    {(autoLinkSources ?? []).map(renderAutoLinkSource)}
                </ItemGroup>
            );
        }
        if (item.kind === 'unsupported_fold') {
            return <ItemGroup virtualizedSegment={{ first: false, last: true }}>{unsupportedFold}</ItemGroup>;
        }
        if (item.kind === 'integrations_empty') {
            return (
                <ItemGroup
                    title={t('externalSessions.settingsIntegrationsGroupTitle')}
                    description={item.last ? t('externalSessions.settingsIntegrationsFooter') : undefined}
                    virtualizedSegment={{ first: true, last: item.last }}
                >
                    <Item
                        testID="settings-external-sessions-integrations-unavailable"
                        mode="info"
                        title={t('externalSessions.settingsIntegrationsUnavailableTitle')}
                        subtitle={t('externalSessions.settingsIntegrationsUnavailableSubtitle')}
                        showChevron={false}
                    />
                </ItemGroup>
            );
        }
        if (item.kind === 'inventory_continuation') {
            return (
                <ItemGroup
                    description={t('externalSessions.settingsIntegrationsFooter')}
                    virtualizedSegment={{ first: false, last: true }}
                >
                    <Item
                        testID="settings-external-sessions-inventory-continuation"
                        mode={!props.loadingMoreInventory && props.onLoadMoreInventory
                            ? 'interactive'
                            : 'info'}
                        title={props.loadingMoreInventory
                            ? t('externalSessions.settingsIntegrationInventoryLoadingTitle')
                            : t('externalSessions.browseLoadMore')}
                        subtitle={t('externalSessions.settingsIntegrationInventoryLoadingSubtitle')}
                        loading={props.loadingMoreInventory}
                        showChevron={false}
                        onPress={!props.loadingMoreInventory && props.onLoadMoreInventory
                            ? requestMoreInventory
                            : undefined}
                    />
                </ItemGroup>
            );
        }
        if (item.kind === 'privacy') {
            return (
                <ItemGroup title={t('externalSessions.settingsPrivacyGroupTitle')}>
                    <Item
                        testID="settings-external-sessions-integration-privacy"
                        mode="info"
                        title={t('externalSessions.settingsPrivacyTitle')}
                        subtitle={t('externalSessions.settingsPrivacySubtitle')}
                        showChevron={false}
                    />
                </ItemGroup>
            );
        }
        if (item.kind === 'diagnostic') {
            const diagnostic = readExternalSessionsIntegrationDiagnostic(item.integration);
            if (!diagnostic) return null;
            return (
                <PluginDiagnosticsSection
                    title={`${item.integration.agentTitle} · ${t('externalSessions.settingsIntegrationNeedsAttentionTitle')}`}
                    diagnostics={[{
                        code: diagnostic.code,
                        message: resolveDiagnosticMessage(diagnostic),
                    }]}
                    testIDPrefix={`settings-external-sessions-integration-${item.integration.key}.diagnostic`}
                />
            );
        }
        if (item.kind === 'auto_link_chunk') {
            return (
                <ItemGroup
                    title={item.first ? t('externalSessions.settingsAutoLinkGroupTitle') : undefined}
                    description={item.last ? t('externalSessions.settingsAutoLinkGroupFooter') : undefined}
                    virtualizedSegment={{ first: item.first, last: item.last }}
                >
                    {item.sources.map(renderAutoLinkSource)}
                </ItemGroup>
            );
        }

        return (
            <ItemGroup
                title={item.first ? monitoringTitle : undefined}
                description={item.first && props.machineName ? t('externalSessions.settingsMonitoringGroupDescription')
                    : item.last && !props.machineName ? t('externalSessions.settingsIntegrationsFooter') : undefined}
                virtualizedSegment={{ first: item.first, last: item.last }}
            >
                {item.integrations.map((integration) => (
                    <IntegrationMonitoringRow key={integration.key} integration={integration} operations={operations}
                        pendingKeys={pendingKeys} disabled={inventoryActionsDisabled || pendingKeysRef.current.has(integration.key)}
                        onAction={runAction} />
                ))}
            </ItemGroup>
        );
    }, [
        operations,
        unsupportedFold,
        renderAutoLinkSource,
        monitoringTitle,
        autoLinkSources,
        props.syncGroup,
        props.machineName,
        inventoryActionsDisabled,
        pendingKeys,
        props.agentTitle,
        props.loadingMoreInventory,
        props.onLoadMoreInventory,
        requestMoreInventory,
        runAction,
        runAutoLinkChange,
        theme.colors.accent.blue,
        theme.colors.state.danger.foreground,
        theme.colors.text.secondary,
    ]);

    if (props.virtualized) {
        const inventoryAnnouncementElement = showInventoryStatus && props.inventoryState ? (
                <View
                    testID="settings-external-sessions-inventory-announcement"
                    accessibilityRole={props.inventoryState.status === 'loading' ? 'text' : 'alert'}
                    accessibilityLiveRegion={props.inventoryState.status === 'loading' ? 'polite' : 'assertive'}
                    {...({
                        role: props.inventoryState.status === 'loading' ? 'status' : 'alert',
                        'aria-live': props.inventoryState.status === 'loading' ? 'polite' : 'assertive',
                    } as Record<string, unknown>)}
                >
                    <ItemGroup title={t('externalSessions.settingsIntegrationsGroupTitle')}>
                        <Item
                            testID="settings-external-sessions-inventory-status"
                            mode={props.inventoryState.status !== 'loading' && props.onRetryInventory
                                ? 'interactive'
                                : 'info'}
                            title={inventoryTitle ?? t('externalSessions.settingsIntegrationInventoryErrorTitle')}
                            subtitle={inventorySubtitle ?? t('externalSessions.settingsIntegrationInventoryErrorSubtitle')}
                            loading={props.inventoryState.status === 'loading'}
                            showChevron={false}
                            onPress={props.inventoryState.status !== 'loading' && props.onRetryInventory
                                ? () => void props.onRetryInventory?.()
                                : undefined}
                        />
                    </ItemGroup>
                </View>
            ) : null;
        return (
            <View
                ref={sectionFocusFallbackRef}
                testID="settings-external-sessions-focus-fallback"
                accessible
                accessibilityLabel={t('externalSessions.settingsIntegrationsGroupTitle')}
                style={{
                    flex: 1,
                    ...sectionFallbackRing,
                }}
                {...(Platform.OS === 'web' ? {
                    role: 'region',
                    tabIndex: -1,
                    onFocus: () => setSectionFallbackFocused(true),
                    onBlur: () => setSectionFallbackFocused(false),
                } : {})}
            >
                <VirtualizedItemList
                    testID="settings-external-sessions-virtualized-list"
                    data={virtualizedRows}
                    keyExtractor={(item) => item.key}
                    renderItem={renderVirtualizedRow}
                    ListHeaderComponent={(
                        <>
                            {props.virtualizedHeader}
                            {inventoryAnnouncementElement}
                        </>
                    )}
                    initialNumToRender={6}
                    maxToRenderPerBatch={4}
                    windowSize={7}
                    estimatedItemSize={120}
                    maintainVisibleContentPosition
                    onEndReached={requestMoreInventory}
                    onEndReachedThreshold={0.5}
                    onViewableItemsChanged={handleViewableItemsChanged}
                />
            </View>
        );
    }

    return (
        <View
            ref={sectionFocusFallbackRef}
            testID="settings-external-sessions-focus-fallback"
            accessible
            accessibilityLabel={t('externalSessions.settingsIntegrationsGroupTitle')}
            style={sectionFallbackRing}
            {...(Platform.OS === 'web' ? {
                role: 'region',
                tabIndex: -1,
                onFocus: () => setSectionFallbackFocused(true),
                onBlur: () => setSectionFallbackFocused(false),
            } : {})}
        >
            {showInventoryStatus && props.inventoryState ? (
                    <View
                        testID="settings-external-sessions-inventory-announcement"
                        accessibilityRole={props.inventoryState.status === 'loading' ? 'text' : 'alert'}
                        accessibilityLiveRegion={props.inventoryState.status === 'loading' ? 'polite' : 'assertive'}
                        {...({
                            role: props.inventoryState.status === 'loading' ? 'status' : 'alert',
                            'aria-live': props.inventoryState.status === 'loading' ? 'polite' : 'assertive',
                        } as Record<string, unknown>)}
                    >
                        <ItemGroup title={t('externalSessions.settingsIntegrationsGroupTitle')}>
                            <Item
                                testID="settings-external-sessions-inventory-status"
                                mode={
                                    props.inventoryState.status !== 'loading'
                                        && props.onRetryInventory
                                        ? 'interactive'
                                        : 'info'
                                }
                                title={inventoryTitle ?? t('externalSessions.settingsIntegrationInventoryErrorTitle')}
                                subtitle={inventorySubtitle ?? t('externalSessions.settingsIntegrationInventoryErrorSubtitle')}
                                loading={props.inventoryState.status === 'loading'}
                                showChevron={false}
                                onPress={
                                    props.inventoryState.status !== 'loading' && props.onRetryInventory
                                        ? () => {
                                            void props.onRetryInventory?.();
                                        }
                                        : undefined
                                }
                            />
                        </ItemGroup>
                    </View>
                ) : null}
            {integrations === null ? (props.targetOffline ? <IntegrationsOfflineGroup /> : null) : (
                <ItemGroup
                    title={t('externalSessions.settingsIntegrationsGroupTitle')}
                    description={t('externalSessions.settingsIntegrationsFooter')}
                >
                    {integrations.length === 0 && inventoryComplete ? (
                        <Item
                            testID="settings-external-sessions-integrations-unavailable"
                            mode="info"
                            title={t('externalSessions.settingsIntegrationsUnavailableTitle')}
                            subtitle={t('externalSessions.settingsIntegrationsUnavailableSubtitle')}
                            showChevron={false}
                        />
                    ) : (shownIntegrations ?? []).map((integration) => (
                        <IntegrationMonitoringRow key={integration.key} integration={integration} operations={operations}
                            pendingKeys={pendingKeys} disabled={inventoryActionsDisabled || pendingKeysRef.current.has(integration.key)}
                            onAction={runAction} />
                    ))}
                    {unsupportedFold}
                    {props.hasMoreInventory || props.loadingMoreInventory ? (
                        <Item
                            testID="settings-external-sessions-inventory-continuation"
                            mode={!props.loadingMoreInventory && props.onLoadMoreInventory
                                ? 'interactive'
                                : 'info'}
                            title={props.loadingMoreInventory
                                ? t('externalSessions.settingsIntegrationInventoryLoadingTitle')
                                : t('externalSessions.browseLoadMore')}
                            subtitle={t('externalSessions.settingsIntegrationInventoryLoadingSubtitle')}
                            loading={props.loadingMoreInventory}
                            showChevron={false}
                            onPress={!props.loadingMoreInventory && props.onLoadMoreInventory
                                ? () => void props.onLoadMoreInventory?.()
                                : undefined}
                        />
                    ) : null}
                </ItemGroup>
            )}
            {integrations?.map((integration) => {
                const diagnostic = readExternalSessionsIntegrationDiagnostic(integration);
                return diagnostic ? (
                    <PluginDiagnosticsSection
                        key={integration.key}
                        title={`${integration.agentTitle} · ${t('externalSessions.settingsIntegrationNeedsAttentionTitle')}`}
                        diagnostics={[{
                            code: diagnostic.code,
                            message: resolveDiagnosticMessage(diagnostic),
                        }]}
                        testIDPrefix={`settings-external-sessions-integration-${integration.key}.diagnostic`}
                    />
                ) : null;
            })}

            {autoLinkSources && autoLinkSources.length > 0 ? (
                <ItemGroup
                    title={t('externalSessions.settingsAutoLinkGroupTitle')}
                    description={t('externalSessions.settingsAutoLinkGroupFooter')}
                >
                    {autoLinkSources.map(renderAutoLinkSource)}
                </ItemGroup>
            ) : null}

            {showMachinePrivacy && !props.syncGroup ? <ItemGroup title={t('externalSessions.settingsPrivacyGroupTitle')}>
                <Item
                    testID="settings-external-sessions-integration-privacy"
                    mode="info"
                    title={t('externalSessions.settingsPrivacyTitle')}
                    subtitle={t('externalSessions.settingsPrivacySubtitle')}
                    showChevron={false}
                />
            </ItemGroup> : null}
        </View>
    );
});
