import { useCurrentUiContextLocalCommands, type CurrentUiContextLocalCommand } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import * as React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useNewSessionEntryRouter as useRouter } from '@/components/sessions/new/navigation/newSessionEntry';
import { useUnistyles } from 'react-native-unistyles';
import type {
    ReadWorkspaceSyncFileResultV1,
    WorkspaceSyncConflictInspectRpcResultV1,
    WorkspaceSyncConflictResolutionV1,
    WorkspaceSyncConflictResolutionResultV1,
    WorkspaceSyncEntryExpectationV1,
    WorkspaceSyncPathSelectionV1,
} from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { areWorkspaceSyncEntryExpectationsEqual } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';

import { DiffViewer } from '@/components/ui/code/diff/DiffViewer';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useItemSubtitleTextStyle } from '@/components/ui/lists/ItemSubtitleText';
import { ItemGroupRowPositionBoundary } from '@/components/ui/lists/ItemGroupRowPosition';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { useFloatingChromeClearance } from '@/components/ui/layout/useFloatingChromeClearance';
import { VirtualizedList } from '@/components/ui/lists/virtualized/VirtualizedList';
import type { VirtualizedListRef } from '@/components/ui/lists/virtualized/virtualizedListTypes';
import { StartEllipsisText } from '@/components/ui/text/StartEllipsisText';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { t } from '@/text';
import { restoreFocusToBestTarget, type FocusReturnTarget } from '@/keyboard/focusReturn';
import { inspectWorkspaceSyncConflict, resolveWorkspaceSyncConflict } from '@/sync/ops/workspaceSync';
import {
    getWorkspaceSyncConflictSnapshot,
    loadMoreWorkspaceSyncConflicts,
    refreshWorkspaceSyncConflicts,
    subscribeWorkspaceSyncConflicts,
} from '@/sync/domains/sessionHandoff/workspaceSyncConflictStore';
import { projectLoadedWorkspaceSyncConflicts, buildReviewedWorkspaceSyncResolution, isReviewedWorkspaceSyncResolutionCurrent, resolveWorkspaceSyncComparisonText } from '@/sync/domains/sessionHandoff/workspaceSyncConflictReviewModel';
import { resolveWorkspaceSyncStatusScope, resolveWorkspaceSyncSummaryStateLabel } from '@/sync/domains/sessionHandoff/useWorkspaceSyncRelationshipSummaries';
import { refreshWorkspaceSyncStatuses } from '@/sync/domains/sessionHandoff/workspaceSyncStatusStore';
import { nameWorkspaceSyncFoldersApart } from '@/sync/domains/sessionHandoff/workspaceSyncRelationshipModel';
import { formatWorkspaceSyncRelationshipTitle, presentWorkspaceSyncFailure, readWorkspaceSyncErrorCode, resolveWorkspaceSyncErrorTranslationKey, resolveWorkspaceSyncModeTranslationKey, type WorkspaceSyncFailurePresentation } from '@/sync/domains/sessionHandoff/workspaceSyncPresentation';
import { useNamedWorkspaceSyncSummaries } from './useNamedWorkspaceSyncSummaries';
import { useLocalDaemonControl } from '@/components/settings/machines/localControl/useLocalDaemonControl';
import { openSessionAuthoringSeed } from '@/sync/ops/actions/openSessionAuthoringSeed';
import { buildNewSessionLaunchRouteParams } from '@/components/sessions/new/navigation/newSessionRouteParams';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { VIEWPORT_CLASS_MIN_EDGE_BREAKPOINTS_PX } from '@/utils/platform/viewportClass';

export function usesWorkspaceSyncSplitComparison(width: number): boolean {
    return width >= VIEWPORT_CLASS_MIN_EDGE_BREAKPOINTS_PX.expandedMin;
}

export type WorkspaceSyncConflictDetailsResource = Readonly<{
    kind: 'workspaceSyncConflicts';
    hubWorkspaceRefId: string;
    workspaceRefId: string;
    controllerMachineId: string;
    serverId?: string | null;
    initialPath?: string;
    initialRelationshipId?: string;
}>;

export function readWorkspaceSyncConflictDetailsResource(value: unknown): WorkspaceSyncConflictDetailsResource | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const allowed = new Set(['kind', 'hubWorkspaceRefId', 'workspaceRefId', 'controllerMachineId', 'serverId', 'initialPath', 'initialRelationshipId']);
    if (Object.keys(value).some((key) => !allowed.has(key))) return null;
    const candidate = value as Partial<Record<keyof WorkspaceSyncConflictDetailsResource, unknown>>;
    if (candidate.kind !== 'workspaceSyncConflicts'
        || typeof candidate.hubWorkspaceRefId !== 'string' || !candidate.hubWorkspaceRefId.trim()
        || typeof candidate.workspaceRefId !== 'string' || !candidate.workspaceRefId.trim()
        || typeof candidate.controllerMachineId !== 'string' || !candidate.controllerMachineId.trim()
        || (candidate.serverId != null && typeof candidate.serverId !== 'string')
        || (candidate.initialPath !== undefined && typeof candidate.initialPath !== 'string')
        || (candidate.initialRelationshipId !== undefined && typeof candidate.initialRelationshipId !== 'string')) return null;
    return candidate as WorkspaceSyncConflictDetailsResource;
}

function entryLabel(entry: WorkspaceSyncEntryExpectationV1): string {
    switch (entry.kind) {
        case 'file': return `${t('workspaceSync.conflictKind.file')} · ${entry.executable ? t('workspaceSync.review.executable') : t('workspaceSync.review.regular')} · ${entry.size} B`;
        case 'symlink': return `${t('workspaceSync.conflictKind.symlink')} · ${entry.target}`;
        case 'directory': return t('workspaceSync.conflictKind.directory');
        case 'missing': return t('workspaceSync.conflictKind.missing');
    }
}

function previewLabel(preview: ReadWorkspaceSyncFileResultV1 | null): string {
    if (!preview) return t('workspaceSync.previewUnavailable');
    switch (preview.status) {
        case 'text': return t('workspaceSync.fileState.text');
        case 'binary': return t('workspaceSync.fileState.binary');
        case 'too_large': return t('workspaceSync.fileState.tooLarge');
        case 'missing': return t('workspaceSync.fileState.missing');
        case 'changed': return t('workspaceSync.fileState.changed');
    }
}

type ConflictFailure = Readonly<{
    message: string;
    technicalDetails?: WorkspaceSyncFailurePresentation['technicalDetails'];
}>;

type SelectedPreview = Readonly<{
    phase: 'idle' | 'loading' | 'refreshing' | 'ready' | 'error';
    value: ReadWorkspaceSyncFileResultV1 | null;
    failure?: ConflictFailure;
}>;

function ConflictFailureNotice(props: Readonly<{ failure: ConflictFailure; testID: string }>) {
    return <>
        <Text accessibilityLiveRegion="polite">{props.failure.message}</Text>
        {props.failure.technicalDetails?.length ? <ItemGroupRowPositionBoundary>
            <TechnicalDetailsDisclosure testID={props.testID} title={t('approvals.technicalDetails')}
                lines={props.failure.technicalDetails} />
        </ItemGroupRowPositionBoundary> : null}
    </>;
}

