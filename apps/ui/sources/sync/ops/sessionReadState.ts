import { markSessionsReadOnHome } from '@/sync/api/session/sessionReadStateAction';
import type { SessionBulkActionTarget, SessionBulkGroupOutcome } from '@/components/sessions/actions/sessionBulkActionTypes';
import type { InboxReadPositionV1 } from '@happier-dev/protocol/actions/appShellActionFamily';
import { deriveExternalSessionAttentionHasUnread } from '@/sync/domains/session/external/readExternalSessionAttention';
import { sync } from '@/sync/sync';
import {
    updateMetadataWithUnreadExternalSessionProgress,
    updateMetadataWithViewedExternalSessionProgress,
} from '@/sync/domains/session/external/externalSessionAttentionMetadata';
import { readExternalSessionLink } from '@/sync/domains/session/external/readExternalSessionLink';
import { ownerMetadataForAttention } from '@/sync/domains/session/readState/sessionViewerAttention';
import { getFocusedSessionAddress, getFocusedSessionId } from '@/sync/domains/session/sessionSurfaceVisibility';
import { hasUnreadActivityForSessionViewer } from '@/sync/domains/session/readState/sessionViewer';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import {
    clearManualUnreadHold,
    getCurrentSessionViewingActivationId,
    holdManualUnreadForActivation,
} from '@/sync/domains/session/readState/sessionManualUnreadHold';
import { SessionReadStateSetResultV1Schema } from '@happier-dev/protocol/sessions/readState/actions';
import { SessionViewerProjectionV1AnswerSchema, type SessionViewerProjectionV1 } from '@happier-dev/protocol/sessions/personal/viewer';
import { storage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { Metadata } from '@happier-dev/session-core/state';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { resolvePreferredServerIdForSessionId } from '@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId';
import { nowServerMs } from '@/sync/runtime/time';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionMetadataLayoutVersion } from '@/sync/engine/sessions/parsePlainSessionPayload';
import { createLazyDefaultActionExecutor as createDefaultActionExecutor } from '@/sync/ops/actions/lazyDefaultActionExecutor';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';

export type SessionManualReadState = 'read' | 'unread';
type ManualReadActionExecute = (actionId: 'session.read_state.set', input: Readonly<{ sessionId: string; state: SessionManualReadState }>) => Promise<ActionExecuteResult>;

export type SessionSetManualReadStateResponse = Readonly<{
    success: boolean;
    readState?: SessionManualReadState;
    lastViewedSessionSeq?: number | null;
    didChange?: boolean;
    errorCode?: string;
    message?: string;
}>;

async function executeManualReadStateAction(params: Readonly<{
    sessionId: string;
    readState: SessionManualReadState;
    serverId: string;
    signal?: AbortSignal;
    executeAction?: ManualReadActionExecute;
}>): Promise<Readonly<{
    ok: true;
    value: ReturnType<typeof SessionReadStateSetResultV1Schema.parse>;
}> | Readonly<{ ok: false; error: string; viewer?: SessionViewerProjectionV1 }>> {
    const input = {
        sessionId: params.sessionId,
        state: params.readState,
    };
    const outcome = params.executeAction ? await params.executeAction('session.read_state.set', input)
        : await createDefaultActionExecutor().execute('session.read_state.set', input, {
        surface: 'ui',
        authority: 'present_user',
        actionCaller: { kind: 'host' },
        serverId: params.serverId,
        ...(params.signal === undefined ? {} : { signal: params.signal }),
    });
    if (!outcome.ok) {
        const viewer = SessionViewerProjectionV1AnswerSchema.safeParse(
            outcome.details && typeof outcome.details === 'object' && 'viewer' in outcome.details
                ? (outcome.details as Record<string, unknown>).viewer
                : undefined,
        );
        return {
            ok: false,
            error: String(outcome.errorCode ?? outcome.error),
            ...(viewer.success ? { viewer: viewer.data } : {}),
        };
    }
    return { ok: true, value: SessionReadStateSetResultV1Schema.parse(outcome.result) };
}

function applyManualReadStateToMetadata(params: Readonly<{
    metadata: Metadata | null;
    readState: SessionManualReadState;
    shownPosition?: InboxReadPositionV1;
}>): Metadata | null {
    const metadata = params.metadata;
    if (!metadata) return metadata;

    return params.readState === 'read'
        ? updateMetadataWithViewedExternalSessionProgress(metadata, params.shownPosition ? params.shownPosition.externalProgress ?? null : undefined)
        : updateMetadataWithUnreadExternalSessionProgress(metadata);
}

function buildReadStateRenderablePatch(params: Readonly<{
    readState?: SessionManualReadState;
    lastViewedSessionSeq: number | null;
    viewer?: SessionViewerProjectionV1;
}>): Partial<SessionListRenderableSession> {
    return {
        hasUnreadMessages: params.viewer
            ? hasUnreadActivityForSessionViewer(params.viewer)
            : params.readState === 'unread',
        lastViewedSessionSeq: params.lastViewedSessionSeq,
        ...(params.viewer ? { viewer: params.viewer } : {}),
    };
}

