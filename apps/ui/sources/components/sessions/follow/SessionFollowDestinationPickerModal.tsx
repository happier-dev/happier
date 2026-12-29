import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import type { SessionListQueryV1 } from '@happier-dev/protocol/sessions/listing/query';
import * as React from 'react';
import { useWindowDimensions, View } from 'react-native';

import { resolveSessionSelectionModalLayout } from '@/components/sessions/selection/resolveSessionSelectionModalLayout';
import { SessionSelectionList } from '@/components/sessions/selection/SessionSelectionList';
import { projectSessionSelectionRows } from '@/components/sessions/selection/projectSessionSelectionRows';
import { Text } from '@/components/ui/text/Text';
import { Item } from '@/components/ui/lists/Item';
import { useKeyboardHeight } from '@/hooks/ui/useKeyboardHeight';
import type { CustomModalInjectedProps } from '@/modal';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { listExistingSessionFollowTargets, setSessionFollowSource } from '@/sync/api/session/sessionFollowSourcesApi';
import { resolveSessionListQueryPresentation } from '@/sync/domains/session/listing/sessionListIndexPresentation';
import { useSessionListQuerySourceState } from '@/sync/domains/session/listing/useSessionListQuerySourceState';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { useServerScopedMachine, useSessionListRowRenderablesForItems } from '@/sync/domains/state/storage';
import {
    isServerReachabilityNetworkAllowed,
    subscribeServerReachabilityNetworkAllowed,
} from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { readForeignMachineRole } from '@/sync/domains/machines/canManageMachine';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { useMachineActivity } from '@/hooks/machine/useMachineActivity';

import {
    resolveSessionFollowDestinationTargets,
    resolveSessionFollowSourceTargets,
} from './resolveSessionFollowDestinationTargets';
import {
    buildSessionFollowPickerContextTitle,
    resolveSessionFollowPickerPresentation,
} from './sessionFollowPickerPresentation';
import {
    canRetrySessionFollowSourceKeyPreparation,
    refineSessionFollowSourceStateWithPreparationReason,
    sessionFollowSourceRuntimeStateLabel,
} from './sessionFollowSourcePresentation';
import { prepareSessionFollowSourceKey, type SessionFollowSourceKeyPreparationResult } from './prepareSessionFollowSourceKey';
import type { SessionFollowSourcePreparationChange } from './openSessionFollowDestinationPicker';

export type SessionFollowDestinationPickerModalProps = CustomModalInjectedProps & (
    | Readonly<{ source: SessionAddress; destination?: never; onChanged?: (change?: SessionFollowSourcePreparationChange) => void | Promise<void> }>
    | Readonly<{ destination: SessionAddress; source?: never; onChanged?: (change?: SessionFollowSourcePreparationChange) => void | Promise<void> }>
);

const SESSION_FOLLOW_PICKER_QUERY: SessionListQueryV1 = {
    v: 1,
    storage: 'active',
    includeInactive: true,
    scope: 'all_accessible',
    attention: 'any',
    audiences: { include: [], exclude: [] },
    tagIds: { include: [], exclude: [] },
    limit: 200,
};

function readSessionItems(
    itemsByServerId: Readonly<Record<string, ReadonlyArray<SessionListIndexItem> | null | undefined>>,
    serverId: string,
): Extract<SessionListIndexItem, { type: 'session' }>[] {
    return (itemsByServerId[serverId] ?? [])
        .filter((item): item is Extract<SessionListIndexItem, { type: 'session' }> => item.type === 'session');
}

