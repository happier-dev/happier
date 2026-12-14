import { createFirstMessageTitleMetadataUpdater, readFirstMessageTitle } from '@happier-dev/protocol';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { delay } from '@/utils/timing/time';

import { fetchSessionByIdWithServerScope, throwForFailedSessionHydration } from './fetchSessionByIdWithServerScope';
import { resolveServerScopedSessionContext } from './resolveServerScopedSessionContext';
import {
    createServerScopedSessionSendMessage,
    sendSessionMessageWithServerScope,
} from './serverScopedSessionSendMessage';

type AppliedSession = Omit<Session, 'presence'> & { presence?: 'online' | number };

export type EnsureSessionVisibleForMessageRoute = (
    sessionId: string,
    options?: Readonly<{ forceRefresh?: boolean; serverId?: string }>,
) => Promise<unknown>;

// This covers only bounded server-to-client sync propagation after spawn already resolved.
// Provider startup remains owned by the spawn RPC and nonce-settlement budgets.
const POST_SPAWN_SESSION_VISIBILITY_GRACE_MAX_MS = 10_000;
const POST_SPAWN_SESSION_VISIBILITY_POLL_INTERVAL_MS = 250;

export type RecoverableFollowUpPayload = Readonly<{
    draftText: string;
    displayText?: string | null;
    metaOverrides?: Record<string, unknown> | null;
    profileId?: string | null;
}>;

type RecoverableFollowUpError = Error & {
    recoverableFollowUpPayload?: RecoverableFollowUpPayload;
};