function readHydratedSessionOnHome(session: Session | undefined, serverId: string): Session | undefined {
    return session && areServerProfileIdentifiersEquivalent(session.serverId ?? getActiveServerSnapshot().serverId, serverId)
        ? session : undefined;
}

function applyReadStateToLocalState(params: Readonly<{
    sessionId: string;
    readState?: SessionManualReadState;
    lastViewedSessionSeq: number | null;
    ownerServerId: string;
    startedOnActiveHome: boolean;
    viewer?: SessionViewerProjectionV1;
    useCommittedMetadata?: boolean;
}>): void {
    const state = storage.getState();
    const activeServerId = getActiveServerSnapshot().serverId;
    const isBackgroundHome = Boolean(activeServerId && !areServerProfileIdentifiersEquivalent(params.ownerServerId, activeServerId));
    // The Inbox can use a retained Session from another Home. Publish through
    // it unless the request started on a Home that has since lost focus.
    const session = params.startedOnActiveHome && isBackgroundHome
        ? undefined : readHydratedSessionOnHome(state.sessions[params.sessionId], params.ownerServerId);
    if (session) {
        const updatedAt = nowServerMs();
        const metadata = readSessionOwnerMetadataView(session);
        const ownerMetadataView = params.readState && !params.useCommittedMetadata
            ? applyManualReadStateToMetadata({ metadata, readState: params.readState })
            : metadata;
        const nextSession: Session = {
            ...session,
            ...(params.viewer ? { viewer: params.viewer } : {}),
            lastViewedSessionSeq: params.lastViewedSessionSeq,
            ...(readSessionMetadataLayoutVersion(
                session.metadataLayoutVersion,
            ) === 1
                ? { ownerMetadataView }
                : readSessionMetadataLayoutVersion(
                    session.metadataLayoutVersion,
                ) === 0
                    ? { metadata: ownerMetadataView }
                    : {}),
            updatedAt,
        };

        state.applySessions([nextSession], 'projection');
        return;
    }

    const renderablePatch = buildReadStateRenderablePatch(params);
    state.applyServerScopedSessionListRowPatches(params.ownerServerId, [{
        sessionId: params.sessionId,
        patch: previousRow => {
            if (!isBackgroundHome) return renderablePatch;
            if (previousRow.hasUnreadMessages === renderablePatch.hasUnreadMessages
                && (previousRow.lastViewedSessionSeq ?? null) === renderablePatch.lastViewedSessionSeq
                && renderablePatch.viewer === undefined) return null;
            return { ...renderablePatch, updatedAt: Math.max(previousRow.updatedAt ?? 0, nowServerMs()) };
        },
    }]);
}

export async function sessionSetManualReadStateWithServerScope(
    sessionId: string,
    readState: SessionManualReadState,
    opts?: Readonly<{ serverId?: string | null; executeAction?: ManualReadActionExecute }>,
): Promise<SessionSetManualReadStateResponse> {
    const serverId = opts?.serverId ?? resolvePreferredServerIdForSessionId(sessionId) ?? getActiveServerSnapshot().serverId;
    return settleManualReadState(sessionId, readState, serverId, () => executeManualReadStateAction({
        sessionId, readState, serverId, executeAction: opts?.executeAction,
    }), () => sync.retireSessionListSnapshot(serverId));
}