export const SessionFollowDestinationPickerModal = React.memo(function SessionFollowDestinationPickerModal(
    props: SessionFollowDestinationPickerModalProps,
) {
    const { serverId, sessionId } = props.source ?? props.destination;
    const fixedAddress = React.useMemo(() => ({ serverId, sessionId }), [serverId, sessionId]);
    const isSessionVisible = useSessionRecordingVisibility();
    const choosingDestination = props.source !== undefined;
    const title = choosingDestination
        ? t('session.follow.sources.chooseDestinationTitle')
        : t('session.follow.sources.chooseSourceTitle');
    const sharingExplanation = t('session.follow.sources.guestComputerDisclosure');
    useModalCardChrome(props.setChrome, React.useMemo(() => ({
        kind: 'card' as const,
        title,
        subtitle: sharingExplanation,
        dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.wide, maxHeightRatio: 0.9, size: 'lg' as const },
    }), [sharingExplanation, title]));

    const queryHomes = React.useMemo(() => [{
        serverId: fixedAddress.serverId,
        query: SESSION_FOLLOW_PICKER_QUERY,
        // Eligible targets are decided from every candidate Session's facts, not only the rows on screen.
        hydration: 'required' as const,
    }], [fixedAddress.serverId]);
    const querySource = useSessionListQuerySourceState({ enabled: true, homes: queryHomes });
    const itemsByServerId = querySource.byServerId;
    const items = React.useMemo(
        () => readSessionItems(itemsByServerId, fixedAddress.serverId),
        [fixedAddress.serverId, itemsByServerId],
    );
    const renderables = useSessionListRowRenderablesForItems(items);
    const online = React.useSyncExternalStore(
        React.useCallback((listener) => subscribeServerReachabilityNetworkAllowed(() => listener()), []),
        isServerReachabilityNetworkAllowed,
        isServerReachabilityNetworkAllowed,
    );
    const { binding, resolution } = useServerCredentialAccountScopeBinding(serverId);
    const edgeReadKey = JSON.stringify([serverId, sessionId, choosingDestination, binding?.accountId, binding?.revision]);
    const [existingEdges, setExistingEdges] = React.useState<{
        key: string;
        ids: ReadonlySet<string> | null;
    } | null>(null);
    const [edgeReadAttempt, retryEdgeRead] = React.useReducer(attempt => attempt + 1, 0);
    React.useEffect(() => {
        if (!online || !binding?.isCurrent()) return;
        const controller = new AbortController();
        const retirement = binding.onRetire(() => controller.abort());
        void listExistingSessionFollowTargets(fixedAddress, choosingDestination, controller.signal, binding.accountId)
            .catch(() => ({ kind: 'failed' } as const)).then(result => {
                if (!controller.signal.aborted) {
                    setExistingEdges({ key: edgeReadKey, ids: result.kind === 'ok' ? result.value : null });
                }
            });
        return () => { controller.abort(); retirement.dispose(); };
    }, [binding, choosingDestination, edgeReadAttempt, edgeReadKey, fixedAddress, online]);
    const edgeRead = binding?.isCurrent() && existingEdges?.key === edgeReadKey ? existingEdges : null;
    const edgeReadFailed = edgeRead?.ids === null || (resolution.kind !== 'resolving' && !binding);
    const existingIds = edgeRead?.ids;
    const candidates = React.useMemo(() => items.flatMap((item) => {
        const session = renderables.get(sessionAddressKey({
            serverId: fixedAddress.serverId,
            sessionId: item.sessionId,
        }));
        return session ? [{ ...session, serverId: fixedAddress.serverId }] : [];
    }), [fixedAddress.serverId, items, renderables]);
    const destinations = React.useMemo(() => {
        const eligible = choosingDestination
            ? resolveSessionFollowDestinationTargets({ source: fixedAddress, sessions: candidates })
            : resolveSessionFollowSourceTargets({ destination: fixedAddress, sessions: candidates });
        const eligibleIds = new Set(eligible.map((candidate) => candidate.id));
        return candidates.filter((candidate) => eligibleIds.has(candidate.id) && !existingIds?.has(candidate.id)
            && isSessionVisible({ serverId: fixedAddress.serverId, sessionId: candidate.id }));
    }, [candidates, choosingDestination, existingIds, fixedAddress, isSessionVisible]);
    const fixedSession = candidates.find((candidate) => candidate.id === fixedAddress.sessionId) ?? null;
    const homeProfile = getServerProfileById(fixedAddress.serverId);
    const contextTitle = buildSessionFollowPickerContextTitle({
        actionTitle: title,
        sessionTitle: fixedSession && isSessionVisible(fixedAddress) ? getSessionName(fixedSession) : null,
        homeName: resolveHomeDisplayLabel(homeProfile, fixedAddress.serverId),
    });
    const [saving, setSaving] = React.useState(false);
    const [failure, setFailure] = React.useState<'forbidden' | 'other' | null>(null);
    const { width, height } = useWindowDimensions();
    const listMaxHeight = resolveSessionSelectionModalLayout({
        windowWidth: width, windowHeight: height, keyboardHeight: useKeyboardHeight(),
    }).listMaxHeight;
    const [committedRelation, setCommittedRelation] = React.useState<Readonly<{
        sourceSessionId: string;
        destinationSessionId: string;
    }> | null>(null);
    const [preparation, setPreparation] = React.useState<'queued' | 'preparing' | SessionFollowSourceKeyPreparationResult | null>(null);
    const destinationForPreparation = committedRelation
        ? candidates.find((candidate) => candidate.id === committedRelation.destinationSessionId) ?? null
        : null;
    const destinationMachineId = destinationForPreparation
        ? resolveSessionMachineId(destinationForPreparation.metadata)
        : null;
    const destinationMachine = useServerScopedMachine(fixedAddress.serverId, destinationMachineId ?? '');
    const guestDestination = readForeignMachineRole(destinationMachine, binding?.accountId) !== undefined;
    const guestInstallationId = guestDestination ? destinationMachine?.installationId : null;
    const preparationRequestRef = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => {
        preparationRequestRef.current?.abort();
        preparationRequestRef.current = null;
        setPreparation(current => current === 'preparing' ? 'queued' : current);
    }, [fixedAddress.serverId, fixedAddress.sessionId, destinationMachineId, guestInstallationId]);
    const destinationMachinePresence = useMachinePresenceSummary(fixedAddress.serverId, guestDestination ? null : destinationMachineId);
    const preparationNeedsActivity = !guestDestination && committedRelation !== null && (preparation === null
        || typeof preparation === 'string' || preparation.kind === 'waiting');
    // A heartbeat is readiness evidence only for an unsettled key recovery.
    // Keep the same subscription while preparing so completion cannot itself
    // manufacture a changed readiness signature and another attempt.
    const destinationActivity = useMachineActivity(preparationNeedsActivity ? destinationMachine : null);
    const retryReadinessSignature = committedRelation ? [
        online ? 'online' : 'offline',
        destinationMachineId ?? '',
        ...(guestDestination ? [guestInstallationId ?? ''] : [
            destinationMachinePresence.reachability,
            destinationMachine?.active === true ? 'active' : 'inactive',
            String(destinationActivity?.activeAt ?? ''),
            String(destinationMachine?.operationProtocolCapabilitiesRevision ?? ''),
        ]),
    ].join('\u0000') : '';
    const retryReadinessSignatureRef = React.useRef(retryReadinessSignature);
    retryReadinessSignatureRef.current = retryReadinessSignature;
    const lastAttemptReadinessSignatureRef = React.useRef<string | null>(null);
    const queryPresentation = React.useMemo(() => resolveSessionListQueryPresentation({
        selectedServerIds: [fixedAddress.serverId],
        statesByServerId: querySource.statesByServerId,
        coverageComplete: querySource.coverageComplete,
        retainedRowCount: destinations.length,
    }), [destinations.length, fixedAddress.serverId, querySource.coverageComplete, querySource.statesByServerId]);
    const pickerPresentation = resolveSessionFollowPickerPresentation(queryPresentation, destinations.length, online);
    // The first page is still loading: reserve the rows instead of an empty list plus a status line.
    const firstPageLoading = queryPresentation.kind === 'initial_loading' && destinations.length === 0 && online;
    const statusKey = firstPageLoading ? null
        : online && edgeReadFailed ? 'sessionsList.queryRefreshFailedTitle'
        : pickerPresentation.statusKey ?? (online && !existingIds ? 'sessionsList.queryUpdatingTitle' : null);
    const canSelect = pickerPresentation.canSelect && Boolean(existingIds);
    const canRetry = pickerPresentation.canRetryQuery || online && edgeReadFailed;

    const loadNext = querySource.loadNext;
    React.useEffect(() => {
        if (queryPresentation.kind !== 'ready' || queryPresentation.complete) return;
        void loadNext();
    }, [loadNext, queryPresentation]);

    const rows = React.useMemo(() => projectSessionSelectionRows(destinations)
        .map(row => ({ ...row, id: row.address.sessionId })), [destinations]);

    const prepareCommittedRelation = React.useCallback(async (relation: NonNullable<typeof committedRelation>, intent?: 'retry') => {
        preparationRequestRef.current?.abort();
        const controller = new AbortController();
        preparationRequestRef.current = controller;
        setPreparation('preparing');
        const result = await prepareSessionFollowSourceKey({
            serverId: fixedAddress.serverId, ...relation, signal: controller.signal,
            ...(intent ? { intent } : {}),
        })
            .catch(() => ({ kind: 'waiting', reason: 'runner_unreachable' } as const));
        if (controller.signal.aborted || preparationRequestRef.current !== controller) return;
        preparationRequestRef.current = null;
        lastAttemptReadinessSignatureRef.current = retryReadinessSignatureRef.current;
        setPreparation(result);
        if (result.kind === 'prepared' || result.kind === 'not_needed') {
            await props.onChanged?.({ ...relation, preparation: 'prepared' });
            props.onClose();
            return;
        }
        await props.onChanged?.({
            ...relation,
            preparation: 'waiting',
            ...(result.kind === 'waiting' ? { reason: result.reason } : {}),
        });
    }, [fixedAddress.serverId, props]);

    React.useEffect(() => {
        if (!committedRelation || !preparation || preparation === 'preparing') return;
        if (preparation !== 'queued' && preparation.kind !== 'waiting') return;
        // The Action already made the first attempt. Capture its readiness so
        // only a later readiness change or the existing Retry prepares again.
        if (lastAttemptReadinessSignatureRef.current === null && preparation !== 'queued') {
            lastAttemptReadinessSignatureRef.current = retryReadinessSignature;
            return;
        }
        if (!online) return;
        if (lastAttemptReadinessSignatureRef.current === retryReadinessSignature) return;
        void prepareCommittedRelation(committedRelation);
    }, [committedRelation, online, preparation, prepareCommittedRelation, retryReadinessSignature]);

    const waitingState = preparation && typeof preparation !== 'string' && preparation.kind === 'waiting'
        ? refineSessionFollowSourceStateWithPreparationReason('waiting_for_source_key', preparation.reason)
        : null;
    return <View testID="session-follow-destination-picker" style={{ flex: 1, minHeight: 0 }}>
        {preparation === 'queued' || preparation === 'preparing' ? <Text
            testID="session-follow-source-key-preparing"
            accessibilityLiveRegion="polite"
        >{t('session.follow.sources.sourceKeyPreparing')}</Text> : null}
        {waitingState ? <Item
            testID="session-follow-source-key-waiting"
            title={sessionFollowSourceRuntimeStateLabel(waitingState)}
            accessibilityLiveRegion="polite"
            {...(canRetrySessionFollowSourceKeyPreparation(waitingState, guestDestination) ? {
                detail: t('common.retry'),
                disabled: saving,
                onPress: () => { if (committedRelation) void prepareCommittedRelation(committedRelation, 'retry'); },
            } : { mode: 'info' as const })}
        /> : null}
        <SessionSelectionList
            testID="session-follow-destination"
            title={contextTitle}
            searchPlaceholder={t('transcript.selection.sendTo.searchPlaceholder')}
            emptyStateLabel={t('transcript.selection.sendTo.noResults')}
            rows={rows}
            layout="content"
            maxHeight={listMaxHeight}
            disabled={saving || committedRelation !== null || !canSelect}
            queryStatus={statusKey ? {
                testID: 'session-follow-picker-currentness',
                label: t(statusKey),
                retryDisabled: saving,
                onRetry: canRetry ? () => {
                    if (edgeReadFailed) retryEdgeRead();
                    if (pickerPresentation.canRetryQuery) void querySource.retry();
                } : undefined,
            } : undefined}
            error={failure ? { testID: 'session-follow-destination-error', label: t(failure === 'forbidden'
                ? 'session.follow.sources.sourceForbidden' : 'errors.unknownError') } : undefined}
            onSelectSession={({ sessionId: destinationSessionId }) => {
                if (!isServerReachabilityNetworkAllowed() || saving || committedRelation !== null
                    || !canSelect || !destinations.some((candidate) => candidate.id === destinationSessionId)) return;
                setSaving(true);
                setFailure(null);
                const relation = {
                    serverId: fixedAddress.serverId,
                    sourceSessionId: choosingDestination ? fixedAddress.sessionId : destinationSessionId,
                    destinationSessionId: choosingDestination ? destinationSessionId : fixedAddress.sessionId,
                    policy: { preset: 'important' as const },
                };
                void setSessionFollowSource(relation).then(async (result) => {
                    if (result.kind === 'ok' || result.committedSource) {
                        const committed = {
                            sourceSessionId: relation.sourceSessionId,
                            destinationSessionId: relation.destinationSessionId,
                        };
                        setCommittedRelation(committed);
                        setSaving(false);
                        if (result.preparation) {
                            setPreparation(result.preparation);
                            await props.onChanged?.({ ...committed, preparation: 'waiting', reason: result.preparation.reason });
                        } else {
                            setPreparation({ kind: 'prepared' });
                            await props.onChanged?.({ ...committed, preparation: 'prepared' });
                            props.onClose();
                        }
                        return;
                    }
                    setSaving(false);
                    setFailure(result.kind === 'failed' && result.error === 'session_follow_source_forbidden' ? 'forbidden' : 'other');
                });
            }}
            onRequestClose={props.onClose}
            loading={firstPageLoading ? {
                presentation: 'skeleton',
                testID: 'session-follow-destination-loading',
                label: t('sessionsList.queryInitialLoadingTitle'),
            } : undefined}
        />
    </View>;
});
