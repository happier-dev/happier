import type { SessionSpawnNewInitialInputDispositionV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import type { SessionSpawnNewInitialInputV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1, type RawIngressStructuredInputV1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { deriveSessionCreationTagV1, PRESENT_USER_SESSION_CREATION_NAMESPACE } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { buildSessionSpawnInitialInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';
import { actionOperationPresentationCoordinator } from '@/components/inbox/actionOperations/actionOperationPresentationRuntime';
import { getSessionInputFailureLabelKey, isAnotherAccountsUnsentMessage, isRetryableNewSessionFirstTurn } from '@/components/sessions/pending/pendingMessageVisualState';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { t } from '@/text';
import { hasSessionInputAtHome, hasSessionMessageAtHome, readConflictingSessionMessageArrival } from '@/sync/api/session/sessionMessageInvocationApi';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    buildOutgoingUserTextRecord,
    clearLocalOutboundUserMessage,
    projectLocalOutboundUserMessage,
} from '@/sync/domains/messages/outgoingUserMessage';
import type { ModelMode, PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import { storage } from '@/sync/domains/state/storage';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import { captureActiveServerAccountScopeCurrentness } from '@/sync/domains/scope/activeServerAccountScope';
import type { QualifiedActionOperation } from '@/sync/domains/actionOperations/qualifiedActionOperation';
import { sync } from '@/sync/sync';
import { getSessionStorageKind } from '@/sync/domains/session/sessionStorageKind';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { isCreatedSessionUnavailableLocally, requireLocalSessionVisibleForRoute,
    requireSpawnedSessionVisibleForRoute } from '@/sync/runtime/orchestration/serverScopedRpc/localSessionRouteReadiness';
import { sessionScreenSingular } from '@/components/navigation/root/sessionScreenSingular';
import { buildManualSessionCreationKey } from '@/sync/domains/session/spawn/manualSessionSpawnOperation';
import { resolveSessionOpenDestinationRoute } from '@/sync/ops/actions/sessionOpenDestinationRoute';
import type { SessionOpenDestination } from '@happier-dev/protocol/actions/sessionOpenDestination';

type CreatedNewSessionRouter = Readonly<{
    replace(path: unknown, options?: unknown): void;
}>;

export type PresentCreatedNewSessionResult = 'opened' | 'inactive' | 'unavailable';

type NewSessionFirstTurnProjection = Readonly<{
    sessionId: string;
    localId: string;
    text: string;
    displayText?: string;
    metaOverrides?: Record<string, unknown>;
    fallbackAgentId?: string | null;
    fallbackPermissionMode?: PermissionMode | null;
    fallbackModelMode?: ModelMode | null;
    authorScope?: ServerAccountScope;
}>;

function projectNewSessionFirstTurn(params: NewSessionFirstTurnProjection, pendingLaunch?: PendingMessage['pendingLaunch']): void {
    const state = storage.getState();
    const session = state.sessions[params.sessionId] ?? null;
    const modelMode = session?.modelMode || params.fallbackModelMode;
    const permissionMode = session?.permissionMode || params.fallbackPermissionMode || 'default';
    const rawRecord = buildOutgoingUserTextRecord({
        text: params.text,
        displayText: params.displayText ?? params.text,
        metaOverrides: params.metaOverrides,
        agentId: params.fallbackAgentId ?? null,
        permissionMode,
        modelMode,
        settings: state.settings,
        session,
    });
    // Only an accepted first input may claim the agent is working on it.
    if (session && !pendingLaunch) {
        storage.getState().markSessionOptimisticThinking(params.sessionId);
    }
    projectLocalOutboundUserMessage({
        sessionId: params.sessionId,
        localId: params.localId,
        text: params.text,
        displayText: params.displayText ?? params.text,
        rawRecord,
        authorScope: params.authorScope,
        ...(pendingLaunch
            ? { pendingLaunch, sendState: pendingLaunch.state === 'starting' ? undefined : 'failed' }
            : { deliveryStatus: 'accepted' }),
    });
    // The Agent may have taken it before its start was confirmed; a Direct Session's queue says so.
    if (!pendingLaunch && getSessionStorageKind(session) === 'direct') {
        fireAndForget(sync.fetchPendingMessages(params.sessionId, params.authorScope, undefined, { invalidateSnapshot: true }),
            { tag: 'presentCreatedNewSession.directFirstMessage' });
    }
}

export function projectAcceptedNewSessionFirstTurn(params: NewSessionFirstTurnProjection): void {
    projectNewSessionFirstTurn(params);
}

/**
 * The Session is committed but its launch still owns the first input: paint it unconfirmed, owned by
 * the launch (no Message writer acts on it), and never claim the agent accepted it.
 */
export function projectLaunchingNewSessionFirstTurn(params: NewSessionFirstTurnProjection): void {
    projectNewSessionFirstTurn(params, { state: 'starting' });
}

/**
 * The reason to show under "wasn't sent", only for a definite refusal. An id conflict means Home already holds
 * a message under this id, so it stays unconfirmed like every unknown outcome.
 */
export function getFirstTurnRefusalLabelKey(result: SessionSpawnNewInitialInputDispositionV1 | null | undefined) {
    return result?.status === 'rejected' && result.code !== 'session_input_idempotency_conflict'
        ? getSessionInputFailureLabelKey({ code: result.code }) : null;
}

async function ensureCreatedSessionVisible(params: Readonly<{
    sessionId: string;
    serverId: string;
    keepSourceIfUnavailable?: true;
}>): Promise<void> {
    const requireVisible = params.keepSourceIfUnavailable ? requireLocalSessionVisibleForRoute : requireSpawnedSessionVisibleForRoute;
    await requireVisible({
        forceRefresh: false,
        sessionId: params.sessionId,
        serverId: params.serverId,
        getStoredSession: (sessionId) => storage.getState().sessions[sessionId] ?? null,
        ensureSessionVisibleForMessageRoute: typeof sync.ensureSessionVisibleForMessageRoute === 'function'
            ? sync.ensureSessionVisibleForMessageRoute
            : null,
    });
}

/** A waiting message moves from the Session's queue to the conversation, so the queue is read first. */
async function readWaitingFirstTurn(params: Readonly<{ sessionId: string; authorScope: ServerAccountScope; localId: string }>) {
    // Reading the stored text needs the Session's own key, which arrives with the Session.
    await ensureCreatedSessionVisible({ sessionId: params.sessionId, serverId: params.authorScope.serverId });
    await sync.fetchPendingMessages(params.sessionId, params.authorScope);
    return storage.getState().sessionPending[params.sessionId]?.messages.find(message =>
        message.source === 'server_pending' && message.localId === params.localId);
}

export function hasManualNewSessionFirstTurnArrived(params: Readonly<{
    sessionId: string;
    authorScope: ServerAccountScope;
    requestId: string;
    deliveredOnly?: true;
}>): Promise<boolean> {
    const localId = buildSessionSpawnInitialInputLocalIdV1({
        sessionCreationTag: deriveSessionCreationTagV1({
            callerCreationNamespace: PRESENT_USER_SESSION_CREATION_NAMESPACE,
            creationKey: buildManualSessionCreationKey(params.requestId),
        }),
    });
    const message = { scope: params.authorScope, sessionId: params.sessionId, localId };
    return (params.deliveredOnly ? hasSessionMessageAtHome({ ...message, isCurrent: () => true })
        : hasSessionInputAtHome(message)).catch(() => false);
}

/** Confirm an uncertain first input against the content Home holds under its original id. */
export async function confirmNewSessionFirstTurn(params: Readonly<{
    sessionId: string;
    authorScope: ServerAccountScope;
    text: string | null | undefined;
    expectedHomePictureUploadIds?: readonly string[];
}>, result: SessionSpawnNewInitialInputDispositionV1): Promise<SessionSpawnNewInitialInputDispositionV1> {
    if (result.status !== 'outcomeUnknown' || params.text == null) return result;
    try {
        if (params.expectedHomePictureUploadIds === undefined) {
            const waiting = await readWaitingFirstTurn({ ...params, localId: result.localId });
            if (waiting?.text === params.text) return { status: 'alreadyAccepted', localId: result.localId };
        }
        const arrival = await readConflictingSessionMessageArrival({ scope: params.authorScope, sessionId: params.sessionId,
            localId: result.localId, message: params.text,
            expectedHomePictureUploadIds: params.expectedHomePictureUploadIds, isCurrent: () => true });
        return arrival === 'arrived' ? { status: 'alreadyAccepted', localId: result.localId } : result;
    } catch {
        return result;
    }
}

export function projectSettledNewSessionFirstTurn(
    params: NewSessionFirstTurnProjection & Readonly<{
        authorScope: ServerAccountScope;
        sourceKey?: string;
        homePictures?: Extract<PendingMessage['pendingLaunch'], { state: 'unresolved' }>['homePictures'];
    }>,
    result: SessionSpawnNewInitialInputDispositionV1 | null,
    authoredInput?: Pick<SessionSpawnNewInitialInputV1, 'text' | 'reviewComments'> & Readonly<{
        structuredInput?: RawIngressStructuredInputV1;
    }>,
): void {
    if (result?.status === 'accepted' || result?.status === 'alreadyAccepted') {
        projectAcceptedNewSessionFirstTurn({ ...params, localId: result.localId });
        return;
    }
    const review = authoredInput?.reviewComments;
    const refusalLabel = getFirstTurnRefusalLabelKey(result);
    projectNewSessionFirstTurn({
        ...params,
        localId: result?.status === 'outcomeUnknown' ? result.localId : params.localId,
        text: authoredInput?.text ?? params.text,
        displayText: params.displayText ?? review?.displayText ?? params.text,
        metaOverrides: {
            ...(authoredInput?.structuredInput ? { [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: authoredInput.structuredInput } : {}),
            ...(review ? { happier: { kind: 'review_comments.v1', payload: { sessionId: params.sessionId, comments: review.comments } } } : {}),
        },
    }, {
        ...(refusalLabel ? { state: 'failed', draftId: null, message: t(refusalLabel) } : { state: 'unresolved' }),
        ...(params.sourceKey === undefined ? {} : { sourceKey: params.sourceKey }),
        ...(params.homePictures ? { homePictures: params.homePictures } : {}),
    });
}

/**
 * Settles a presented launch's first message without a terminal acceptance: `failed` keeps the text
 * with the typed reason; `unresolved` says the outcome is unknown (its committed twin still retires it).
 */
export function settleNewSessionFirstTurnLaunch(params: Readonly<{
    sessionId: string;
    localId: string;
    settlement: Exclude<NonNullable<PendingMessage['pendingLaunch']>, Readonly<{ state: 'starting' }>>;
}>): void {
    const row = storage.getState().sessionPending[params.sessionId]?.messages
        .find(message => message.localId === params.localId && message.pendingLaunch !== undefined);
    if (!row?.pendingLaunch) return;
    const previous = row.pendingLaunch.state === 'starting' ? undefined : row.pendingLaunch;
    storage.getState().upsertPendingMessage(params.sessionId, {
        ...row,
        ...(params.settlement.state === 'failed' && params.settlement.failure?.retryable === true
            ? { sendState: 'failed' as const }
            : {}),
        pendingLaunch: {
            ...(previous?.homePictures ? { homePictures: previous.homePictures } : {}),
            ...(previous?.sourceKey === undefined ? {} : { sourceKey: previous.sourceKey }),
            ...params.settlement,
        },
    });
}

/** Find the original Session for an unresolved send from a source that has reopened. */
export function findPendingNewSessionFirstTurnBySource(params: Readonly<{
    sourceKey: string;
    text: string;
    authorScope: ServerAccountScope;
}>): Readonly<{ sessionId: string; localId: string }> | null {
    for (const [sessionId, bucket] of Object.entries(storage.getState().sessionPending)) {
        const message = bucket.messages.find(row => isRetryableNewSessionFirstTurn(row)
            && row.pendingLaunch.state === 'unresolved'
            && row.pendingLaunch.sourceKey === params.sourceKey && row.text === params.text
            && !isAnotherAccountsUnsentMessage(row, params.authorScope));
        if (message?.localId) return { sessionId, localId: message.localId };
    }
    return null;
}

/** The launch handed its first input to another owner (for example the Session's own composer draft). */
export function clearLaunchingNewSessionFirstTurn(params: Readonly<{ sessionId: string; localId: string }>): void {
    const row = storage.getState().sessionPending[params.sessionId]?.messages
        .find(message => message.localId === params.localId && message.pendingLaunch !== undefined);
    if (row) clearLocalOutboundUserMessage(params);
}

export function buildCreatedNewSessionHref(params: Readonly<{
    sessionId: string;
    serverId: string;
    destination?: SessionOpenDestination;
    suffix?: string;
}>): string {
    return buildScopedSessionRouteHref({
        ...params,
        ...(params.destination === undefined ? null : resolveSessionOpenDestinationRoute(params.destination)),
    });
}

/**
 * Owns the visual custody handoff from New Session to the created session.
 * The source surface remains intact until the destination can render, and any
 * accepted first-turn projection is installed in that same crossover frame.
 */
export async function presentCreatedNewSession(params: Readonly<{
    sessionId: string;
    serverId: string;
    accountId: string;
    requestId: string;
    router: CreatedNewSessionRouter;
    /** A Docked composer goes to the Session instead of presenting it in place. */
    opensDestination?: boolean;
    href?: string | null;
    destination?: SessionOpenDestination;
    isStillActive?: () => boolean;
    prepareDestination?: () => void;
    operation?: QualifiedActionOperation;
    /** A prepared Bot draft can display its confirmed wait while the chat is unavailable. */
    keepSourceIfUnavailable?: true;
}>): Promise<PresentCreatedNewSessionResult> {
    const accountCurrentness = captureActiveServerAccountScopeCurrentness();
    try {
        await ensureCreatedSessionVisible(params);
    } catch (error) {
        if (params.keepSourceIfUnavailable && isCreatedSessionUnavailableLocally(error)) return 'unavailable';
        throw error;
    }

    if (!accountCurrentness.isCurrent() || (params.isStillActive && !params.isStillActive())) {
        return 'inactive';
    }

    params.prepareDestination?.();
    params.router.replace(params.href ?? buildCreatedNewSessionHref(params), {
        dangerouslySingular: sessionScreenSingular,
        ...(params.opensDestination ? { opensDestination: true } : {}),
    });
    actionOperationPresentationCoordinator.acknowledgeRequestPresented({
        serverId: params.serverId,
        accountId: params.accountId,
        requestId: params.requestId,
    }, params.operation);
    return 'opened';
}
