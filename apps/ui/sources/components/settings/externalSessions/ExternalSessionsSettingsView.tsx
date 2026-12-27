import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { readExternalSessionsSettingsV1 } from '@happier-dev/protocol/sessions/external/followLifecycleV1';
import { readExternalSessionFollowStatusV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';

import { resolveAgentCatalogProjection } from '@/agents/backendCatalog/agentCatalogProjection';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { DAEMON_AGENT_CATALOG_SECTIONS } from '@/agents/backendCatalog/agentCatalogSections';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { MachineAdministrationTargetSelector } from '@/components/settings/machines/MachineAdministrationTargetSelector';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { PlanFootnote, PlanFootnotes } from '@/components/settings/plans/PlanFootnote';
import { PageFrame } from '@/components/ui/layout/PageFrame';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { SettingRow } from '@/components/settings/shell/SettingRow';
import { EXTERNAL_SESSIONS_SETTINGS } from '@/components/settings/externalSessions/externalSessionsSettings';
import { Modal } from '@/modal';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import {
    readExternalSessionFollowPolicy,
} from '@/sync/domains/session/external/externalSessionFollowMetadata';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readExternalSessionLink } from '@/sync/domains/session/external/readExternalSessionLink';
import { resolveExternalSessionFollowFailureMessageKey, setExternalSessionFollowPolicy, useExternalSessionFollowPolicyIntent } from '@/components/sessions/external/follow/setExternalSessionFollowPolicy';
import { useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import {
    useMachineAdministrationTargetSelection,
    type MachineAdministrationTargetSelectionV1,
} from '@/sync/domains/machines/administration/useTargetSelection';
import { isMachineAdministrationExecutionTargetCurrent } from '@/sync/domains/machines/administration/operationCurrentness';
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import { useActiveServerAccountScope, useSessionRowFacts, useSetting, useActiveMachineFacts } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import type { SessionRecordingVisibility } from '@/sync/domains/session/listing/recordingPrivacy';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { t } from '@/text';
import { isMachineSelectableForFleet } from '@/sync/domains/machines/administration/fleetUnion';
import { resolveMachinePickerPresence, type MachinePickerPresence } from '@/sync/domains/machines/identity/resolveMachinePickerPresence';
import { useMachineReachabilityRevision } from '@/sync/domains/machines/reachability/useMachineReachabilityRevision';
import { useMachinePresenceNowMs } from '@/hooks/machine/useMachinePresenceNowMs';
import { supportsExternalSessionBackgroundFollow } from '@/components/sessions/external/browse/resolveExternalSessionBrowseSourceOptions';
import {
    ExternalSessionsIntegrationSection,
    type ExternalSessionsSettingsSupplementalRow,
} from './ExternalSessionsIntegrationSection';
import { useExternalSessionsIntegrationController } from './externalSessionsIntegrationController';
import { useExternalSessionsAutoLinkSources } from './useExternalSessionsAutoLinkSources';
import { useRestartFollowSetting } from './useRestartFollowSetting';
import type {
    ExternalSessionsAutoLinkSourceDescriptor,
    ExternalSessionsIntegrationDescriptor,
    ExternalSessionsIntegrationOperations,
} from './externalSessionsIntegrationModel';

type ExternalFollowSessionLink = NonNullable<ReturnType<typeof readExternalSessionLink>>;
type ExternalFollowSessionFact = readonly [
    id: string,
    serverId: string | undefined,
    link: ExternalFollowSessionLink,
    enabled: boolean,
    name: string,
];

type FollowRow = Readonly<{
    session: Readonly<{ id: string; serverId: string | undefined }>;
    link: ExternalFollowSessionLink;
    title: string;
    enabled: boolean;
    status:
        | 'disabled'
        | 'paused'
        | 'reacquiring'
        | 'active'
        | 'error'
        | 'machine_offline'
        | 'unsupported'
        | 'unknown';
    canChange: boolean;
}>;

function resolveFollowStatusSubtitle(status: FollowRow['status']): string {
    switch (status) {
        case 'disabled':
            return t('externalSessions.followStatusDisabled');
        case 'paused':
            return t('externalSessions.followStatusPaused');
        case 'reacquiring':
            return t('externalSessions.followStatusReacquiring');
        case 'active':
            return t('externalSessions.followStatusActive');
        case 'error':
            return t('externalSessions.followStatusError');
        case 'machine_offline':
            return t('externalSessions.followStatusMachineOffline');
        case 'unsupported':
            return t('externalSessions.followStatusUnsupported');
        case 'unknown':
            return t('externalSessions.followStatusUnknown');
    }
}

function projectExternalFollowSession(session: Session): ExternalFollowSessionFact | null {
    const metadata = readSessionOwnerMetadataView(session);
    const link = readExternalSessionLink(metadata);
    if (!link) return null;
    const enabled = readExternalSessionFollowPolicy(metadata) === 'background_follow';
    return [session.id, session.serverId, link, enabled, getSessionName(session)] as const;
}

function buildFollowRows(
    sessionFacts: readonly ExternalFollowSessionFact[],
    machinePresenceById: ReadonlyMap<string, Readonly<{ presence: MachinePickerPresence; canChange: boolean }>>,
    isRecordingVisible: SessionRecordingVisibility,
): FollowRow[] {
    const rows: FollowRow[] = [];
    for (const [id, serverId, link, enabled, name] of sessionFacts) {
        const machine = machinePresenceById.get(link.machineId);
        const status = machine?.presence.status === 'offline'
            ? 'machine_offline'
            : machine?.presence.status !== 'online' ? 'unknown'
                : readExternalSessionFollowStatusV1(link.followStatusV1)?.status ?? 'unknown';
        const title = isRecordingVisible({ sessionId: id, serverId }) ? name : t('session.untitled');
        rows.push({
            session: { id, serverId },
            link,
            title,
            enabled,
            status,
            canChange: machine?.canChange === true,
        });
    }
    return rows;
}

const ExternalSessionFollowItem = React.memo(function ExternalSessionFollowItem(props: Readonly<{
    row: FollowRow;
    mutationStatus: 'error' | 'unsupported' | undefined;
    onSetEnabled: (row: FollowRow, enabled: boolean) => Promise<void>;
    /**
     * Owned by the enclosing ItemGroup, which is the only place that knows whether this
     * row ends the group or only ends one virtualized chunk of it. Forwarding it is not
     * optional: `Item` defaults to drawing a divider, so a wrapper that swallows the prop
     * draws one under the group's true last row and loses the group's authority entirely.
     */
    showDivider?: boolean;
}>) {
    const link = props.row.link;
    const desiredPolicy = useExternalSessionFollowPolicyIntent(props.row.session.serverId ?? null, link);
    const enabled = desiredPolicy === null ? props.row.enabled : desiredPolicy === 'background_follow';
    const daemonMergedProjection = useDaemonMergedProjectionInputs({
        machineId: link.machineId,
        serverId: props.row.session.serverId ?? null,
        enabled: true,
        sections: DAEMON_AGENT_CATALOG_SECTIONS,
    });
    const capabilityPhase = daemonMergedProjection.phase;
    const supportsBackgroundFollow = capabilityPhase === 'ready'
        && supportsExternalSessionBackgroundFollow({
            providerId: link.agentId,
            source: link.source,
            projection: daemonMergedProjection.inputs?.pluginProjectionV2,
        });

    const machineName = useServerScopedMachineLabel(props.row.session.serverId ?? null, link.machineId);
    if (!enabled && capabilityPhase === 'ready' && !supportsBackgroundFollow) {
        return (
            <Item
                testID={`settings-external-sessions-follow-item-${props.row.session.id}`}
                mode="info"
                {...(props.showDivider === undefined ? {} : { showDivider: props.showDivider })}
                title={props.row.title}
                subtitle={resolveFollowStatusSubtitle('unsupported')}
                showChevron={false}
            />
        );
    }

    const status = props.mutationStatus ?? props.row.status;
    // Until the current trusted plugin generation answers, the row keeps the
    // stored policy as last-known information but must not advertise a
    // capability nobody has declared yet: fail closed, truthfully. A pending
    // projection shows its in-flight state; a failed projection says the
    // status cannot be verified instead of leaving an enabled-looking control.
    const capabilityPending = capabilityPhase === 'loading' || capabilityPhase === 'idle';
    const capabilityUnavailable = capabilityPhase === 'error' || capabilityPhase === 'unsupported';
    const disabled = !props.row.canChange
        || (!enabled && (capabilityPending || capabilityUnavailable || props.mutationStatus === 'unsupported'));
    // Each synced session says where it syncs from (providers-gaps r1 es-b): "Syncing · MacBook Pro".
    const statusLine = capabilityUnavailable ? resolveFollowStatusSubtitle('unknown')
        : status === 'machine_offline' && machineName ? t('externalSessions.followStatusPausedOffline', { machine: machineName })
            : machineName && (status === 'active' || status === 'paused' || status === 'reacquiring')
                ? `${resolveFollowStatusSubtitle(status)} · ${machineName}` : resolveFollowStatusSubtitle(status);
    return (
        <Item
            testID={`settings-external-sessions-follow-item-${props.row.session.id}`}
            {...(props.showDivider === undefined ? {} : { showDivider: props.showDivider })}
            title={props.row.title}
            subtitle={statusLine}
            loading={!enabled && capabilityPending}
            disabled={disabled}
            rightElement={(
                <Switch
                    testID={`settings-external-sessions-follow-toggle-${props.row.session.id}`}
                    accessibilityLabel={props.row.title}
                    accessibilityHint={t('externalSessions.settingsFollowToggleHint')}
                    value={enabled}
                    disabled={disabled}
                    onValueChange={(enabled) => {
                        if (disabled) return;
                        void props.onSetEnabled(props.row, enabled);
                    }}
                />
            )}
            rightElementOutsidePressable
            showChevron={false}
            onPress={() => {
                if (disabled) return;
                void props.onSetEnabled(props.row, !enabled);
            }}
        />
    );
});

export type ExternalSessionsSettingsViewProps = Readonly<{
    integrationInventoryEnabled?: boolean;
    administrationTargetSelection?: MachineAdministrationTargetSelectionV1;
    integrations?: readonly ExternalSessionsIntegrationDescriptor[] | null;
    autoLinkSources?: readonly ExternalSessionsAutoLinkSourceDescriptor[] | null;
    integrationOperations?: ExternalSessionsIntegrationOperations | null;
}>;

export const ExternalSessionsSettingsView = React.memo(function ExternalSessionsSettingsView(
    props: ExternalSessionsSettingsViewProps,
) {
    const machines = useActiveMachineFacts();
    const accountScope = useActiveServerAccountScope();
    const followApproval = useActionApprovalContinuation({
        scopeKey: JSON.stringify([accountScope?.serverId ?? null, accountScope?.accountId ?? null]),
        serverId: accountScope?.serverId ?? '', onExecuted: () => {},
    });
    const reachabilityRevision = useMachineReachabilityRevision(accountScope !== null, accountScope ?? undefined);
    const nowMs = useMachinePresenceNowMs(machines);
    const externalSessionFacts = useSessionRowFacts(projectExternalFollowSession);
    const isRecordingVisible = useSessionRecordingVisibility();
    const backendEnabledByTargetKey = useSetting('backendEnabledByTargetKey');
    const rawSettings = useSetting('externalSessionsSettingsV1');
    const expectedSettingsScope = useAccountSettingsScope();
    const settings = readExternalSessionsSettingsV1(rawSettings) ?? {
        v: 1 as const,
        keepPassivelyFollowingAfterRestart: false,
        autoLinkSourcePolicies: [],
    };
    const machinePresenceById = React.useMemo(
        () => new Map(machines.map((machine) => [machine.id, {
            presence: resolveMachinePickerPresence(machine, nowMs, accountScope),
            canChange: isMachineSelectableForFleet(accountScope, machine, nowMs),
        }])),
        [machines, accountScope, reachabilityRevision, nowMs],
    );
    const rows = React.useMemo(
        () => buildFollowRows(externalSessionFacts, machinePresenceById, isRecordingVisible),
        [externalSessionFacts, machinePresenceById, isRecordingVisible],
    );
    const defaultTargetSelection = useMachineAdministrationTargetSelection(
        MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.externalSessions,
        { enabled: props.administrationTargetSelection === undefined },
    );
    const administrationTargetSelection = props.administrationTargetSelection ?? defaultTargetSelection;
    const executionTarget = administrationTargetSelection.resolveExecutionTarget();
    const router = useRouter();
    const { theme } = useUnistyles();
    const targetMachineName = useServerScopedMachineLabel(executionTarget?.serverId ?? null, executionTarget?.machine.id ?? null);
    const localHistoryHref = executionTarget && canManageMachine(executionTarget.machine)
        ? machinePageHref({
            door: 'rail',
            target: { machineId: executionTarget.machine.id, serverId: executionTarget.serverId },
            tab: { id: 'storage', page: 'agentSessions' },
        })
        : null;
    const isExecutionTargetCurrent = React.useCallback(() => {
        if (!executionTarget) return false;
        return isMachineAdministrationExecutionTargetCurrent({
            expectedTarget: executionTarget,
            resolveCurrentTarget: administrationTargetSelection.resolveExecutionTarget,
        });
    }, [administrationTargetSelection.resolveExecutionTarget, executionTarget]);
    const daemonMergedProjection = useDaemonMergedProjectionInputs({
        machineId: executionTarget?.machine.id ?? null,
        serverId: executionTarget?.serverId ?? null,
        enabled: executionTarget !== null,
        sections: DAEMON_AGENT_CATALOG_SECTIONS,
    });
    const daemonMergedProjectionInputs = daemonMergedProjection.phase === 'ready'
        ? daemonMergedProjection.inputs
        : null;
    const projectedExternalSessionAgents = React.useMemo(() => {
        const pluginProjection = daemonMergedProjectionInputs?.pluginProjectionV2;
        if (!pluginProjection) return [];
        const enabledAgentIds = Object.keys(pluginProjection.agentsById);
        return Object.entries(pluginProjection.agentsById).flatMap(([agentId, entry]) => {
            const externalSessions = entry.externalSessions;
            if (!externalSessions || externalSessions.generation !== pluginProjection.generation) {
                return [];
            }
            const projection = resolveAgentCatalogProjection(agentId, {
                enabledAgentIds,
                backendEnabledByTargetKey,
                mergedProviderProjectionById:
                    daemonMergedProjectionInputs?.mergedProviderProjectionById ?? null,
                mergedBackendProjectionById:
                    daemonMergedProjectionInputs?.mergedBackendProjectionById ?? null,
            });
            return [{
                agent: externalSessions.agent,
                agentTitle: projection.title,
            }];
        });
    }, [
        backendEnabledByTargetKey,
        daemonMergedProjectionInputs?.mergedBackendProjectionById,
        daemonMergedProjectionInputs?.mergedProviderProjectionById,
        daemonMergedProjectionInputs?.pluginProjectionV2,
    ]);
    const integrationController = useExternalSessionsIntegrationController({
        machineId: executionTarget?.machine.id ?? null,
        serverId: executionTarget?.serverId ?? null,
        projectionGeneration: `${
            daemonMergedProjectionInputs?.pluginProjectionV2?.generation ?? 'unavailable'
        }:${executionTarget?.machine.daemonStateVersion ?? 0}`,
        agent: null,
        knownAgents: projectedExternalSessionAgents,
        includeAutoLinkSources: administrationTargetSelection.selectedTargetServerMatchesActiveAccount,
        // The inventory is read per projection generation. Reading it before the target's projection
        // settles would read once as `unavailable` and again when the projection arrives.
        enabled: props.integrationInventoryEnabled === true
            && props.integrations === undefined
            && executionTarget !== null
            && daemonMergedProjection.phase !== 'idle'
            && daemonMergedProjection.phase !== 'loading',
        isExecutionTargetCurrent,
    });
    const autoLinkMachineId = administrationTargetSelection.selectedTarget?.machineId;
    const autoLinkSources = useExternalSessionsAutoLinkSources({
        rawSettings,
        knownAgents: projectedExternalSessionAgents,
        inventory: integrationController.autoLinkSources,
        inventoryDiagnostic: integrationController.inventoryState.autoLinkSourceDiagnostic,
        enabled: administrationTargetSelection.selectedTargetServerMatchesActiveAccount && autoLinkMachineId !== undefined,
        ...(autoLinkMachineId ? { scope: { machineId: autoLinkMachineId } } : {}),
    });
    const presentationActiveSignal = useLayoutPresentationSignal();
    const followControllerRef = React.useRef<AbortController | null>(null);
    React.useEffect(() => {
        // Presentation only starts and stops this work: a subscription, so a show/hide renders nothing here.
        const start = (presentationActive: boolean): (() => void) | void => {
            const controller = new AbortController();
            followControllerRef.current = controller;
            if (!presentationActive) controller.abort();
            return () => controller.abort();
        };
        let current = presentationActiveSignal.get();
        let stop = start(current);
        const unsubscribe = presentationActiveSignal.subscribe(() => {
            if (presentationActiveSignal.get() === current) return;
            current = presentationActiveSignal.get();
            stop?.();
            stop = start(current);
        });
        return () => { unsubscribe(); stop?.(); };
    }, [expectedSettingsScope, presentationActiveSignal]);
    const [mutationStatusBySessionId, setMutationStatusBySessionId] = React.useState<
        ReadonlyMap<string, 'error' | 'unsupported'>
    >(() => new Map());
    const { enabled: restartFollowEnabled, setEnabled: setRestartFollowEnabled } =
        useRestartFollowSetting(settings.keepPassivelyFollowingAfterRestart);

    const setSessionFollowEnabled = React.useCallback(async (row: FollowRow, enabled: boolean) => {
        const signal = followControllerRef.current?.signal;
        if (!signal || signal.aborted) return;
        const link = row.link;
        if (
            !row.canChange
            || (!row.enabled && mutationStatusBySessionId.get(row.session.id) === 'unsupported')
        ) return;

        // One shared operation owner with the session header action. It
        // fences the settlement on the exact link identity and the active
        // Account lifetime, so a stale settlement never publishes into a
        // successor Account or a relinked session; only a current outcome
        // is allowed to touch this surface's state.
        const outcome = await setExternalSessionFollowPolicy({
            sessionId: row.session.id,
            serverId: row.session.serverId ?? null,
            link,
            policy: enabled ? 'background_follow' : 'attached_only',
            registerApproval: followApproval.requestApproval,
            signal,
        });
        if (outcome.kind === 'stale') return;
        if (outcome.kind !== 'applied') {
            const mutationStatus = outcome.kind === 'refused' && outcome.reason === 'unsupported'
                ? 'unsupported'
                : 'error';
            setMutationStatusBySessionId((current) => {
                const next = new Map(current);
                next.set(row.session.id, mutationStatus);
                return next;
            });
            await Modal.alert(
                t('common.error'),
                t(resolveExternalSessionFollowFailureMessageKey(outcome)),
            );
            return;
        }
        setMutationStatusBySessionId((current) => {
            if (!current.has(row.session.id)) return current;
            const next = new Map(current);
            next.delete(row.session.id);
            return next;
        });
    }, [followApproval.requestApproval, mutationStatusBySessionId]);

    // "Keep sessions in sync": the restart preference, then each source's automatic adding (the section adds those rows).
    const syncGroup = React.useMemo(() => ({
        title: t('externalSessions.settingsFollowGroupTitle'),
        description: t('externalSessions.settingsRestoreFooter'),
        lead: (
            <SettingRow
                testID="settings-external-sessions-restore-item"
                setting={EXTERNAL_SESSIONS_SETTINGS.settings.keepFollowingAfterRestart}
                subtitle={t('externalSessions.settingsRestoreEnabledSubtitle')}
                rightElement={(
                    <Switch
                        testID="settings-external-sessions-restore-toggle"
                        accessibilityLabel={t('externalSessions.settingsRestoreTitle')}
                        value={restartFollowEnabled}
                        onValueChange={setRestartFollowEnabled}
                    />
                )}
                rightElementOutsidePressable
                showChevron={false}
                onPress={() => setRestartFollowEnabled(!restartFollowEnabled)}
            />
        ),
    }), [restartFollowEnabled, setRestartFollowEnabled]);
    const supplementalRows = React.useMemo<readonly ExternalSessionsSettingsSupplementalRow[]>(() => {
        const result: ExternalSessionsSettingsSupplementalRow[] = [];

        const followChunkSize = 12;
        for (let offset = 0; offset < Math.max(rows.length, 1); offset += followChunkSize) {
            const isFirst = offset === 0;
            const isLast = offset + followChunkSize >= rows.length;
            const chunk = rows.slice(offset, offset + followChunkSize);
            result.push({
                key: `active-follows:${offset}`,
                render: () => (
                    <ItemGroup
                        title={isFirst ? t('externalSessions.settingsActiveFollowsGroupTitle') : undefined}
                        titleAccessory={isFirst && rows.length > 0 ? <Text variant="meta" style={{ color: theme.colors.text.secondary }}>
                            {String(rows.length)}</Text> : undefined}
                        description={isFirst ? t('externalSessions.settingsActiveFollowsFooter') : undefined}
                        virtualizedSegment={{ first: isFirst, last: isLast }}
                    >
                        {chunk.length === 0 ? (
                            <Item
                                testID="settings-external-sessions-follow-empty"
                                mode="info"
                                title={t('externalSessions.settingsActiveFollowsEmptyTitle')}
                                subtitle={t('externalSessions.settingsActiveFollowsEmptySubtitle')}
                                showChevron={false}
                            />
                        ) : chunk.map((row) => (
                            <ExternalSessionFollowItem
                                key={row.session.id}
                                row={row}
                                mutationStatus={mutationStatusBySessionId.get(row.session.id)}
                                onSetEnabled={setSessionFollowEnabled}
                            />
                        ))}
                    </ItemGroup>
                ),
            });
        }

        if (localHistoryHref) result.push({
            key: 'local-history',
            render: () => (
                <ItemGroup>
                    <Item testID="settings-external-sessions-local-history"
                        icon={<Icon name="folder-open" size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
                        title={targetMachineName
                            ? t('externalSessions.settingsSessionFilesTitle', { machine: targetMachineName })
                            : t('machineStorage.localHistory.title')}
                        subtitle={t('externalSessions.settingsSessionFilesSubtitle')}
                        onPress={() => router.push(localHistoryHref)} />
                </ItemGroup>
            ),
        });
        // One quiet line closes the page: what Happier reads (lab es-b), in place of the Privacy and How it works sections.
        result.push({
            key: 'privacy-footnote',
            render: () => (
                <PageFrame content="column">
                    <PlanFootnotes>
                        <PlanFootnote icon="lock" testID="settings-external-sessions-privacy-footnote">
                            {t('externalSessions.settingsPrivacySubtitle')}
                        </PlanFootnote>
                    </PlanFootnotes>
                </PageFrame>
            ),
        });
        return result;
    }, [
        localHistoryHref,
        targetMachineName,
        theme.colors.text.secondary,
        mutationStatusBySessionId,
        router,
        rows,
        setRestartFollowEnabled,
        setSessionFollowEnabled,
        restartFollowEnabled,
    ]);

    return (
        <ExternalSessionsIntegrationSection
            virtualized
            virtualizedHeader={(
                <>
                <SettingsPageHeader
                    description={t('externalSessions.settingsEntrySubtitle')}
                    actions={(
                        <MachineAdministrationTargetSelector
                            selection={administrationTargetSelection}
                            testIDPrefix="settings-external-sessions-target"
                            presentation="chip"
                        />
                    )}
                />
                </>
            )}
            integrations={props.integrations === undefined
                ? integrationController.integrations
                : props.integrations}
            autoLinkSources={props.autoLinkSources === undefined
                ? autoLinkSources
                : props.autoLinkSources}
            machineId={administrationTargetSelection.selectedTarget?.machineId ?? null}
            agent={null}
            targetOffline={administrationTargetSelection.state.kind === 'offline'}
            operations={props.integrationOperations === undefined
                ? integrationController.operations
                : props.integrationOperations}
            inventoryState={props.integrations === undefined
                ? integrationController.inventoryState
                : undefined}
            onRetryInventory={props.integrations === undefined
                ? integrationController.retryInventory
                : null}
            hasMoreInventory={props.integrations === undefined
                ? integrationController.hasMoreInventory
                : false}
            loadingMoreInventory={props.integrations === undefined
                ? integrationController.loadingMoreInventory
                : false}
            onLoadMoreInventory={props.integrations === undefined
                ? integrationController.loadMoreInventory
                : null}
            supplementalRows={supplementalRows}
            syncGroup={syncGroup}
            machineName={targetMachineName}
        />
    );
});

export default ExternalSessionsSettingsView;