export function useSelectedPreview(input: Readonly<{
    controllerMachineId: string;
    serverId?: string | null;
    path: string | null;
    workspaceRefId: string | null;
    entry: WorkspaceSyncEntryExpectationV1 | null;
    inspection?: WorkspaceSyncConflictInspectRpcResultV1 | null;
}>): SelectedPreview {
    const retry = React.useRef<(() => void) | null>(null);
    const previousInspection = React.useRef(input.inspection);
    const [state, setState] = React.useState<(SelectedPreview & Readonly<{ key: string; identity: string }>) | null>(null);
    const identity = input.path && input.workspaceRefId
        ? JSON.stringify([input.controllerMachineId, input.serverId, input.path, input.workspaceRefId]) : null;
    const key = input.path && input.workspaceRefId && input.entry?.kind === 'file'
        ? JSON.stringify([input.controllerMachineId, input.serverId, input.path, input.workspaceRefId, input.entry])
        : null;
    React.useEffect(() => {
        if (!key || !identity || !input.path || !input.workspaceRefId || !input.entry) return;
        const { path, workspaceRefId, entry } = input;
        const controller = new AbortController();
        let current = true;
        const load = () => {
            setState((previous) => ({ key, identity,
                phase: previous?.identity === identity && previous.value ? 'refreshing' : 'loading',
                value: previous?.identity === identity ? previous.value : null,
            }));
            void inspectWorkspaceSyncConflict({
                controllerMachineId: input.controllerMachineId,
                serverId: input.serverId,
                signal: controller.signal,
                request: {
                    workspaceRefId,
                    path,
                    preview: { workspaceRefId, expected: entry },
                },
            }).then((result) => {
                if (!current) return;
                const preview = result.versions.find((version) => version.preview?.workspaceRefId === workspaceRefId)?.preview?.preview ?? null;
                setState((previous) => ({ key, identity, phase: preview ? 'ready' : 'error',
                    value: preview ?? (previous?.identity === identity ? previous.value : null) }));
            }, (error: unknown) => {
                if (!current) return;
                const failure = presentWorkspaceSyncFailure(error);
                setState((previous) => ({ key, identity, phase: 'error',
                    value: previous?.identity === identity ? previous.value : null,
                    ...(failure ? { failure } : {}),
                }));
            });
        };
        retry.current = load;
        load();
        return () => { retry.current = null; current = false; controller.abort(); };
    }, [input.controllerMachineId, input.path, input.serverId, input.workspaceRefId, identity, key]);
    React.useEffect(() => {
        if (previousInspection.current === input.inspection) return;
        previousInspection.current = input.inspection;
        if (input.inspection && state?.key === key && state.phase === 'error') retry.current?.();
    }, [input.inspection, key, state]);
    if (!key) return { phase: 'idle', value: null };
    if (state?.key === key) return state;
    return state?.identity === identity && state.value
        ? { phase: 'refreshing', value: state.value }
        : { phase: 'loading', value: null };
}

function resultLabel(status: WorkspaceSyncConflictResolutionResultV1['endpoints'][number]['status']): string {
    switch (status) {
        case 'applied': return t('workspaceSync.review.applied');
        case 'applied_paused': return t('workspaceSync.review.appliedPaused');
        case 'changed': return t('workspaceSync.review.changed');
        case 'offline': return t('workspaceSync.review.offline');
        case 'cancelled': return t('workspaceSync.review.cancelled');
        case 'unknown': return t('workspaceSync.review.unknown');
        case 'failed': return t('workspaceSync.review.failed');
        case 'recovery_needed': return t('workspaceSync.review.recoveryNeeded');
    }
}

function preservationResultLabel(status: NonNullable<WorkspaceSyncConflictResolutionResultV1['preserved']>[number]['outcome']['status']): string {
    if (status === 'preserved') return t('workspaceSync.review.preserved');
    if (status === 'already_present') return t('workspaceSync.review.alreadyPresent');
    if (status === 'not_started') return t('workspaceSync.review.notStarted');
    return resultLabel(status);
}

function selectionLabel(decision: WorkspaceSyncPathSelectionV1): string {
    if (decision.status === 'included') return t('workspaceSync.review.selectionIncluded');
    const reasonKey = {
        repository_metadata: 'workspaceSync.review.reasonRepositoryMetadata',
        submodule: 'workspaceSync.review.reasonSubmodule',
        configured_rule: 'workspaceSync.review.reasonConfiguredRule',
        git_ignore: 'workspaceSync.review.reasonGitIgnore',
        endpoint_unavailable: 'workspaceSync.review.reasonEndpointUnavailable',
        selection_unavailable: 'workspaceSync.review.reasonSelectionUnavailable',
    } as const;
    return `${t(decision.status === 'excluded' ? 'workspaceSync.review.selectionExcluded' : 'workspaceSync.review.selectionUnknown')} · ${t(reasonKey[decision.reason])}`;
}

/** A version's folder path on one line of its row: the end always shows. */
function VersionFolderPath(props: Readonly<{ path: string }>) {
    return <StartEllipsisText style={useItemSubtitleTextStyle()}>{props.path}</StartEllipsisText>;
}

function WorkspaceSyncRecoveryLocation(props: Readonly<{
    path: string;
    serverId?: string | null;
    machineId: string | null;
    machineLabel: string;
}>) {
    const actionExecution = useMountedActionExecution(props.serverId);
    const localMachineId = useLocalDaemonControl().status?.machineId ?? null;
    const canReveal = isDesktopHost() && localMachineId !== null && localMachineId === props.machineId;
    return <View style={{ gap: 8 }}>
        <Item title={t('workspaceSync.review.recoveryNeeded')}
            subtitle={`${props.machineLabel} · ${props.path}`} copy={props.path} subtitleLines={0} showChevron={false} />
        {canReveal ? <RoundButton size="normal" display="inverted" title={t('workspaceSync.legacyRecovery.openFolder')}
            onPress={() => { void actionExecution.execute('relay.runtime.open_path', { path: props.path }); }} /> : null}
    </View>;
}

