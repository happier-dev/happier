import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { releaseCompletedServerRequest } from '@/sync/runtime/orchestration/serverScopedRpc/releaseCompletedServerRequest';
import { SESSION_MESSAGE_MODEL_SELECTION_V1_META_KEY } from '@happier-dev/protocol/providers/model-selection';
import { hasRawComposerAttachmentSelectionV1, hasRawSessionAttachmentSelectionV1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { createServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { Session } from '@/sync/domains/state/storageTypes';
import { storage } from '@/sync/domains/state/storage';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';

import { fetchSessionByIdWithServerScope, throwForFailedSessionHydration } from './fetchSessionByIdWithServerScope';
import {
    buildRouteHydrationOptions,
    readRouteHydrationResultKind,
    requireLocalSessionVisibleForRoute,
    type EnsureSessionVisibleForMessageRoute,
} from './localSessionRouteReadiness';
import { CREATED_SESSION_NOT_AVAILABLE_LOCALLY_ERROR } from '@/sync/runtime/sessionMessageDeliveryErrors';
import { HappyError } from '@/utils/errors/errors';
import { resolveServerAccountRequestContext } from './resolveServerAccountRequestContext';
import {
    createServerRequestForResolvedServerScope,
} from './createServerRequestWithServerScope';
import {
    createServerScopedSessionSendMessage,
    projectServerScopedSessionSendMessageResult,
    type ServerScopedSessionSendMessageResult,
    sendSessionMessageWithServerScope,
} from './serverScopedSessionSendMessage';

type AppliedSession = Omit<Session, 'presence'> & { presence?: 'online' | number };

export type RecoverableFollowUpPayload = Readonly<{
    draftText: string;
    displayText?: string | null;
    metaOverrides?: Record<string, unknown> | null;
    profileId?: string | null;
}>;

type RecoverableFollowUpError = Error & {
    recoverableFollowUpPayload?: RecoverableFollowUpPayload;
};

/**
 * The post-spawn first turn is submitted with the Composer's raw pre-admission
 * metadata: its attachments are still drafts, and a media attachment still
 * carries the staged claim the daemon's SessionMedia finalizer replaces during
 * admission. Reading it through the admitted-only projection dropped exactly
 * those attachments, so a media-only first message looked empty and was never
 * sent. The canonical raw-selection owner answers the question this gate
 * actually asks — is there authored attachment input — and keeps a malformed
 * selection on the fail-closed path to the one admission owner's typed error
 * instead of silently discarding the turn. Files the Session already took count too.
 */
function hasAttachmentSelection(metaOverrides: Record<string, unknown> | null | undefined): boolean {
    return hasRawComposerAttachmentSelectionV1(metaOverrides) || hasRawSessionAttachmentSelectionV1(metaOverrides);
}

function buildRecoverableFollowUpPayload(params: Readonly<{
    initialMessageText?: string | null;
    displayText?: string | null;
    metaOverrides?: Record<string, unknown> | null;
    profileId?: string | null;
}>): RecoverableFollowUpPayload | null {
    const draftText = String(params.initialMessageText ?? '');
    if (!draftText.trim() && !hasAttachmentSelection(params.metaOverrides)) {
        return null;
    }

    return {
        draftText,
        displayText: typeof params.displayText === 'string' ? params.displayText : undefined,
        metaOverrides: params.metaOverrides ?? undefined,
        profileId: params.profileId ?? undefined,
    };
}

function attachRecoverableFollowUpPayload(error: unknown, payload: RecoverableFollowUpPayload | null): unknown {
    if (!payload || !(error instanceof Error)) {
        return error;
    }

    const decoratedError = error as RecoverableFollowUpError;
    if (!decoratedError.recoverableFollowUpPayload) {
        decoratedError.recoverableFollowUpPayload = payload;
    }
    return decoratedError;
}

function settleFirstTurnSend(result: ServerScopedSessionSendMessageResult, onFirstTurnAccepted?: () => void): void {
    if (!result.ok) throw Object.assign(createActionExecuteFailureError(result), { message: result.errorCode });
    if (!onFirstTurnAccepted) return;
    const admission = projectServerScopedSessionSendMessageResult(result);
    if ('status' in admission && admission.status === 'accepted') onFirstTurnAccepted();
}

export function readRecoverableFollowUpPayload(error: unknown): RecoverableFollowUpPayload | null {
    if (!(error instanceof Error)) {
        return null;
    }

    const payload = (error as RecoverableFollowUpError).recoverableFollowUpPayload;
    return typeof payload?.draftText === 'string' ? payload : null;
}

function getDefaultActiveSync() {
    return {
        ensureSessionVisibleForMessageRoute: async (sessionId: string, options?: Readonly<{ forceRefresh?: boolean; serverId?: string }>) => {
            const activeSync = getSyncSingleton();
            if (typeof activeSync.ensureSessionVisibleForMessageRoute === 'function') {
                return await activeSync.ensureSessionVisibleForMessageRoute(sessionId, options);
            }
            return undefined;
        },
        refreshSessions: async () => {
            const activeSync = getSyncSingleton();
            if (typeof activeSync.refreshSessions === 'function') {
                await activeSync.refreshSessions();
            }
        },
        enqueuePendingMessage: async (
            sessionId: string,
            text: string,
            displayText?: string,
            metaOverrides?: Record<string, unknown>,
            options?: Readonly<{ localId?: string | null; requestedAction?: import('@happier-dev/protocol/sessions/pending/pendingRequestedActionV1').PendingMessageRequestedActionV1 }>,
        ) => await getSyncSingleton().enqueuePendingMessage(sessionId, text, displayText, metaOverrides, {
            ...options,
            requestedAction: options?.requestedAction ?? { v: 1, kind: 'enqueue' },
        }),
    };
}

type ActiveSyncLike = Readonly<ReturnType<typeof getDefaultActiveSync>>;

function getDefaultApplySessions(): (sessions: AppliedSession[]) => void {
    return (sessions: AppliedSession[]) => {
        const syncWithSessionApply = getSyncSingleton() as unknown as {
            applySessions?: (sessions: AppliedSession[]) => void;
        };

        if (typeof syncWithSessionApply.applySessions === 'function') {
            syncWithSessionApply.applySessions(sessions);
            return;
        }

        const applySessions = storage.getState().applySessions;
        if (typeof applySessions === 'function') {
            applySessions(sessions);
        }
    };
}

/**
 * Post-creation Message admission for Session-ID-bound generic uploads,
 * Temporary Computer settlement and host-created embed first turns. Ordinary
 * non-embed text/mention first turns are admitted inside session.spawn_new.
 */
export function createFollowUpSpawnedSessionWithServerScope(deps?: Readonly<{
    resolveContext?: typeof resolveServerAccountRequestContext;
    fetchSessionById?: typeof fetchSessionByIdWithServerScope;
    sendSessionMessageWithServerScope?: typeof sendSessionMessageWithServerScope;
    activeSync?: Partial<ActiveSyncLike> & Pick<ActiveSyncLike, 'refreshSessions'>;
    ensureSessionVisibleForMessageRoute?: EnsureSessionVisibleForMessageRoute;
    getStoredSession?: (sessionId: string) => Session | null;
    applySessions?: (sessions: AppliedSession[]) => void;
}>): Readonly<{
    followUpSpawnedSessionWithServerScope: (params: Readonly<{
        sessionId: string;
        targetServerId?: string | null;
        initialMessageText?: string | null;
        displayText?: string | null;
        metaOverrides?: Record<string, unknown> | null;
        profileId?: string | null;
        messageLocalId?: string | null;
        onFirstTurnAccepted?: () => void;
    }>) => Promise<void>;
}> {
    const resolveContext = deps?.resolveContext ?? resolveServerAccountRequestContext;
    const fetchSessionById = deps?.fetchSessionById ?? fetchSessionByIdWithServerScope;
    const activeSync = { ...getDefaultActiveSync(), ...(deps?.activeSync ?? {}) };
    const ensureSessionVisibleForMessageRoute = deps?.ensureSessionVisibleForMessageRoute
        ?? activeSync.ensureSessionVisibleForMessageRoute;
    const getStoredSession = deps?.getStoredSession ?? ((sessionId: string) => storage.getState().sessions[sessionId] ?? null);
    const applySessions = deps?.applySessions ?? getDefaultApplySessions();

    const followUpSpawnedSessionWithServerScope = async (params: Readonly<{
        sessionId: string;
        targetServerId?: string | null;
        initialMessageText?: string | null;
        displayText?: string | null;
        metaOverrides?: Record<string, unknown> | null;
        profileId?: string | null;
        messageLocalId?: string | null;
        onFirstTurnAccepted?: () => void;
    }>): Promise<void> => {
        const sessionId = String(params.sessionId ?? '').trim();
        if (!sessionId) {
            throw new Error('Session ID is required');
        }

        const recoverablePayload = buildRecoverableFollowUpPayload(params);

        try {
            const context = await resolveContext({
                serverId: params.targetServerId ?? null,
                preferScoped: true,
            });
            try {
            const sendScopedMessage = deps?.sendSessionMessageWithServerScope
                ?? createServerScopedSessionSendMessage({
                    resolveContext: async () => context,
                    enqueuePendingMessageActive: activeSync.enqueuePendingMessage,
                    getSession: getStoredSession,
                }).sendSessionMessageWithServerScope;
            const trimmedInitialMessage = String(params.initialMessageText ?? '').trim();
            // The computer just started this Session with its model. Not every copy of the Session names that model
            // completely (an Embed's visitor can't read its Provider), so the first message names none.
            const metaOverrides = { [SESSION_MESSAGE_MODEL_SELECTION_V1_META_KEY]: null, ...params.metaOverrides };
            const hasInitialInput = trimmedInitialMessage.length > 0
                || hasAttachmentSelection(params.metaOverrides);

            if (context.scope === 'active') {
                if (hasInitialInput) {
                    await requireLocalSessionVisibleForRoute({
                        sessionId,
                        serverId: params.targetServerId ?? null,
                        getStoredSession,
                        ensureSessionVisibleForMessageRoute,
                    });
                    const result = await sendScopedMessage({
                        sessionId,
                        message: trimmedInitialMessage,
                        serverId: params.targetServerId ?? null,
                        displayText: typeof params.displayText === 'string' ? params.displayText : undefined,
                        metaOverrides,
                        profileId: params.profileId,
                        messageLocalId: params.messageLocalId,
                        providerDeliveryIntent: 'first_turn',
                    });
                    settleFirstTurnSend(result, params.onFirstTurnAccepted);
                    return;
                }

                const [, hydration] = await Promise.all([
                    activeSync.refreshSessions(),
                    typeof ensureSessionVisibleForMessageRoute === 'function'
                        ? ensureSessionVisibleForMessageRoute(
                            sessionId,
                            buildRouteHydrationOptions(params.targetServerId ?? null, true),
                        )
                        : Promise.resolve(undefined),
                ]);
                const hydrationKind = readRouteHydrationResultKind(hydration);
                if (hydrationKind && hydrationKind !== 'available') {
                    const code = hydration && typeof hydration === 'object' && 'errorCode' in hydration
                        && typeof hydration.errorCode === 'string' ? hydration.errorCode : undefined;
                    throw new HappyError(
                        CREATED_SESSION_NOT_AVAILABLE_LOCALLY_ERROR,
                        hydrationKind === 'retryable_failure' || code === 'not_found',
                        { code, details: hydration },
                    );
                }
                if (!getStoredSession(sessionId)) {
                    throw new Error(CREATED_SESSION_NOT_AVAILABLE_LOCALLY_ERROR);
                }
                return;
            }

            if (!context.credentials) {
                throw new Error('Scoped created-session hydration requires target Account credentials');
            }
            const hydrationScope = createServerAccountScope(context.targetServerId, context.targetAccountId);
            if (!hydrationScope) {
                throw new Error('Scoped created-session hydration requires a server-account scope');
            }
            const hydrationRequest = createServerRequestForResolvedServerScope({
                context,
                activeRequest: async () => {
                    throw new Error('Unexpected active request for scoped created-session hydration');
                },
            });
            const hydrationResult = await fetchSessionById({
                sessionId,
                serverId: context.targetServerId,
                activeCredentials: context.credentials,
                activeEncryption: context.encryption,
                sessionDataKeys: new Map<string, Uint8Array>(),
                sessionDataKeyEnvelopes: new Map<string, string>(),
                activeRequest: hydrationRequest,
                authority: {
                    scope: hydrationScope,
                    context,
                    request: hydrationRequest,
                    release: async () => {},
                },
                applySessions,
                getExistingSession: (targetSessionId) => getStoredSession(targetSessionId),
                log: { log: () => {} },
                timeoutMs: context.timeoutMs,
            });
            throwForFailedSessionHydration(hydrationResult);

            if (hasInitialInput) {
                const result = await sendScopedMessage({
                    sessionId,
                    message: trimmedInitialMessage,
                    serverId: context.targetServerId,
                    displayText: typeof params.displayText === 'string' ? params.displayText : undefined,
                    metaOverrides,
                    profileId: params.profileId,
                    messageLocalId: params.messageLocalId,
                    providerDeliveryIntent: 'first_turn',
                });
                settleFirstTurnSend(result, params.onFirstTurnAccepted);
            }
            } finally {
                if (context.scope === 'scoped') await releaseCompletedServerRequest(context);
            }
        } catch (error) {
            throw attachRecoverableFollowUpPayload(error, recoverablePayload);
        }
    };

    return { followUpSpawnedSessionWithServerScope };
}

export const { followUpSpawnedSessionWithServerScope } = createFollowUpSpawnedSessionWithServerScope();