function buildRecoverableFollowUpPayload(params: Readonly<{
    initialMessageText?: string | null;
    displayText?: string | null;
    metaOverrides?: Record<string, unknown> | null;
    profileId?: string | null;
}>): RecoverableFollowUpPayload | null {
    const draftText = String(params.initialMessageText ?? '').trim();
    if (!draftText) {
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

/**
 * @deprecated New-session launch retry state is owned by NewSessionLaunchAttempt.
 * Keep this only for recovery payload readers that still validate scoped follow-up errors.
 */
export function readRecoverableFollowUpPayload(error: unknown): RecoverableFollowUpPayload | null {
    if (!(error instanceof Error)) {
        return null;
    }

    const payload = (error as RecoverableFollowUpError).recoverableFollowUpPayload;
    return payload?.draftText ? payload : null;
}

async function ensureSessionHydratedForNavigation(params: Readonly<{
    sessionId: string;
    serverId?: string | null;
    contextTimeoutMs: number;
    getStoredSession: (sessionId: string) => Session | null;
    ensureSessionVisibleForMessageRoute?: EnsureSessionVisibleForMessageRoute;
    isLocalSessionReady?: (session: Session) => boolean;
    sleep: (ms: number) => Promise<void>;
    now: () => number;
    visibilityGraceMs: number;
}>): Promise<Session> {
    const graceMs = Math.max(0, Math.min(
        params.visibilityGraceMs,
        POST_SPAWN_SESSION_VISIBILITY_GRACE_MAX_MS,
        params.contextTimeoutMs,
    ));
    const deadlineMs = params.now() + graceMs;
    const serverId = String(params.serverId ?? '').trim();

    while (true) {
        if (typeof params.ensureSessionVisibleForMessageRoute === 'function') {
            await params.ensureSessionVisibleForMessageRoute(
                params.sessionId,
                serverId ? { forceRefresh: true, serverId } : { forceRefresh: true },
            );
        }

        const session = params.getStoredSession(params.sessionId);
        if (session && (!params.isLocalSessionReady || params.isLocalSessionReady(session))) {
            return session;
        }

        const remainingMs = deadlineMs - params.now();
        if (remainingMs <= 0) {
            throw new Error('Created session is not available locally yet');
        }
        await params.sleep(Math.min(POST_SPAWN_SESSION_VISIBILITY_POLL_INTERVAL_MS, remainingMs));
    }
}

/**
 * Fork navigation consumes the existing spawned-session hydration owner with
 * zero propagation grace: one canonical hydration attempt, then one lineage
 * proof over the materialized session. It deliberately adds no fork-local
 * polling or second readiness owner.
 */
export async function requireLocalSessionVisibleForRoute(params: Readonly<{
    sessionId: string;
    serverId?: string | null;
    getStoredSession: (sessionId: string) => Session | null;
    ensureSessionVisibleForMessageRoute?: EnsureSessionVisibleForMessageRoute | null;
    isLocalSessionReady?: (session: Session) => boolean;
}>): Promise<Session> {
    return await ensureSessionHydratedForNavigation({
        sessionId: params.sessionId,
        serverId: params.serverId,
        contextTimeoutMs: 0,
        getStoredSession: params.getStoredSession,
        ...(params.ensureSessionVisibleForMessageRoute
            ? { ensureSessionVisibleForMessageRoute: params.ensureSessionVisibleForMessageRoute }
            : {}),
        ...(params.isLocalSessionReady
            ? { isLocalSessionReady: params.isLocalSessionReady }
            : {}),
        sleep: async () => {},
        now: Date.now,
        visibilityGraceMs: 0,
    });
}

/**
 * Wait for bounded server-to-client propagation after a successful spawn before
 * requiring the created session to be locally routable.
 */
export async function requireSpawnedSessionVisibleForRoute(params: Readonly<{
    sessionId: string;
    serverId?: string | null;
    getStoredSession: (sessionId: string) => Session | null;
    ensureSessionVisibleForMessageRoute?: EnsureSessionVisibleForMessageRoute | null;
}>): Promise<Session> {
    return await ensureSessionHydratedForNavigation({
        sessionId: params.sessionId,
        serverId: params.serverId,
        contextTimeoutMs: POST_SPAWN_SESSION_VISIBILITY_GRACE_MAX_MS,
        getStoredSession: params.getStoredSession,
        ...(params.ensureSessionVisibleForMessageRoute
            ? { ensureSessionVisibleForMessageRoute: params.ensureSessionVisibleForMessageRoute }
            : {}),
        sleep: delay,
        now: Date.now,
        visibilityGraceMs: POST_SPAWN_SESSION_VISIBILITY_GRACE_MAX_MS,
    });
}

function getDefaultActiveSync() {
    return {
        ensureSessionVisibleForMessageRoute: async (sessionId: string, options?: Readonly<{ forceRefresh?: boolean }>) => {
            if (typeof sync.ensureSessionVisibleForMessageRoute === 'function') {
                await sync.ensureSessionVisibleForMessageRoute(sessionId, options);
            }
        },
        patchSessionMetadata: (...args: Parameters<typeof sync.patchSessionMetadataWithRetry>) => sync.patchSessionMetadataWithRetry(...args),
        refreshSessions: async () => {
            if (typeof sync.refreshSessions === 'function') {
                await sync.refreshSessions();
            }
        },
        enqueuePendingMessage: async (
            sessionId: string,
            text: string,
            displayText?: string,
            metaOverrides?: Record<string, unknown>,
            options?: Readonly<{ localId?: string | null; requestedAction: import('@happier-dev/protocol').PendingRequestedActionV1 }>,
        ) => await sync.enqueuePendingMessage(sessionId, text, displayText, metaOverrides, options),
    };
}

type ActiveSyncLike = Readonly<ReturnType<typeof getDefaultActiveSync>>;

function getDefaultApplySessions(): (sessions: AppliedSession[]) => void {
    return (sessions: AppliedSession[]) => {
        const syncWithSessionApply = sync as unknown as {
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

export function createFollowUpSpawnedSessionWithServerScope(deps?: Readonly<{
    resolveContext?: typeof resolveServerScopedSessionContext;
    fetchSessionById?: typeof fetchSessionByIdWithServerScope;
    sendSessionMessageWithServerScope?: typeof sendSessionMessageWithServerScope;
    activeSync?: Partial<ActiveSyncLike> & Pick<ActiveSyncLike, 'refreshSessions'>;
    ensureSessionVisibleForMessageRoute?: EnsureSessionVisibleForMessageRoute;
    getStoredSession?: (sessionId: string) => Session | null;
    applySessions?: (sessions: AppliedSession[]) => void;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    visibilityGraceMs?: number;
}>): Readonly<{
    followUpSpawnedSessionWithServerScope: (params: Readonly<{
        sessionId: string;
        targetServerId?: string | null;
        initialMessageText?: string | null;
        displayText?: string | null;
        metaOverrides?: Record<string, unknown> | null;
        profileId?: string | null;
        messageLocalId?: string | null;
    }>) => Promise<void>;
}> {
    const resolveContext = deps?.resolveContext ?? resolveServerScopedSessionContext;
    const fetchSessionById = deps?.fetchSessionById ?? fetchSessionByIdWithServerScope;
    const activeSync = { ...getDefaultActiveSync(), ...(deps?.activeSync ?? {}) };
    const ensureSessionVisibleForMessageRoute = deps?.ensureSessionVisibleForMessageRoute
        ?? activeSync.ensureSessionVisibleForMessageRoute;
    const getStoredSession = deps?.getStoredSession ?? ((sessionId: string) => storage.getState().sessions[sessionId] ?? null);
    const applySessions = deps?.applySessions ?? getDefaultApplySessions();
    const sleep = deps?.sleep ?? delay;
    const now = deps?.now ?? Date.now;
    const visibilityGraceMs = deps?.visibilityGraceMs ?? POST_SPAWN_SESSION_VISIBILITY_GRACE_MAX_MS;

    const followUpSpawnedSessionWithServerScope = async (params: Readonly<{
        sessionId: string;
        targetServerId?: string | null;
        initialMessageText?: string | null;
        displayText?: string | null;
        metaOverrides?: Record<string, unknown> | null;
        profileId?: string | null;
        messageLocalId?: string | null;
    }>): Promise<void> => {
        const sessionId = String(params.sessionId ?? '').trim();
        if (!sessionId) {
            throw new Error('Session ID is required');
        }

        const recoverablePayload = buildRecoverableFollowUpPayload(params);

        try {
            const context = await resolveContext({ serverId: params.targetServerId ?? null });
            const sendScopedMessage = deps?.sendSessionMessageWithServerScope
                ?? createServerScopedSessionSendMessage({
                    resolveContext: async () => context,
                    enqueuePendingMessageActive: activeSync.enqueuePendingMessage,
                    getSession: getStoredSession,
                }).sendSessionMessageWithServerScope;
            const initialMessage = params.initialMessageText ?? '';
            const directive = readFirstMessageTitle(initialMessage);
            const message = (directive?.body ?? initialMessage).trim();
            const displayText = typeof params.displayText === 'string'
                ? readFirstMessageTitle(params.displayText)?.body ?? params.displayText
                : undefined;
            const applyInitialTitle = async (): Promise<void> => {
                if (!directive) return;
                await activeSync.patchSessionMetadata(sessionId, createFirstMessageTitleMetadataUpdater(directive.title),
                    { serverId: params.targetServerId, skipUnchanged: true, context });
            };

            if (context.scope === 'active') {
                const explicitTargetServerId = String(params.targetServerId ?? '').trim();
                if (message || directive) {
                    if (!getStoredSession(sessionId)) {
                        await ensureSessionHydratedForNavigation({
                            sessionId,
                            serverId: explicitTargetServerId,
                            contextTimeoutMs: context.timeoutMs,
                            getStoredSession,
                            ensureSessionVisibleForMessageRoute,
                            sleep,
                            now,
                            visibilityGraceMs,
                        });
                    }

                    await applyInitialTitle();
                    if (!message) return;

                    const result = await sendScopedMessage({
                        sessionId,
                        message,
                        serverId: params.targetServerId ?? null,
                        displayText,
                        metaOverrides: params.metaOverrides ?? undefined,
                        profileId: params.profileId,
                        localId: params.messageLocalId,
                        providerDeliveryIntent: 'first_turn',
                    });
                    if (!result.ok) {
                        throw new Error(result.error || 'Failed to send message');
                    }

                    return;
                }

                await activeSync.refreshSessions();
                await ensureSessionHydratedForNavigation({
                    sessionId,
                    serverId: explicitTargetServerId,
                    contextTimeoutMs: context.timeoutMs,
                    getStoredSession,
                    ensureSessionVisibleForMessageRoute,
                    sleep,
                    now,
                    visibilityGraceMs,
                });
                return;
            }

            const hydrationResult = await fetchSessionById({
                sessionId,
                serverId: context.targetServerId,
                activeCredentials: { token: context.token, secret: '' } satisfies AuthCredentials,
                activeEncryption: null,
                sessionDataKeys: new Map<string, Uint8Array>(),
                activeRequest: async (path: string, init: RequestInit) => {
                    throw new Error(`Unexpected active scoped request for ${path}`);
                },
                applySessions,
                context,
                getExistingSession: (targetSessionId) => getStoredSession(targetSessionId),
                log: { log: () => {} },
            });
            throwForFailedSessionHydration(hydrationResult);
            await applyInitialTitle();

            if (message) {
                const result = await sendScopedMessage({
                    sessionId,
                    message,
                    serverId: context.targetServerId,
                    displayText,
                    metaOverrides: params.metaOverrides ?? undefined,
                    profileId: params.profileId,
                    localId: params.messageLocalId,
                    providerDeliveryIntent: 'first_turn',
                });
                if (!result.ok) {
                    throw new Error(result.error || 'Failed to send message');
                }
            }
        } catch (error) {
            throw attachRecoverableFollowUpPayload(error, recoverablePayload);
        }
    };

    return { followUpSpawnedSessionWithServerScope };
}

export const { followUpSpawnedSessionWithServerScope } = createFollowUpSpawnedSessionWithServerScope();