export const WorkspaceSyncConflictDetailsView = React.memo(function WorkspaceSyncConflictDetailsView(props: Readonly<{
    resource: WorkspaceSyncConflictDetailsResource;
    approvedRequest?: WorkspaceSyncConflictResolutionV1;
    reportedOutcome?: WorkspaceSyncConflictResolutionResultV1;
    embedded?: boolean;
}>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const { summaries } = useNamedWorkspaceSyncSummaries(props.resource.hubWorkspaceRefId, props.resource.serverId ?? undefined);
    const relationshipKey = summaries.map((summary) => [
        summary.relationshipId,
        summary.relationship.controllerMachineId,
        summary.alpha.workspaceRef?.serverId ?? summary.beta.workspaceRef?.serverId ?? '',
    ].join(':')).join('\u0000');
    const scopes = React.useMemo(() => summaries.map(resolveWorkspaceSyncStatusScope), [relationshipKey]);
    const currentControllerMachineId = scopes[0]?.controllerMachineId ?? props.resource.controllerMachineId;
    const currentServerId = scopes[0]?.serverId ?? props.resource.serverId;
    const [conflictsRevision, rerender] = React.useReducer((value: number) => value + 1, 0);
    const [paneWidth, setPaneWidth] = React.useState(0);
    const splitComparison = usesWorkspaceSyncSplitComparison(paneWidth) && !props.embedded;
    const [selectedPath, setSelectedPath] = React.useState<string | null>(props.approvedRequest?.path ?? props.resource.initialPath ?? null);
    const inspectionScopeKey = JSON.stringify([
        currentControllerMachineId, currentServerId, props.resource.hubWorkspaceRefId, props.resource.workspaceRefId,
        summaries.map((summary) => [
            summary.relationshipId, summary.relationship.updatedAtMs, summary.relationship.mode,
            summary.relationship.contentPolicy.policyDigest, summary.relationship.enabled,
            summary.alpha.workspaceRef?.machineId, summary.alpha.workspaceRef?.serverId, summary.alpha.workspaceRef?.rootPath,
            summary.beta.workspaceRef?.machineId, summary.beta.workspaceRef?.serverId, summary.beta.workspaceRef?.rootPath,
        ]),
    ]);
    const [inspection, setInspection] = React.useState<Readonly<{ scopeKey: string; value: WorkspaceSyncConflictInspectRpcResultV1 }> | null>(null);
    const [inspectionState, setInspectionState] = React.useState<
        | Readonly<{ phase: 'idle' | 'loading' | 'ready' }>
        | Readonly<{ phase: 'error'; scopeKey: string; path: string; failure: ConflictFailure }>
    >({ phase: 'idle' });
    const inspectionPhase = inspectionState.phase;
    const inspectionFailure = inspectionState.phase === 'error'
        && inspectionState.scopeKey === inspectionScopeKey && inspectionState.path === selectedPath
        ? inspectionState.failure : null;
    const [inspectionRevision, refreshInspection] = React.useReducer((value: number) => value + 1, 0);
    const [sourceWorkspaceRefId, setSourceWorkspaceRefId] = React.useState<string | null>(props.approvedRequest?.source.workspaceRefId ?? null);
    const [selectedTargetWorkspaceRefIds, setSelectedTargetWorkspaceRefIds] = React.useState<readonly string[] | null>(
        props.approvedRequest?.targets.map((target) => target.workspaceRefId) ?? null,
    );
    const [compareWorkspaceRefId, setCompareWorkspaceRefId] = React.useState<string | null>(null);
    const [outcome, setOutcome] = React.useState<WorkspaceSyncConflictResolutionResultV1 | null>(null);
    const visibleOutcome = props.reportedOutcome ?? outcome;
    const [resolveError, setResolveError] = React.useState<ConflictFailure | null>(null);
    const [resolving, setResolving] = React.useState(false);
    const [actionPhase, setActionPhase] = React.useState<'requesting_approval' | 'applying' | null>(null);
    const [reinspectingTerminal, setReinspectingTerminal] = React.useState(false);
    const reinspectAfterTerminalRef = React.useRef(false);
    const activeScopeKeyRef = React.useRef(inspectionScopeKey);
    const previousScopeKeyRef = React.useRef(inspectionScopeKey);
    activeScopeKeyRef.current = inspectionScopeKey;
    const [diagnosticsExpanded, setDiagnosticsExpanded] = React.useState(false);
    const actionRef = React.useRef<FocusReturnTarget>(null);
    const rowFocusRef = React.useRef<FocusReturnTarget>(null);
    const returnToRowRef = React.useRef(false);
    const returnedPathRef = React.useRef<string | null>(null);
    const listRef = React.useRef<VirtualizedListRef | null>(null);
    const listScrollOffsetRef = React.useRef(0);
    const resolutionControllerRef = React.useRef<AbortController | null>(null);

    React.useEffect(() => {
        setResolving(false);
        setActionPhase(null);
        return () => resolutionControllerRef.current?.abort();
    }, [inspectionScopeKey, selectedPath]);

    React.useEffect(() => {
        if (previousScopeKeyRef.current === inspectionScopeKey) return;
        previousScopeKeyRef.current = inspectionScopeKey;
        reinspectAfterTerminalRef.current = false;
        setReinspectingTerminal(false);
        setOutcome(null);
        setResolveError(null);
        setResolving(false);
        setActionPhase(null);
        setSourceWorkspaceRefId(props.approvedRequest?.source.workspaceRefId ?? null);
        setSelectedTargetWorkspaceRefIds(props.approvedRequest?.targets.map((target) => target.workspaceRefId) ?? null);
        setCompareWorkspaceRefId(null);
    }, [inspectionScopeKey, props.approvedRequest]);

    React.useEffect(() => {
        const unsubscribers = scopes.map((scope) => {
            const unsubscribe = subscribeWorkspaceSyncConflicts(scope, rerender);
            void refreshWorkspaceSyncConflicts(scope).catch(() => undefined);
            return unsubscribe;
        });
        return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
    }, [scopes]);

    const { snapshots, projection } = React.useMemo(() => {
        const snapshots = scopes.map((scope) => ({ scope, snapshot: getWorkspaceSyncConflictSnapshot(scope) }));
        const projection = projectLoadedWorkspaceSyncConflicts({
            relationships: scopes.map((scope) => ({ relationshipId: scope.relationshipId, controllerMachineId: scope.controllerMachineId })),
            pages: snapshots.flatMap(({ scope, snapshot }) => snapshot.list ? [{
                relationshipId: scope.relationshipId,
                page: {
                    status: 'page' as const,
                    relationshipId: scope.relationshipId,
                    totalCount: snapshot.list.totalCount,
                    nextCursor: snapshot.nextCursor,
                    conflicts: snapshot.list.conflicts,
                },
            }] : []),
        });
        return { snapshots, projection };
    }, [scopes, conflictsRevision]);
    const invalidated = snapshots.some(({ snapshot }) => snapshot.invalidated || snapshot.phase === 'error');
    const selectedRow = projection.rows.find((row) => row.path === selectedPath);

    React.useEffect(() => {
        if (selectedPath || !returnToRowRef.current) return;
        returnToRowRef.current = false;
        let cancelled = false;
        let frame: number | null = null;
        void Promise.resolve(listRef.current?.scrollToOffset({ offset: listScrollOffsetRef.current, animated: false })).then(() => {
            if (cancelled) return;
            frame = requestAnimationFrame(() => {
                restoreFocusToBestTarget(rowFocusRef);
                returnedPathRef.current = null;
            });
        });
        return () => {
            cancelled = true;
            if (frame !== null) cancelAnimationFrame(frame);
        };
    }, [selectedPath]);

    React.useEffect(() => {
        if (!selectedPath) return;
        const controller = new AbortController();
        let current = true;
        setInspectionState({ phase: 'loading' });
        void inspectWorkspaceSyncConflict({
            controllerMachineId: currentControllerMachineId,
            serverId: currentServerId,
            signal: controller.signal,
            request: { workspaceRefId: props.resource.workspaceRefId, path: selectedPath },
        }).then((result) => {
            if (!current) return;
            setInspection({ scopeKey: inspectionScopeKey, value: result });
            setInspectionState({ phase: 'ready' });
            if (reinspectAfterTerminalRef.current) {
                reinspectAfterTerminalRef.current = false;
                setReinspectingTerminal(false);
                setOutcome(null);
                setResolveError(null);
            }
        }, (error: unknown) => {
            if (!current) return;
            setInspectionState({ phase: 'error', scopeKey: inspectionScopeKey, path: selectedPath,
                failure: presentWorkspaceSyncFailure(error) ?? { message: t('workspaceSync.review.inspectionUnavailable') },
            });
            if (reinspectAfterTerminalRef.current) {
                reinspectAfterTerminalRef.current = false;
                setReinspectingTerminal(false);
            }
        });
        return () => { current = false; controller.abort(); };
    }, [currentControllerMachineId, currentServerId, props.resource.workspaceRefId, selectedPath, inspectionRevision, inspectionScopeKey]);

    const currentInspection = inspection?.scopeKey === inspectionScopeKey && inspection.value.path === selectedPath
        ? inspection.value : null;
    const versionIds = currentInspection?.versions.flatMap((version) => version.endpointWorkspaceRefIds) ?? [];
    const sourceId = props.approvedRequest?.source.workspaceRefId ?? sourceWorkspaceRefId ?? versionIds[0] ?? null;
    const defaultCompareId = currentInspection?.versions.find((version) => !version.endpointWorkspaceRefIds.includes(sourceId ?? ''))
        ?.endpointWorkspaceRefIds[0] ?? null;
    const compareId = compareWorkspaceRefId && compareWorkspaceRefId !== sourceId
        ? compareWorkspaceRefId
        : defaultCompareId;
    const sourceVersion = currentInspection?.versions.find((version) => version.endpointWorkspaceRefIds.includes(sourceId ?? '')) ?? null;
    const compareVersion = currentInspection?.versions.find((version) => version.endpointWorkspaceRefIds.includes(compareId ?? '')) ?? null;
    const eligibleTargetIds = currentInspection?.endpoints.filter((endpoint) => endpoint.outcome === 'observed'
        && endpoint.observation && endpoint.workspaceRefId !== sourceId && sourceVersion
        && !areWorkspaceSyncEntryExpectationsEqual(endpoint.observation, sourceVersion.entry))
        .map((endpoint) => endpoint.workspaceRefId) ?? [];
    const targetIds = selectedTargetWorkspaceRefIds
        ?? (currentInspection?.endpoints.length === 2 && eligibleTargetIds.length === 1 ? eligibleTargetIds : []);
    const sourcePreview = useSelectedPreview({
        controllerMachineId: currentControllerMachineId, serverId: currentServerId,
        path: selectedPath, workspaceRefId: sourceId, entry: sourceVersion?.entry ?? null, inspection: currentInspection,
    });
    const comparePreview = useSelectedPreview({
        controllerMachineId: currentControllerMachineId, serverId: currentServerId,
        path: selectedPath, workspaceRefId: compareId, entry: compareVersion?.entry ?? null, inspection: currentInspection,
    });

    const endpointFor = (workspaceRefId: string) => summaries.flatMap((summary) => [summary.alpha, summary.beta])
        .find((endpoint) => endpoint.workspaceRefId === workspaceRefId);
    const selectedAgentServerId = sourceId ? endpointFor(sourceId)?.workspaceRef?.serverId : null;
    const accountBindings = useServerCredentialAccountScopeBindings([selectedAgentServerId]);
    const accountBinding = accountBindings.values().next().value;
    const folderNames = React.useMemo(() => nameWorkspaceSyncFoldersApart(summaries.flatMap(({ alpha, beta }) => [alpha, beta])), [summaries]);
    const onItsMachine = (workspaceRefId: string, folder: string | undefined) => {
        const endpoint = endpointFor(workspaceRefId);
        return endpoint ? [endpoint.machineName ?? endpoint.workspaceRef?.machineId, folder].filter(Boolean).join(' · ')
            : props.approvedRequest ? t('common.unavailable') : workspaceRefId;
    };
    // The page tells folders apart by their short name; a confirmation, an Agent and a screen reader get the whole path.
    const endpointName = (workspaceRefId: string) => onItsMachine(workspaceRefId, folderNames.get(workspaceRefId));
    const endpointLabel = (workspaceRefId: string) => onItsMachine(workspaceRefId, endpointFor(workspaceRefId)?.label);
    const endpointRoot = (workspaceRefId: string) => endpointFor(workspaceRefId)?.workspaceRef?.rootPath ?? null;
    const consequenceLines = (consequence: Readonly<{
        propagatingToWorkspaceRefIds: readonly string[];
        unverifiedPropagationToWorkspaceRefIds?: readonly string[];
    }>, name = endpointName) => consequence.propagatingToWorkspaceRefIds.length === 0
        && !consequence.unverifiedPropagationToWorkspaceRefIds?.length
        ? [t('workspaceSync.review.localOnly')]
        : [
        ...(consequence.propagatingToWorkspaceRefIds.length ? [t('workspaceSync.review.propagationExpected', {
            names: consequence.propagatingToWorkspaceRefIds.map(name).join(', '),
        })] : []),
        ...(consequence.unverifiedPropagationToWorkspaceRefIds?.length ? [t('workspaceSync.review.propagationUnverified', {
            names: consequence.unverifiedPropagationToWorkspaceRefIds.map(name).join(', '),
        })] : []),
        ];
    const relationshipLabel = (relationshipId: string) => {
        const summary = summaries.find((candidate) => candidate.relationshipId === relationshipId);
        return summary
            ? `${endpointName(summary.alpha.workspaceRefId)} ${summary.relationship.mode === 'keep_both_in_sync' ? '↔' : '→'} ${endpointName(summary.beta.workspaceRefId)}`
            : relationshipId;
    };
    const askAgent = () => {
        if (!currentInspection || !selectedPath || !sourceId || !accountBinding?.isCurrent()) return;
        const selected = endpointFor(sourceId)?.workspaceRef;
        if (!selected?.machineId || !selected.rootPath || !selected.serverId) return;
        const versions = currentInspection.versions.map((version) =>
            `${version.endpointWorkspaceRefIds.map(endpointLabel).join(' · ')} — ${entryLabel(version.entry)}`).join('\n');
        openSessionAuthoringSeed({
            seed: {
                prompt: t('workspaceSync.review.askAgentPrompt', { path: selectedPath, versions }),
                placement: { kind: 'exactTarget', serverId: selected.serverId, machineId: selected.machineId, directory: selected.rootPath },
            },
            accountLifetime: accountBinding,
            scope: accountBinding.scope,
            isCurrent: () => accountBinding.isCurrent(),
            navigateToNewSession: ({ draftId, machineId, directory, spawnServerId, worktree }) => {
                router.push({ pathname: '/new', params: {
                    ...buildNewSessionLaunchRouteParams({ draftId, machineId, directory, targetServerId: spawnServerId, worktree }),
                } });
            },
        });
    };
    const comparisonText = sourceVersion && compareVersion
        ? resolveWorkspaceSyncComparisonText({
            left: sourceVersion.entry, right: compareVersion.entry,
            leftPreview: sourcePreview.value, rightPreview: comparePreview.value,
        }) : null;
    const relationshipIds = scopes.map((scope) => scope.relationshipId);
    const approvedCurrent = !props.approvedRequest || Boolean(currentInspection
        && relationshipIds.length === props.approvedRequest.relationshipIds.length
        && relationshipIds.every((id) => props.approvedRequest?.relationshipIds.includes(id))
        && isReviewedWorkspaceSyncResolutionCurrent(currentInspection, props.approvedRequest));
    const refresh = () => {
        void Promise.all(scopes.map((scope) => refreshWorkspaceSyncConflicts(scope).catch(() => undefined)));
        void refreshWorkspaceSyncStatuses(scopes).catch(() => undefined);
        if (selectedPath) refreshInspection();
    };
    const resolve = async (workspaceRefId: string, strategy: WorkspaceSyncConflictResolutionV1['strategy']) => {
        if (!currentInspection || resolving || inspectionPhase !== 'ready' || scopes.length === 0) return;
        const requestedScopeKey = inspectionScopeKey;
        const request = buildReviewedWorkspaceSyncResolution({
            inspection: currentInspection, sourceWorkspaceRefId: workspaceRefId,
            selectedTargetWorkspaceRefIds: targetIds, relationshipIds, strategy,
        });
        if (!request) return;
        const untouched = currentInspection.endpoints.filter((endpoint) => endpoint.workspaceRefId !== request.source.workspaceRefId
            && !request.targets.some((target) => target.workspaceRefId === endpoint.workspaceRefId));
        const reviewedTargets = request.targets.map((target) => `${endpointLabel(target.workspaceRefId)} · ${entryLabel(target.expected)}`);
        const preserved = request.strategy === 'keep_both' ? request.alternatives.flatMap((alternative) => [
            `${endpointLabel(alternative.source.workspaceRefId)} · ${entryLabel(alternative.source.expected)} → ${endpointLabel(alternative.destination.workspaceRefId)} · ${alternative.destination.path}`,
            ...consequenceLines(alternative.consequence, endpointLabel),
        ]) : [];
        resolutionControllerRef.current?.abort();
        const controller = new AbortController();
        resolutionControllerRef.current = controller;
        const isCurrentRequest = () => !controller.signal.aborted
            && resolutionControllerRef.current === controller && activeScopeKeyRef.current === requestedScopeKey;
        const confirmed = await Modal.confirm(
            t('workspaceSync.review.confirmTitle'),
            [request.path, `${endpointLabel(workspaceRefId)} · ${entryLabel(request.source.expected)}`, ...reviewedTargets, ...preserved,
                ...untouched.map((endpoint) => `${endpointLabel(endpoint.workspaceRefId)} · ${t(endpoint.outcome === 'observed'
                    ? 'workspaceSync.review.notSelected' : 'workspaceSync.review.notReviewed')}`),
                ...(untouched.some((endpoint) => endpoint.outcome !== 'observed') ? [t('workspaceSync.review.confirmScope')] : [])].join('\n'),
            { cancelText: t('common.cancel'), confirmText: t(strategy === 'keep_both' ? 'workspaceSync.review.keepAlternatives' : 'workspaceSync.review.useVersion'), destructive: true, focusReturnRef: actionRef },
        );
        if (!confirmed || !isCurrentRequest()) return;
        setResolving(true);
        setActionPhase('requesting_approval');
        setResolveError(null);
        try {
            const result = await resolveWorkspaceSyncConflict({
                controllerMachineId: currentControllerMachineId,
                serverId: currentServerId,
                signal: controller.signal,
                request,
                onPhase: phase => { if (isCurrentRequest()) setActionPhase(phase); },
            });
            if (!isCurrentRequest()) return;
            setOutcome(result);
            // Keep the reviewed comparison after a refusal. Inspect current versions can replace it.
            if (result.endpoints.some((endpoint) => endpoint.status !== 'failed') || result.preserved?.length) refresh();
        } catch (error: unknown) {
            if (!isCurrentRequest()) return;
            const code = readWorkspaceSyncErrorCode(error);
            const failure = presentWorkspaceSyncFailure(error);
            setResolveError({
                message: code === 'conflict_changed' ? t('workspaceSync.resolve.changedBody')
                    : failure?.message ?? t('errors.operationFailed'),
                technicalDetails: failure?.technicalDetails,
            });
            if (code === 'conflict_changed') refresh();
        } finally {
            if (isCurrentRequest()) {
                setResolving(false);
                setActionPhase(null);
            }
        }
    };

    const canResolve = scopes.length > 0 && inspectionPhase === 'ready' && !outcome && !resolveError;
    const selectedResolution = currentInspection && sourceId
        ? buildReviewedWorkspaceSyncResolution({ inspection: currentInspection, sourceWorkspaceRefId: sourceId,
            selectedTargetWorkspaceRefIds: targetIds, relationshipIds }) : null;
    const selectedKeepAlternatives = currentInspection && sourceId
        ? buildReviewedWorkspaceSyncResolution({ inspection: currentInspection, sourceWorkspaceRefId: sourceId,
            selectedTargetWorkspaceRefIds: targetIds, relationshipIds, strategy: 'keep_both' }) : null;
    const backToConflicts = () => {
        returnToRowRef.current = true;
        returnedPathRef.current = selectedPath;
        rowFocusRef.current = null;
        setSelectedPath(null);
    };
    const chooseSource = (id: string) => {
        setSourceWorkspaceRefId(id);
        setSelectedTargetWorkspaceRefIds((previous) => previous?.filter((targetId) => targetId !== id) ?? null);
    };
    const toggleTarget = (workspaceRefId: string) => {
        setSelectedTargetWorkspaceRefIds((previous) => {
            const current = previous ?? targetIds;
            return current.includes(workspaceRefId) ? current.filter((id) => id !== workspaceRefId) : [...current, workspaceRefId];
        });
    };
    const canAskAgent = Boolean(accountBinding?.isCurrent() && sourceId && endpointFor(sourceId)?.workspaceRef?.rootPath);
    const draftCommands: CurrentUiContextLocalCommand[] = [];
    if (selectedPath) {
        if (!props.approvedRequest) draftCommands.push({ key: 'back', title: t('common.back'), invoke: backToConflicts });
        if (currentInspection) {
            for (const version of currentInspection.versions) {
                const id = sourceId && version.endpointWorkspaceRefIds.includes(sourceId) ? sourceId : version.endpointWorkspaceRefIds[0]!;
                if (!props.approvedRequest) draftCommands.push({ key: `source:${id}`,
                    title: `${t('workspaceSync.review.versions')}: ${version.endpointWorkspaceRefIds.map(endpointName).join(' · ')}`,
                    invoke: () => chooseSource(id) });
            }
            for (const version of currentInspection.versions) {
                const id = version.endpointWorkspaceRefIds[0]!;
                if (currentInspection.versions.length > 2 && !version.endpointWorkspaceRefIds.includes(sourceId ?? '')) {
                    draftCommands.push({ key: `compare:${id}`, title: t('workspaceSync.review.compareNamedVersion', { name: endpointName(id) }),
                        invoke: () => setCompareWorkspaceRefId(id) });
                }
            }
            if (!props.approvedRequest && currentInspection.endpoints.length > 2) {
                for (const endpoint of currentInspection.endpoints.filter((endpoint) => endpoint.workspaceRefId !== sourceId)) {
                    if (eligibleTargetIds.includes(endpoint.workspaceRefId) || targetIds.includes(endpoint.workspaceRefId)) {
                        draftCommands.push({ key: `target:${endpoint.workspaceRefId}`, title: `${t('workspaceSync.review.chooseTargets')}: ${endpointName(endpoint.workspaceRefId)}`,
                            invoke: () => toggleTarget(endpoint.workspaceRefId) });
                    }
                }
            }
            if (!props.approvedRequest && sourceId && canAskAgent) draftCommands.push({ key: 'ask-agent', title: t('workspaceSync.review.askAgent'), invoke: askAgent });
        }
    }
    useCurrentUiContextLocalCommands(draftCommands, { contextKey: JSON.stringify([inspectionScopeKey, selectedPath]) });
    const selectedDetail = selectedPath ? (
            <View style={props.embedded ? undefined : { flex: 1 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, padding: theme.space.s12 }}>
                    {!props.approvedRequest ? <IconButton iconName="arrow-left" accessibilityLabel={t('common.back')} onPress={backToConflicts} /> : null}
                    <Text numberOfLines={2} style={{ flex: 1 }}>{selectedPath}</Text>
                    <IconButton iconName="arrow-clockwise" accessibilityLabel={t('workspaceSync.actions.refresh')} onPress={refresh} />
                </View>
                <ScrollView scrollEnabled={!props.embedded} style={props.embedded ? undefined : { flex: 1 }} contentContainerStyle={{ paddingBottom: theme.space.s24 }}>
                    {inspectionPhase === 'loading' ? <Text style={{ padding: theme.space.s16 }}>{t('common.loading')}</Text> : null}
                    {inspectionFailure ? <View style={{ padding: theme.space.s16 }}>
                        <ConflictFailureNotice failure={inspectionFailure} testID="workspace-sync-conflict-inspection-technical-details" />
                    </View> : null}
                    {props.approvedRequest && inspectionPhase === 'ready' && !approvedCurrent ? <Text accessibilityLiveRegion="polite"
                        style={{ padding: theme.space.s16, color: theme.colors.state.warning.textForeground }}>
                        {t('workspaceSync.resolve.changedBody')}
                    </Text> : null}
                    {(!selectedRow && !visibleOutcome) || invalidated || !projection.coverage.complete || !currentInspection?.coverage.complete ? (
                        <Text accessibilityLiveRegion="polite" style={{ padding: theme.space.s16, color: theme.colors.state.warning.textForeground }}>
                            {t('workspaceSync.review.coverageIncomplete')}
                        </Text>
                    ) : null}
                    {props.approvedRequest ? <ItemGroup title={t('approvals.details')}>
                        <Item title={t('workspaceSync.review.useVersion')}
                            subtitle={`${endpointName(props.approvedRequest.source.workspaceRefId)} · ${entryLabel(props.approvedRequest.source.expected)}`}
                            mode="info" />
                        {props.approvedRequest.targets.map((target) => <Item key={target.workspaceRefId}
                            title={endpointName(target.workspaceRefId)} titleLines={0} subtitle={entryLabel(target.expected)} mode="info" />)}
                        {currentInspection?.endpoints.filter((endpoint) => endpoint.workspaceRefId !== props.approvedRequest?.source.workspaceRefId
                            && !props.approvedRequest?.targets.some((target) => target.workspaceRefId === endpoint.workspaceRefId))
                            .map((endpoint) => <Item key={`untouched:${endpoint.workspaceRefId}`}
                                title={endpointName(endpoint.workspaceRefId)} titleLines={0}
                                subtitle={t(endpoint.outcome === 'observed' ? 'workspaceSync.review.notSelected' : 'workspaceSync.review.notReviewed')}
                                mode="info" />)}
                        {props.approvedRequest.strategy === 'keep_both' ? props.approvedRequest.alternatives.map((alternative) => <Item
                            key={`${alternative.source.workspaceRefId}:${alternative.destination.path}`}
                            title={t('workspaceSync.review.preserveAt', { path: alternative.destination.path })}
                            subtitle={[`${endpointName(alternative.source.workspaceRefId)} → ${endpointName(alternative.destination.workspaceRefId)}`,
                                endpointRoot(alternative.destination.workspaceRefId), ...consequenceLines(alternative.consequence)].filter(Boolean).join(' · ')}
                            copy={alternative.destination.path} mode="info" />) : null}
                    </ItemGroup> : null}
                    {currentInspection ? (
                        <>
                            <ItemGroup title={t('workspaceSync.review.versions')}
                                accessibilityRole={props.approvedRequest ? undefined : 'radiogroup'}
                                accessibilityLabel={props.approvedRequest ? undefined : t('workspaceSync.review.versions')}>
                                {currentInspection.versions.map((version) => {
                                    const id = sourceId && version.endpointWorkspaceRefIds.includes(sourceId)
                                        ? sourceId : version.endpointWorkspaceRefIds[0]!;
                                    return <React.Fragment key={id}>
                                        <Item
                                            title={version.endpointWorkspaceRefIds.map(endpointName).join(' · ')} titleLines={0}
                                            // The one place that writes a folder's path, unless its name above is that path.
                                            subtitle={<>
                                                {entryLabel(version.entry)}
                                                {version.endpointWorkspaceRefIds.map((refId) => {
                                                    const path = endpointRoot(refId);
                                                    return path && path !== folderNames.get(refId) ? <VersionFolderPath key={refId} path={path} /> : null;
                                                })}
                                            </>}
                                            subtitleLines={0}
                                            accessibilityLabel={[...version.endpointWorkspaceRefIds.map(endpointLabel), entryLabel(version.entry)].join(' · ')}
                                            selected={props.approvedRequest ? undefined : id === sourceId}
                                            accessibilityRole={props.approvedRequest ? undefined : 'radio'}
                                            accessibilityChecked={props.approvedRequest ? undefined : id === sourceId}
                                            mode={props.approvedRequest ? 'info' : undefined}
                                            onPress={props.approvedRequest ? undefined : () => chooseSource(id)}
                                        />
                                        {currentInspection.versions.length > 2 && !version.endpointWorkspaceRefIds.includes(sourceId ?? '') ? (
                                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8, paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s8 }}>
                                                <RoundButton size="normal" display="inverted"
                                                    title={t('workspaceSync.review.compareNamedVersion', { name: endpointName(id) })}
                                                    onPress={() => setCompareWorkspaceRefId(id)} />
                                            </View>
                                        ) : null}
                                    </React.Fragment>;
                                })}
                            </ItemGroup>
                            {!props.approvedRequest && currentInspection.endpoints.length > 2 ? <ItemGroup title={t('workspaceSync.review.chooseTargets')}>
                                {currentInspection.endpoints.filter((endpoint) => endpoint.workspaceRefId !== sourceId).map((endpoint) => {
                                    const eligible = eligibleTargetIds.includes(endpoint.workspaceRefId);
                                    const selected = targetIds.includes(endpoint.workspaceRefId);
                                    const editable = eligible || selected;
                                    return <Item key={`target:${endpoint.workspaceRefId}`}
                                        title={endpointName(endpoint.workspaceRefId)} titleLines={0}
                                        subtitle={endpoint.observation ? entryLabel(endpoint.observation) : t('workspaceSync.review.notReviewed')}
                                        selected={editable ? selected : undefined}
                                        accessibilityRole={editable ? 'checkbox' : undefined}
                                        accessibilityChecked={editable ? selected : undefined}
                                        mode={editable ? 'interactive' : 'info'}
                                        onPress={editable ? () => toggleTarget(endpoint.workspaceRefId) : undefined} />;
                                })}
                            </ItemGroup> : null}
                            {!props.approvedRequest && currentInspection.endpoints.filter((endpoint) => endpoint.outcome !== 'observed').length > 0 ? <ItemGroup title={t('workspaceSync.review.notReviewed')}>
                                {currentInspection.endpoints.filter((endpoint) => endpoint.outcome !== 'observed').map((endpoint) => <Item
                                    key={`unobserved:${endpoint.workspaceRefId}`}
                                    title={endpointName(endpoint.workspaceRefId)} titleLines={0}
                                    subtitle={t('workspaceSync.review.notReviewed')}
                                    mode="info" />)}
                            </ItemGroup> : null}
                            {compareVersion ? <ItemGroup title={t('workspaceSync.review.comparison')}>
                                <Item title={sourceId ? endpointName(sourceId) : t('workspaceSync.review.unknown')} titleLines={0}
                                    subtitle={sourceVersion ? entryLabel(sourceVersion.entry) : t('workspaceSync.review.unknown')} mode="info"
                                    bottomElement={sourcePreview.failure ? <ConflictFailureNotice failure={sourcePreview.failure}
                                        testID="workspace-sync-conflict-preview-technical-details" /> : null} />
                                <Item title={compareId ? endpointName(compareId) : t('workspaceSync.review.unknown')} titleLines={0}
                                    subtitle={entryLabel(compareVersion.entry)} mode="info"
                                    bottomElement={comparePreview.failure ? <ConflictFailureNotice failure={comparePreview.failure}
                                        testID="workspace-sync-conflict-comparison-technical-details" /> : null} />
                                {sourcePreview.phase === 'refreshing' || comparePreview.phase === 'refreshing'
                                    || (sourcePreview.phase === 'error' && sourcePreview.value)
                                    || (comparePreview.phase === 'error' && comparePreview.value)
                                    ? <Text accessibilityLiveRegion="polite" style={{ paddingHorizontal: theme.space.s16, color: theme.colors.state.warning.textForeground }}>
                                        {t('workspaceSync.previewUnavailable')}
                                    </Text> : null}
                                {comparisonText ? (
                                        <DiffViewer mode="text" filePath={selectedPath} oldText={comparisonText.oldText} newText={comparisonText.newText}
                                            showLineNumbers={true} presentationStyleOverride="unified" />
                                    ) : (
                                        <View style={{ padding: theme.space.s16, gap: theme.space.s8 }}>
                                            <Text>{sourceVersion?.entry.kind === 'file' ? (sourcePreview.phase === 'loading' ? t('common.loading') : previewLabel(sourcePreview.value)) : sourceVersion ? entryLabel(sourceVersion.entry) : t('workspaceSync.review.unknown')}</Text>
                                            <Text>{compareVersion.entry.kind === 'file' ? (comparePreview.phase === 'loading' ? t('common.loading') : previewLabel(comparePreview.value)) : entryLabel(compareVersion.entry)}</Text>
                                        </View>
                                    )}
                            </ItemGroup> : null}
                            {actionPhase ? <Text accessibilityLiveRegion="polite" style={{ paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s12 }}>
                                {t(actionPhase === 'applying' ? 'workspaceSync.review.applying' : 'workspaceSync.review.requestingApproval')}
                            </Text> : null}
                            <ItemGroup title={t('workspaceSync.review.linkDecisions')}>
                                {summaries.map((summary) => <Item key={`policy:${summary.relationshipId}`}
                                    title={relationshipLabel(summary.relationshipId)} titleLines={0}
                                    subtitle={[
                                        t(summary.relationship.contentPolicy.selection === 'git_worktree'
                                            ? 'settingsSession.handoff.contentSelection.gitTitle'
                                            : 'settingsSession.handoff.contentSelection.allFilesTitle'),
                                        ...summary.relationship.contentPolicy.extraIncludePatterns.map((pattern) => t('workspaceSync.review.configuredInclude', { pattern })),
                                        ...summary.relationship.contentPolicy.extraIgnorePatterns.map((pattern) => t('workspaceSync.review.configuredExclude', { pattern })),
                                    ].join(' · ')} subtitleLines={0} mode="info" />)}
                                {currentInspection.endpoints.flatMap((endpoint) => endpoint.selections.map((selection) => (
                                    <Item key={`${endpoint.workspaceRefId}:${selection.relationshipId}:${selection.side}`}
                                        title={endpointName(endpoint.workspaceRefId)} titleLines={0}
                                        subtitle={`${relationshipLabel(selection.relationshipId)} · ${selectionLabel(selection.decision)}`}
                                        subtitleLines={0}
                                        copy={endpointRoot(endpoint.workspaceRefId) ?? undefined} showChevron={false} />
                                )))}
                            </ItemGroup>
                        </>
                    ) : null}
                    {visibleOutcome ? <View accessibilityLiveRegion="polite"><ItemGroup title={t('workspaceSync.review.result')}>
                                {visibleOutcome.endpoints.map((endpoint) => {
                                    const failure = 'errorCode' in endpoint ? presentWorkspaceSyncFailure({ code: endpoint.errorCode }) : null;
                                    return <React.Fragment key={endpoint.workspaceRefId}>
                                        <Item title={endpointName(endpoint.workspaceRefId)} titleLines={0} subtitle={resultLabel(endpoint.status)} mode="info" />
                                        {failure ? <ConflictFailureNotice failure={{
                                            ...failure,
                                            message: failure.code === 'workspace_copy_not_owned'
                                                ? t('workspaceSync.error.requesterAccessUnavailable') : failure.message,
                                        }} testID={`workspace-sync-conflict-endpoint-${endpoint.workspaceRefId}-technical-details`} /> : null}
                                    </React.Fragment>;
                                })}
                                {visibleOutcome.endpoints.flatMap((endpoint) => endpoint.status === 'recovery_needed' ? [
                                    <WorkspaceSyncRecoveryLocation key={`recovery:${endpoint.workspaceRefId}`}
                                        serverId={currentServerId}
                                        path={endpoint.recoveryPath}
                                        machineId={endpointFor(endpoint.workspaceRefId)?.workspaceRef?.machineId ?? null}
                                        machineLabel={endpointName(endpoint.workspaceRefId)} />,
                                ] : [])}
                                {visibleOutcome.preserved?.map((preserved) => <Item key={`preserved:${preserved.alternativeIndex}`}
                                    title={t('workspaceSync.review.preserveAt', { path: preserved.path })}
                                    subtitle={[`${endpointName(preserved.sourceWorkspaceRefId)} → ${endpointName(preserved.destinationWorkspaceRefId)}`,
                                        endpointRoot(preserved.destinationWorkspaceRefId),
                                        preservationResultLabel(preserved.outcome.status),
                                        'errorCode' in preserved.outcome ? preserved.outcome.errorCode : null,
                                        ...consequenceLines(preserved)].filter(Boolean).join(' · ')}
                                    copy={preserved.path} subtitleLines={0} mode="info" />)}
                                {visibleOutcome.preserved?.flatMap((preserved) => preserved.outcome.status === 'recovery_needed' ? [
                                    <WorkspaceSyncRecoveryLocation key={`preserved-recovery:${preserved.alternativeIndex}`}
                                        serverId={currentServerId}
                                        path={preserved.outcome.recoveryPath}
                                        machineId={endpointFor(preserved.destinationWorkspaceRefId)?.workspaceRef?.machineId ?? null}
                                        machineLabel={endpointName(preserved.destinationWorkspaceRefId)} />,
                                ] : [])}
                            </ItemGroup></View> : null}
                    {props.approvedRequest && visibleOutcome ? <View style={{ paddingHorizontal: theme.space.s12, paddingBottom: theme.space.s12 }}>
                        <RoundButton size="normal" display="inverted"
                            title={t('workspaceSync.review.inspectCurrentVersions')}
                            loading={inspectionPhase === 'loading'} disabled={inspectionPhase === 'loading'}
                            onPress={refresh} />
                    </View> : null}
                    {resolveError ? <View style={{ padding: theme.space.s16 }}>
                        <ConflictFailureNotice failure={resolveError} testID="workspace-sync-conflict-resolution-technical-details" />
                    </View> : null}
                </ScrollView>
                {!props.approvedRequest && currentInspection && sourceId ? <PagePinnedBar style={{ gap: theme.space.s8 }}>
                    <Text>{endpointName(sourceId)} · {sourceVersion ? entryLabel(sourceVersion.entry) : t('workspaceSync.review.unknown')}</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 }}>
                        {outcome || resolveError ? <RoundButton size="normal"
                            title={t('workspaceSync.review.inspectCurrentVersions')}
                            disabled={reinspectingTerminal} loading={reinspectingTerminal}
                            onPress={() => {
                                if (reinspectingTerminal) return;
                                reinspectAfterTerminalRef.current = true;
                                setReinspectingTerminal(true);
                                refresh();
                            }} /> : <RoundButton size="normal"
                            title={t('workspaceSync.review.useNamedVersion', { name: endpointName(sourceId) })}
                            titleNumberOfLines="complete"
                            accessibilityLabel={t('workspaceSync.review.useNamedVersion', { name: endpointLabel(sourceId) })}
                            style={{ flexBasis: '100%', minWidth: 0 }}
                            textStyle={{ maxWidth: '100%' }}
                            disabled={!canResolve || resolving || !selectedResolution}
                            loading={resolving}
                            controlRef={(target) => { actionRef.current = target; }}
                            onPress={() => { void resolve(sourceId, 'use_source'); }} />}
                        {!outcome && !resolveError && selectedKeepAlternatives ? <RoundButton size="normal" display="inverted"
                            title={t('workspaceSync.review.keepAlternatives')}
                            disabled={!canResolve || resolving}
                            onPress={() => { void resolve(sourceId, 'keep_both'); }} /> : null}
                        {canAskAgent
                            ? <RoundButton size="normal" display="inverted" title={t('workspaceSync.review.askAgent')}
                                onPress={askAgent} /> : null}
                    </View>
                </PagePinnedBar> : null}
            </View>
    ) : null;

    const showPathList = !props.approvedRequest && (!selectedPath || splitComparison);
    const bottomClearance = useFloatingChromeClearance();
    const listContentContainerStyle = React.useMemo(
        () => ({ paddingTop: theme.space.s12, paddingBottom: theme.space.s24 + bottomClearance }),
        [bottomClearance, theme.space.s12, theme.space.s24],
    );
    const conflictRowCount = projection.rows.length;
    const renderConflictRow = React.useCallback(
        ({ item: row, index }: Readonly<{ item: typeof projection.rows[number]; index: number }>) => (
            <ItemGroup
                title={index === 0 ? t('workspaceSync.conflictsTitle') : undefined}
                virtualizedSegment={{ first: index === 0, last: index === conflictRowCount - 1 }}>
                <Item title={row.path} accessibilityLabel={row.path} copy={row.path} titleLines={2}
                    selected={row.path === selectedPath}
                    pressableRef={(target: React.ComponentRef<typeof Pressable> | null) => {
                        if (target && row.path === (selectedPath ?? returnedPathRef.current)) rowFocusRef.current = target;
                    }}
                    subtitle={t('workspaceSync.review.linkCount', { count: row.entries.length })}
                    onPress={() => {
                        reinspectAfterTerminalRef.current = false;
                        setReinspectingTerminal(false);
                        setSelectedPath(row.path); setSelectedTargetWorkspaceRefIds(null); setOutcome(null); setResolveError(null);
                    }} />
            </ItemGroup>
        ),
        [conflictRowCount, selectedPath],
    );
    const handleContainerLayout = React.useCallback((event: { nativeEvent: { layout: { width: number } } }) => {
        const width = event.nativeEvent.layout.width;
        setPaneWidth((previous) => previous === width ? previous : width);
    }, []);
    const handleConflictListScroll = React.useCallback((event: { nativeEvent: { contentOffset: { y: number } } }) => {
        if (showPathList) listScrollOffsetRef.current = event.nativeEvent.contentOffset.y;
    }, [showPathList]);
    const listHeaderComponent = React.useMemo(() => (
        <ItemGroup title={t('workspaceSync.title')}>
            {summaries.map((summary) => {
                const mode = resolveWorkspaceSyncModeTranslationKey(summary.relationship.mode);
                const error = summary.status?.errorCode ? resolveWorkspaceSyncErrorTranslationKey(summary.status.errorCode) : null;
                // Named and stated exactly as its row on the page that opened it.
                return <Item key={summary.relationshipId}
                    title={formatWorkspaceSyncRelationshipTitle({ alphaLabel: summary.alpha.name, betaLabel: summary.beta.name,
                        mode: summary.relationship.mode })} titleLines={2}
                    subtitle={[summary.relationshipId === props.resource.initialRelationshipId ? t('workspaceSync.error.needsAttention') : null,
                        mode ? t(mode) : t('workspaceSync.unknownMode'), t(resolveWorkspaceSyncSummaryStateLabel(summary)),
                        error ? t(error) : null].filter(Boolean).join(' · ')}
                    mode="info" />;
            })}
        </ItemGroup>
    ), [props.resource.initialRelationshipId, summaries]);
    const listFooterComponent = React.useMemo(() => (<>
        <ItemGroup title={projection.rows.length === 0 ? t('workspaceSync.conflictsTitle') : undefined}>
            {scopes.length > 0 && projection.coverage.complete && !invalidated && projection.rows.length === 0
                ? <Item title={t('workspaceSync.noConflicts')} mode="info" /> : null}
            {scopes.length === 0 || !projection.coverage.complete || invalidated
                // A sentence, not a name: it is read whole, never clipped at the narrow sheet width.
                ? <Item title={t('workspaceSync.review.coverageIncomplete')} titleLines={0} mode="info" /> : null}
            {snapshots.flatMap(({ scope, snapshot }) => snapshot.hasMore ? [<Item key={`more:${scope.relationshipId}`}
                title={t('workspaceSync.review.moreOnLink', { name: relationshipLabel(scope.relationshipId) })}
                loading={snapshot.phase === 'loading_more' || snapshot.phase === 'refreshing'}
                disabled={snapshot.phase === 'loading_more' || snapshot.phase === 'refreshing' || snapshot.phase === 'loading'}
                onPress={() => void loadMoreWorkspaceSyncConflicts(scope).catch(() => undefined)} />] : [])}
            <Item title={t('workspaceSync.actions.refresh')} onPress={refresh} />
        </ItemGroup>
        <ItemGroup>
            <ExpandableItem testID="workspace-sync-conflict-diagnostics" expanded={diagnosticsExpanded}
                onExpandedChange={setDiagnosticsExpanded} showDivider={false}
                header={({ headerProps }) => <Item {...headerProps} title={t('workspaceSync.diagnostics.title')}
                    showChevron={false} />}>
                <View>
                    <Item title={t('workspaceSync.diagnostics.controllerMachineId')} subtitle={props.resource.controllerMachineId} copy={props.resource.controllerMachineId} showChevron={false} />
                    {summaries.map((summary) => <Item key={summary.relationshipId}
                        title={t('workspaceSync.diagnostics.relationshipId')} subtitle={summary.relationshipId}
                        copy={summary.relationshipId} showChevron={false} />)}
                </View>
            </ExpandableItem>
        </ItemGroup>
    </>), [diagnosticsExpanded, invalidated, projection.coverage.complete, projection.rows.length, props.resource.controllerMachineId, refresh, relationshipLabel, scopes.length, snapshots, summaries]);
    return <View style={props.embedded ? undefined : { flex: 1, minHeight: 0, flexDirection: splitComparison && selectedPath ? 'row' : 'column' }}
        onLayout={handleContainerLayout}>
      {!props.approvedRequest ? <VirtualizedList
        ref={listRef}
        testID="workspace-sync-conflict-path-list"
        data={projection.rows}
        keyExtractor={conflictPathKeyExtractor}
        estimatedItemSize={64}
        extraData={selectedPath}
        style={showPathList ? (splitComparison && selectedPath ? CONFLICT_SPLIT_LIST_STYLE : CONFLICT_FULL_LIST_STYLE) : CONFLICT_HIDDEN_LIST_STYLE}
        contentContainerStyle={listContentContainerStyle}
        onScroll={handleConflictListScroll}
        ListHeaderComponent={listHeaderComponent}
        renderItem={renderConflictRow}
        ListFooterComponent={listFooterComponent}
      /> : null}
      {selectedDetail}
    </View>;
});

const conflictPathKeyExtractor = (row: Readonly<{ path: string }>) => row.path;
const CONFLICT_SPLIT_LIST_STYLE = { width: 320, maxWidth: '40%' } as const;
const CONFLICT_FULL_LIST_STYLE = { flex: 1 } as const;
const CONFLICT_HIDDEN_LIST_STYLE = { display: 'none' } as const;