async function settleManualReadState(
    sessionId: string,
    readState: SessionManualReadState,
    targetServerId: string,
    write: () => ReturnType<typeof executeManualReadStateAction>,
    retireSnapshot: () => void,
    shownPosition?: InboxReadPositionV1,
): Promise<SessionSetManualReadStateResponse> {
    const activeServerId = getActiveServerSnapshot().serverId;
    const state = storage.getState();
    const sourceAccountId = state.profileScope?.accountId ?? null;
    const startedOnActiveHome = areServerProfileIdentifiersEquivalent(targetServerId, activeServerId);
    const isCurrentAccount = () => (
        !startedOnActiveHome
        || !areServerProfileIdentifiersEquivalent(targetServerId, getActiveServerSnapshot().serverId)
        || (storage.getState().profileScope?.accountId ?? null) === sourceAccountId
    );
    const readCachedSession = () => {
        const current = storage.getState();
        return readHydratedSessionOnHome(current.sessions[sessionId], targetServerId)
            ?? readSessionListRowForServerId(current.sessionListRowsByServerId, targetServerId, sessionId)
            ?? undefined;
    };
    // The Home admits an explicit mark-read/mark-unread from any reader of the
    // transcript and seeds the actor's own row when none exists, so a cached
    // `not_started` viewer is not a reason to refuse the request locally. A
    // Home that does refuse still answers `session_not_tracked`, handled below.
    const cachedSession = readCachedSession();
    const accountChanged = { success: false, errorCode: 'session_account_changed', message: 'session_account_changed' };
    try {
        if (!isCurrentAccount()) return accountChanged;
        const outcome = await write();
        if (!isCurrentAccount()) return accountChanged;
        if (!outcome.ok) {
            if (outcome.error === 'session_not_tracked') {
                sync.invalidateSessionListSnapshot(targetServerId);
                if (outcome.viewer) {
                    applyReadStateToLocalState({
                        sessionId,
                        ownerServerId: targetServerId,
                        startedOnActiveHome,
                        viewer: outcome.viewer,
                        lastViewedSessionSeq: outcome.viewer.readState.state === 'tracking'
                            ? outcome.viewer.readState.lastViewedSessionSeq
                            : cachedSession?.seq ?? null,
                    });
                }
            }
            return {
                success: false,
                errorCode: outcome.error,
                message: outcome.error === 'credential_scope_denied'
                    ? resolveActionExecutionFailureMessage({ ok: false, errorCode: outcome.error, error: outcome.error }, outcome.error) ?? outcome.error
                    : outcome.error,
            };
        }
        const parsed = outcome.value;
        // A conversation the Agent keeps has no position on the Home. Its read mark is in the Session's own details.
        const keptOutside = cachedSession !== undefined && readExternalSessionLink(ownerMetadataForAttention(cachedSession)) !== null;
        let externalReadState: SessionManualReadState = readState;
        if (keptOutside) await sync.patchSessionMetadataWithRetry(sessionId, metadata => {
            const next = applyManualReadStateToMetadata({ metadata, readState, shownPosition }) ?? metadata;
            if (shownPosition && deriveExternalSessionAttentionHasUnread(next)) externalReadState = 'unread';
            else externalReadState = readState;
            return next;
        }, { serverId: targetServerId });
        if (!isCurrentAccount()) return accountChanged;
        const settledReadState = parsed.state === 'empty' ? (keptOutside ? externalReadState : undefined) : parsed.state;
        retireSnapshot();
        applyReadStateToLocalState({
            sessionId,
            readState: settledReadState,
            lastViewedSessionSeq: parsed.lastViewedSessionSeq,
            ownerServerId: targetServerId,
            startedOnActiveHome,
            viewer: parsed.viewer,
            useCommittedMetadata: shownPosition !== undefined,
        });

        const isOpen = getFocusedSessionId() === sessionId && areServerProfileIdentifiersEquivalent(
            targetServerId, getFocusedSessionAddress()?.serverId ?? getActiveServerSnapshot().serverId);
        if (isOpen && readState === 'unread' && settledReadState === 'unread') {
            holdManualUnreadForActivation({
                sessionId,
                // The Home counts from the newest main message; a subagent's later one isn't what the person sees.
                sessionSeq: Math.min(readCachedSession()?.seq ?? 0, (parsed.lastViewedSessionSeq ?? 0) + 1),
                activationId: getCurrentSessionViewingActivationId(sessionId),
            });
        } else if (isOpen && settledReadState === 'read') {
            clearManualUnreadHold({ sessionId });
        }

        return {
            success: true,
            ...(settledReadState ? { readState: settledReadState } : {}),
            lastViewedSessionSeq: parsed.lastViewedSessionSeq,
            didChange: parsed.didChange,
        };
    } catch (error) {
        return { success: false, message: error instanceof Error ? error.message : 'Unknown error' };
    }
}

/** One cursor acknowledgment for the Home, followed by the shared per-Session settlement. */
export async function sessionsMarkReadWithServerScope(
    serverId: string,
    targets: readonly SessionBulkActionTarget[],
    signal?: AbortSignal,
): Promise<readonly SessionBulkGroupOutcome[]> {
    const shown = targets.flatMap(({ sessionId, shownPosition }) => shownPosition ? [[sessionId, shownPosition.sessionSeq] as const] : []);
    const batch = markSessionsReadOnHome(serverId, targets.map(target => target.sessionId), signal,
        shown.length > 0 ? Object.fromEntries(shown) : undefined).then(result => result.kind === 'failed' ? result : {
        kind: 'ok' as const, byId: new Map(result.value.results.map(row => [row.sessionId, row])),
    });
    let retiredSnapshot = false;
    const retireSnapshot = () => {
        if (retiredSnapshot) return;
        retiredSnapshot = true;
        sync.retireSessionListSnapshot(serverId);
    };
    return Promise.all(targets.map(async ({ sessionId, shownPosition }) => {
        const outcome = await settleManualReadState(sessionId, 'read', serverId, async () => {
            const response = await batch;
            if (response.kind === 'failed') return { ok: false, error: response.error };
            const row = response.byId.get(sessionId);
            if (!row) return { ok: false, error: 'unavailable' };
            if ('error' in row) {
                return { ok: false, error: row.error === 'Forbidden' ? 'forbidden'
                    : row.error === 'session_not_tracked' ? row.error : 'unavailable' };
            }
            return { ok: true, value: row };
        }, retireSnapshot, shownPosition);
        return outcome.success ? { sessionId, ok: true } : { sessionId, ok: false, code: outcome.errorCode };
    }));
}
