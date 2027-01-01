import * as React from 'react';

import type { Session } from '@/sync/domains/state/storageTypes';
import { storage, useSessionListRowAndDetailSelector, useStorage } from '@/sync/domains/state/storage';
import { isSessionWriteKnownDenied } from '@/utils/sessions/deriveTranscriptInteraction';
import { buildSessionMetadataStabilitySignatureValue } from '@/sync/domains/session/metadata/sessionMetadataStability';
import { resolveServerIdForSessionIdFromLocalState } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerIdForSessionIdFromLocalCache';
import { areServerProfileIdentifiersEquivalent, getActiveServerId } from '@/sync/domains/server/serverProfiles';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import type { StorageState } from '@/sync/store/types';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import { readStepSessionRunId } from '@/sync/domains/session/readStepSessionRunId';
import { readRollbackEligibleTurnStarts } from '@/sync/domains/session/rollback/rollbackEligibleTurnStarts';
import {
    readSessionListRowForServerId,
    resolveSessionListHomeSubscriptionKeys,
} from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { buildSessionFromListRenderable } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { hasSessionAgentInputAccess, isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { readSessionDisplayTitleField } from '@/sync/state/selectors';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

type ShellVisibleAgentStateRequestSignature = ReadonlyArray<readonly [
    string,
    {
        tool: string | null;
        kind: string | null;
        source: string | null;
        arguments: unknown;
        promptDescription: string | null;
        createdAt: number | null;
        permissionSuggestions: unknown;
        completedAt: number | null;
        completedStatus: string | null;
        completedDecision: string | null;
    },
]>;

function buildShellVisibleMetadataSignatureValue(metadata: Session['metadata']): unknown {
    return buildSessionMetadataStabilitySignatureValue(metadata);
}

function buildShellVisibleSequenceSetSignatureValue(value: unknown): readonly number[] {
    const normalized = readRollbackEligibleTurnStarts(value);
    return normalized ? [...normalized].sort((left, right) => left - right) : [];
}

function normalizeServerId(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function buildShellVisibleAgentStateRequestSignatureValue(
    agentState: Session['agentState'],
): ShellVisibleAgentStateRequestSignature | null {
    const requests = agentState?.requests;
    if (!requests || typeof requests !== 'object') return null;

    const completedRequests = agentState?.completedRequests ?? null;
    const signature = Object.entries(requests)
        .sort(([leftId], [rightId]) => (leftId < rightId ? -1 : leftId > rightId ? 1 : 0))
        .flatMap(([requestId, request]) => {
            if (!request || typeof request !== 'object') return [];

            const completed = completedRequests?.[requestId] ?? null;
            return [[
                requestId,
                {
                    tool: typeof request.tool === 'string' ? request.tool : null,
                    kind: typeof request.kind === 'string' ? request.kind : null,
                    source: typeof request.source === 'string' ? request.source : null,
                    arguments: typeof request.arguments === 'undefined' ? null : request.arguments,
                    promptDescription: request.promptDescription ?? null,
                    createdAt: typeof request.createdAt === 'number' ? request.createdAt : null,
                    permissionSuggestions: typeof request.permissionSuggestions === 'undefined'
                        ? null
                        : request.permissionSuggestions,
                    completedAt: typeof completed?.completedAt === 'number' ? completed.completedAt : null,
                    completedStatus: typeof completed?.status === 'string' ? completed.status : null,
                    completedDecision: typeof completed?.decision === 'string' ? completed.decision : null,
                },
            ] as const];
        });

    return signature.length > 0 ? signature : null;
}

// Turn starts, agent state and metadata grow with the Session and keep their identity across the
// per-message Session updates of a streamed turn, while this signature is rebuilt on each of them:
// each part is serialized once per retained value.
function createShellSignaturePartSerializer<T>(project: (value: T) => unknown): (value: T) => string {
    const serializedByValue = new WeakMap<object, string>();
    return (value) => {
        if (value === null || typeof value !== 'object') return JSON.stringify(project(value)) ?? 'null';
        const cached = serializedByValue.get(value);
        if (cached !== undefined) return cached;
        const serialized = JSON.stringify(project(value)) ?? 'null';
        serializedByValue.set(value, serialized);
        return serialized;
    };
}

const serializeShellSequenceSetPart = createShellSignaturePartSerializer(buildShellVisibleSequenceSetSignatureValue);
const serializeShellAgentStateRequestsPart = createShellSignaturePartSerializer(buildShellVisibleAgentStateRequestSignatureValue);
const serializeShellMetadataPart = createShellSignaturePartSerializer(buildShellVisibleMetadataSignatureValue);

export function buildSessionViewShellSessionSignature(session: Session): string {
    return [JSON.stringify({
        id: session.id,
        serverId: normalizeServerId((session as { serverId?: unknown }).serverId),
        hasTranscriptHistory: (session.seq ?? 0) > 0,
        createdAt: session.createdAt ?? 0,
        active: session.active === true,
        archivedAt: session.archivedAt ?? null,
        lifecycleStateReason: session.lifecycleStateReason ?? null,
        agentStateVersion: session.agentStateVersion ?? null,
        encryptionMode: session.encryptionMode ?? null,
        runtimePlacement: session.runtimePlacement?.kind ?? null,
        encryptedContentAvailability: session.encryptedContentAvailability ?? null,
        historicalContentReadOnly: session.historicalContentReadOnly === true,
        currentStorageState: session.currentStorageState ?? null,
        acceptedThroughServerSeq: session.acceptedThroughServerSeq ?? null,
        publishedThroughServerSeq: session.publishedThroughServerSeq ?? null,
        materializedThroughSourceAt: session.materializedThroughSourceAt ?? null,
        transcriptShareable: session.transcriptShareable ?? null,
        presence: session.presence ?? null,
        // thinking, optimisticThinkingAt and latestTurnStatus move several times per turn. Their readers take them
        // from the live runtime source (useSessionRuntimeStatusSource, useSessionStatus, a store selector), so a
        // turn's status writes draw only the indicators that show them, not every Session view consumer.
        latestReadyEventAt: session.latestReadyEventAt ?? null,
        // meaningfulActivityAt moves with every arriving message; its readers take it from the live runtime source
        // (useSessionRuntimeStatusSource), so it is not a shell fact and must not re-render the whole Session view.
        lastRuntimeIssue: session.lastRuntimeIssue ?? null,
        owner: session.owner ?? null,
        access: session.access ?? null,
        canApprovePermissions: session.canApprovePermissions ?? null,
        pendingPermissionRequestCount: session.pendingPermissionRequestCount ?? null,
        pendingUserActionRequestCount: session.pendingUserActionRequestCount ?? null,
        pendingRequestObservedAt: session.pendingRequestObservedAt ?? null,
        pendingActivationAuthorization: session.pendingActivationAuthorization ?? null,
        replacementContinuation: session.replacementContinuation ?? null,
        pendingActivationFailureDetails: session.pendingActivationFailureDetails ?? null,
        // latestUsage moves with each usage report of a turn; its readers subscribe to the usage owner
        // (useSessionUsage), so it is not a shell fact either.
    }),
    serializeShellSequenceSetPart(session.rollbackEligibleTurnStarts),
    serializeShellAgentStateRequestsPart(session.agentState),
    serializeShellMetadataPart(session.metadata),
    serializeShellMetadataPart(readSessionOwnerMetadataView(session)),
    ].join('\u0000');
}

export function selectSessionViewShellSessionForRouteState(
    state: Pick<StorageState, 'sessions' | 'sessionListIndexByServerId' | 'sessionListRowsByServerId'>,
    sessionId: string,
    expectedServerId?: string | null,
): Session | null {
    const session = state.sessions[sessionId] ?? null;
    const normalizedExpectedServerId = normalizeServerId(expectedServerId);
    if (!session) {
        // An unopened report already has a qualified summary. The mounted Session owns its
        // ordinary detail/transcript hydration; Work must not fetch every report to name it.
        const row = normalizedExpectedServerId
            ? readSessionListRowForServerId(state.sessionListRowsByServerId, normalizedExpectedServerId, sessionId)
            : null;
        if (!row) return null;
        const shell = buildSessionFromListRenderable(row, { serverId: normalizedExpectedServerId });
        // The list lock only describes display hydration. A step's exact read can still
        // open its owner details through the Workflow Run before publishing a full Session.
        if (shell.encryptionMode === 'e2ee' && readSessionContentAvailability(shell) === 'encrypted_content_unavailable'
            && readStepSessionRunId(shell.origin)) {
            return { ...shell, encryptedContentAvailability: null };
        }
        return shell;
    }
    let resolvedServerScopeId = normalizeServerId((session as { serverId?: unknown }).serverId);
    if (normalizedExpectedServerId) {
        const cachedServerId = resolvedServerScopeId ?? normalizeServerId(resolveServerIdForSessionIdFromLocalState({
            sessions: state.sessions as Record<string, { serverId?: unknown } | null>,
            sessionListIndexByServerId: state.sessionListIndexByServerId,
            sessionListRowsByServerId: state.sessionListRowsByServerId,
        }, sessionId));
        if (!cachedServerId || !areServerProfileIdentifiersEquivalent(cachedServerId, normalizedExpectedServerId)) {
            return null;
        }
        resolvedServerScopeId = cachedServerId;
    }

    return session;
}

/** An affordance reads only the known denial for its own Session and Home. */
export function useSessionViewWriteKnownDenied(sessionId: string, serverId: string | null): boolean {
    const select = React.useCallback((state: StorageState) => {
        if (!serverId) return false;
        return isSessionWriteKnownDenied(
            selectSessionViewShellSessionForRouteState(state, sessionId, serverId)
                ?? readSessionListRowForServerId(state.sessionListRowsByServerId, serverId, sessionId),
        );
    }, [serverId, sessionId]);
    return useSessionListRowAndDetailSelector(serverId ?? '', serverId ? sessionId : '', select, Object.is);
}

const EMPTY_SHELL_FALLBACK_SCOPE = Object.freeze({});
const selectNullShellSession = (): Session | null => null;

function inspectDirectSessionDisplayTitle(session: Session | null): Readonly<{
    directTitle: string | null;
    needsRowTitleFallback: boolean;
}> {
    if (!session) return { directTitle: null, needsRowTitleFallback: false };
    const directTitle = readSessionDisplayTitleField(session).value;
    if (directTitle !== null) return { directTitle, needsRowTitleFallback: false };
    // Ask the canonical title owner whether a list-row fallbackTitle can affect this Session
    // (explicit metadata.name and absent metadata ignore fallbackTitle).
    return {
        directTitle: null,
        needsRowTitleFallback: readSessionDisplayTitleField(session, { fallbackTitle: 'x' }).value !== null,
    };
}

type DirectShellSessionState = Readonly<{
    session: Session | null;
    fallbackMode: 'none' | 'title' | 'route';
    rowServerId: string | null;
}>;

export function useSessionViewShellSession(sessionId: string, expectedServerId?: string | null): Session | null {
    const directScope = React.useMemo(
        () => ({ sessions: sessionId ? [sessionId] : [] }),
        [sessionId],
    );
    const selectDirectShellSession = React.useMemo(() => {
        let previousSession: Session | null = null;
        let previousSignature = 'null';
        let previousSource: Session | null = null;
        let previousResult: DirectShellSessionState = {
            session: null,
            fallbackMode: 'none',
            rowServerId: null,
        };
        const normalizedExpectedServerId = normalizeServerId(expectedServerId);
        return (state: StorageState): DirectShellSessionState => {
            const rawSession = sessionId ? state.sessions[sessionId] ?? null : null;
            if (!rawSession) {
                const fallbackMode: DirectShellSessionState['fallbackMode'] =
                    sessionId && normalizedExpectedServerId ? 'route' : 'none';
                const rowServerId = fallbackMode === 'route' ? normalizedExpectedServerId : null;
                if (
                    previousSource === null
                    && previousSession === null
                    && previousResult.fallbackMode === fallbackMode
                    && previousResult.rowServerId === rowServerId
                ) {
                    return previousResult;
                }
                previousSource = null;
                previousSession = null;
                previousSignature = 'null';
                previousResult = { session: null, fallbackMode, rowServerId };
                return previousResult;
            }
            const rawServerId = normalizeServerId((rawSession as { serverId?: unknown }).serverId);
            if (normalizedExpectedServerId && !rawServerId) {
                if (
                    previousSource === rawSession
                    && previousSession === null
                    && previousResult.fallbackMode === 'route'
                    && previousResult.rowServerId === normalizedExpectedServerId
                ) {
                    return previousResult;
                }
                previousSource = rawSession;
                previousSession = null;
                previousSignature = 'null';
                previousResult = {
                    session: null,
                    fallbackMode: 'route',
                    rowServerId: normalizedExpectedServerId,
                };
                return previousResult;
            }
            const session = selectSessionViewShellSessionForRouteState(state, sessionId, expectedServerId);
            if (session !== null && session === previousSource) {
                return previousResult;
            }
            previousSource = session;
            const { directTitle, needsRowTitleFallback } = inspectDirectSessionDisplayTitle(session);
            const fallbackMode: DirectShellSessionState['fallbackMode'] = needsRowTitleFallback ? 'title' : 'none';
            const rowServerId = needsRowTitleFallback
                ? normalizeServerId(expectedServerId || session?.serverId || getActiveServerId())
                : null;
            const signature = session ? JSON.stringify([buildSessionViewShellSessionSignature(session), directTitle]) : 'null';
            // Seq/pending updates have leaf subscriptions. Structured turns instead travel on
            // this Session prop; ingestion retains their reference for equal hydration echoes.
            if (
                signature !== previousSignature
                || (session?.sessionTurns ?? null) !== (previousSession?.sessionTurns ?? null)
            ) {
                previousSignature = signature;
                previousSession = session;
            }
            if (
                previousSession === previousResult.session
                && fallbackMode === previousResult.fallbackMode
                && rowServerId === previousResult.rowServerId
            ) {
                return previousResult;
            }
            previousResult = { session: previousSession, fallbackMode, rowServerId };
            return previousResult;
        };
    }, [sessionId, expectedServerId]);

    const direct = useStorage(selectDirectShellSession, directScope);
    const needsFallback = direct.fallbackMode !== 'none';

    const selectFallbackShellSession = React.useMemo(() => {
        let previousSession: Session | null = null;
        let previousSignature = 'null';
        let previousSource: Session | null = null;
        let previousTitle: string | null = null;
        return (state: StorageState): Session | null => {
            const session = selectSessionViewShellSessionForRouteState(state, sessionId, expectedServerId);
            const { directTitle, needsRowTitleFallback } = inspectDirectSessionDisplayTitle(session);
            const title = needsRowTitleFallback && session
                ? readSessionDisplayTitleField(session, {
                    fallbackTitle: readSessionDisplayTitleField(
                        readSessionListRowForServerId(
                            state.sessionListRowsByServerId,
                            expectedServerId || session.serverId || getActiveServerId(),
                            sessionId,
                        ),
                    ).value,
                }).value
                : directTitle;
            if (session === previousSource && title === previousTitle) return previousSession;
            previousSource = session;
            previousTitle = title;
            const signature = session ? JSON.stringify([buildSessionViewShellSessionSignature(session), title]) : 'null';
            // Seq/pending updates have leaf subscriptions. Structured turns instead travel on
            // this Session prop; ingestion retains their reference for equal hydration echoes.
            if (
                signature !== previousSignature
                || (session?.sessionTurns ?? null) !== (previousSession?.sessionTurns ?? null)
            ) {
                previousSignature = signature;
                // A row-only title hydration must notify memoized header consumers even when
                // the full Session is unchanged. Other transcript changes retain its identity.
                previousSession = session && session === previousSession ? { ...session } : session;
            }
            return previousSession;
        };
    }, [sessionId, expectedServerId]);

    const fallbackScope = React.useMemo(() => {
        if (!needsFallback) return EMPTY_SHELL_FALLBACK_SCOPE;
        const homeKeys = resolveSessionListHomeSubscriptionKeys(direct.rowServerId);
        return {
            sessions: sessionId ? [sessionId] : [],
            sessionListRowsByServerId: homeKeys,
            ...(direct.fallbackMode === 'route' ? { sessionListIndexByServerId: homeKeys } : {}),
        };
    }, [direct.fallbackMode, direct.rowServerId, needsFallback, sessionId]);

    const fallbackSession = useStorage(
        needsFallback ? selectFallbackShellSession : selectNullShellSession,
        fallbackScope,
    );

    return needsFallback ? fallbackSession : direct.session;
}

export function useSessionViewShellSessionSeq(sessionId: string): number {
    return useStorage((state) => state.sessions[sessionId]?.seq ?? 0, { sessions: [sessionId] });
}

/** The Session's turn status, for the leaf that reads it; the shell Session does not carry it live. */
export function useSessionViewLatestTurnStatus(sessionId: string): Session['latestTurnStatus'] | null {
    return useStorage((state) => state.sessions[sessionId]?.latestTurnStatus ?? null, { sessions: [sessionId] });
}

const EMPTY_SCOPED_KEYS: readonly string[] = Object.freeze([]);

/**
 * Whether the viewing Account owns this Session, by its Session access projection. Content in a Session the viewer
 * does not own is someone else's (`foreign_session_html`). Missing or unknown ownership reads as not owned.
 */
export function useSessionOwnedByViewer(sessionId: string | null, serverId: string | null | undefined): boolean {
    return useSessionAccessSelection(sessionId, serverId, session => readProjectedOwnership(session) === true);
}

/** {@link useSessionOwnedByViewer} at the moment of asking, for work that outlives its last render. */
export function readSessionOwnedByViewer(sessionId: string | null, serverId: string | null | undefined): boolean {
    return sessionId !== null && readProjectedOwnership(selectSessionAccessSource(storage.getState(), sessionId, serverId)) === true;
}

/** Whether the viewer may read this Session's content now. A Session this device doesn't hold says no. */
export function readSessionTranscriptAccess(sessionId: string, serverId: string | null | undefined): boolean {
    return canReadSessionTranscript(selectSessionViewShellSessionForRouteState(storage.getState(), sessionId, serverId));
}

export function canReadSessionTranscript(session: Pick<Session, 'access'> | null): boolean {
    return session?.access?.capabilities.readTranscript === true;
}

/** Follows what is known here about a viewer's access to these Sessions, also while the follower's screen is hidden. */
export function subscribeSessionsAccess(
    sessionIds: readonly string[], serverId: string | null | undefined, listener: () => void,
): () => void {
    const homeKeys = resolveSessionListHomeSubscriptionKeys(serverId);
    return storage.subscribe(listener, {
        sessions: sessionIds.map(id => normalizeSessionId(id)),
        ...(homeKeys.length > 0 ? { sessionListRowsByServerId: homeKeys } : {}),
    });
}

function readProjectedOwnership(session: Pick<Session, 'access'> | null): boolean | null {
    return session?.access ? session.access.role === 'owner' : null;
}

/** Start can be pressed from an Inbox request before the Session access projection arrives. */
export async function resolveSessionOwnedByViewer(sessionId: string, account: ServerAccountScopeLifetime): Promise<boolean | null> {
    if (!account.isCurrent()) return null;
    const projected = readProjectedOwnership(selectSessionAccessSource(storage.getState(), sessionId, account.scope.serverId));
    if (projected !== null) return projected;
    const { readSessionPresentationSnapshotsBySessionId } = await import('@/sync/ops/sessionPendingNavigationDetails');
    const snapshots = await readSessionPresentationSnapshotsBySessionId(account.scope, [sessionId], { isCurrent: account.isCurrent });
    const exact = snapshots.get(sessionId);
    return exact?.kind === 'available' ? readProjectedOwnership(exact.session) : null;
}

export function selectSessionRunActionOwner(
    state: Parameters<typeof selectSessionViewShellSessionForRouteState>[0],
    sessionId: string,
    serverId: string | null | undefined,
): boolean {
    const session = selectSessionAccessSource(state, sessionId, serverId);
    return session !== null && isSessionAccessOwner(session.access, session.accessLevel);
}

export function useSessionRunActionOwner(sessionId: string | null, serverId: string | null | undefined): boolean {
    return useSessionAccessSelection(sessionId, serverId, session =>
        session !== null && isSessionAccessOwner(session.access, session.accessLevel));
}

export function useSessionRunControlAccess(sessionId: string | null, serverId: string | null | undefined): boolean {
    return useSessionAccessSelection(sessionId, serverId, session => session !== null && hasSessionAgentInputAccess(session));
}

function selectSessionAccessSource(
    state: Parameters<typeof selectSessionViewShellSessionForRouteState>[0],
    sessionId: string,
    serverId: string | null | undefined,
) {
    return selectSessionViewShellSessionForRouteState(state, sessionId, serverId)
        ?? readSessionListRowForServerId(state.sessionListRowsByServerId, serverId, sessionId);
}

function useSessionAccessSelection(
    sessionId: string | null,
    serverId: string | null | undefined,
    select: (session: Session | ReturnType<typeof readSessionListRowForServerId>) => boolean,
): boolean {
    const scope = React.useMemo(() => {
        if (sessionId === null) return { sessions: EMPTY_SCOPED_KEYS, sessionListRowsByServerId: EMPTY_SCOPED_KEYS };
        const homeKeys = resolveSessionListHomeSubscriptionKeys(serverId);
        return {
            sessions: [normalizeSessionId(sessionId)],
            ...(homeKeys.length > 0 ? { sessionListRowsByServerId: homeKeys } : {}),
        };
    }, [sessionId, serverId]);
    return useStorage(state => sessionId !== null
        && select(selectSessionAccessSource(state, sessionId, serverId)), scope);
}
