import { readUiSessionAwarenessWorkStatus, type UiSessionManagedWakeFacts } from '@/sync/domains/session/attention/runtimePresentation';
import { useSessionArchivePending } from '@/hooks/session/useSessionArchivePending';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { projectUiSessionAwareness, type UiSessionAwarenessContentFacts, type UiSessionAwarenessProjection } from '@/sync/domains/session/awareness/sessionAwareness';
import { readSessionRuntimeObservation } from '@/sync/domains/session/sessionRuntimeObservation';
import { resolveSessionAwarenessContentLabel } from '@/sync/domains/session/awareness/sessionAwarenessContentLabels';
import { isSessionAwarenessContentReadableV1 } from '@happier-dev/protocol/sessions/awareness/availability';
import type { SessionAwarenessProjectionV1 } from '@happier-dev/protocol/sessions/awareness/projectionV1';
import { readSessionAwarenessWorkStatusV1, SESSION_STATUS_LABEL_KEYS_V1, type SessionAwarenessPresentationFactsV1, type SessionAwarenessPresentationStateV1, type SessionStatusLabelKeyV1 } from '@happier-dev/protocol/sessions/awareness/presentationV1';
import { readSessionDirectoryKind } from '@happier-dev/protocol/sessions/metadata/directory';
import { projectSessionSummaryV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readSessionBotV1, readSessionBotFaceV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { isVoiceConversationCustodySessionMetadata } from '@/voice/persistence/voiceConversationSystemSessionLookup';
import * as React from 'react';
import { useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { resolveAgentActivityStatusPresentation } from '@/components/sessions/agents/presentation/sessionAgentActivityPresentation';
import { readRelativeTimeShortRefreshAtMs } from '@/utils/time/formatShortRelativeTime';
import { Message } from "@happier-dev/session-core/messages";
import { storage, useSession, useSessionStatusPendingFacts } from '@/sync/domains/state/storage';
import { formatMachineDisplayNameParts, formatMachinePhraseName, getMachineDisplayNameParts, getSettledMachineDisplayName, isMachineDisplayNamePending } from './machineDisplayNames';
import { getActiveServerId } from '@/sync/domains/server/serverProfiles';
import { readConfiguredSessionAgentTitle } from '@/sync/domains/session/resolveSessionActionDefaultBackendTitle';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { resolveAgentCatalogProjection } from '@/agents/backendCatalog/agentCatalogProjection';
import { resolveSessionWorkspaceDisplayPresentation } from '@/sync/domains/session/listing/sessionWorkspaceDisplayPresentation';
import { readProjectWorkspaceRefs } from '@/sync/store/domains/projectAccountRows';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import {
    isFreshTimestamp,
    readSessionRuntimePresentationFreshnessExpirations,
    SESSION_OPTIMISTIC_PENDING_THINKING_MS,
    SESSION_RUNTIME_STATUS_STALE_SIGNAL_MS,
} from '@/sync/domains/session/attention/runtimePresentation';
import {
    listPendingPermissionRequestsFromSession,
    listPendingTranscriptRequests as listPendingTranscriptRequestsFromSession,
    listPendingUserActionRequestsFromSession,
    readPendingRequestSummaryFromSession,
    shouldReadTranscriptForPendingSessionRequests,
    type SessionPendingRequest,
} from '@/sync/domains/session/pending/listPendingSessionRequests';
import {
    readDisplayMachineIdForSession,
    readDisplayIdentityForSession,
    readDisplayMachineTargetForSession,
    readDisplayPathForSession,
} from '@/sync/ops/sessionMachineTarget';
import { readSessionDisplayTitleField } from '@/sync/state/selectors';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { createSessionListPresentationSource, readSessionListRenderableOwnerMetadataView, readSessionListRenderableSharedMetadata,
    readSessionListPresentationRuntime, readSessionListPresentationPendingFlags, readSessionListPresentationPendingObservedAt,
    readSessionListPresentationDisplay,
    type SessionListPresentationSource } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { t } from '@/text';
import { isSessionContentReadable, isSessionContentUnsettled, readSessionContentAvailability, type SessionContentAvailabilitySubject } from '@/sync/domains/session/encryptedContentAvailability';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { formatSessionPath, readSessionPathName } from './formatPathRelativeToHome';
import { useUnistyles } from 'react-native-unistyles';
import type { SessionPersonalAttentionProjectionV1 } from '@happier-dev/protocol/sessions/personal/attention';
import { withOthersMessageAttention } from '@/sync/domains/session/readState/sessionViewerAttention';
export { formatPathRelativeToHome } from './formatPathRelativeToHome';

/**
 * The canonical presented answer for one Session's awareness: which state it is in, how that
 * state is worded, and whether it is worth saying at all. It carries no colour, dot, pill
 * variant or animation — those belong to each presenter's own chrome.
 */
export type SessionAwarenessPresentationV1 = Readonly<{
    state: SessionAwarenessPresentationStateV1;
    actionRequiredReason?: ReturnType<typeof readSessionAwarenessWorkStatusV1>['actionRequiredReason'];
    statusText: string;
    statusLabelKey?: SessionStatusLabelKeyV1;
    detailText?: string;
    nextRetryAtMs?: number;
    /** The canonical owner's judgement that this state needs no badge (idle online, archived). */
    quiet: boolean;
}>;

type UiSessionAwareness = SessionAwarenessPresentationFactsV1 & UiSessionManagedWakeFacts & UiSessionAwarenessContentFacts
    & Pick<UiSessionAwarenessProjection, 'othersMessageWaiting' | 'waitsForOwner' | 'turnRetryServiceLabel'>
    & Readonly<{ viewer?: Readonly<{ attention: Pick<SessionPersonalAttentionProjectionV1, 'primary'> }> }>;

export function presentSessionGoalLabelV1(title: string): string {
    return t('session.workState.badge.goal', { title });
}

export function presentSessionAwarenessNowLineV1(awareness: Pick<SessionAwarenessProjectionV1, 'nowLine' | 'nowLineKind'>): string | undefined {
    return awareness.nowLine && awareness.nowLineKind === 'goal' ? presentSessionGoalLabelV1(awareness.nowLine) : awareness.nowLine;
}

export interface SessionStatus {
    actionRequiredReason?: ReturnType<typeof readSessionAwarenessWorkStatusV1>['actionRequiredReason'];
    waitingForRunSetupAnswer?: true;
    /** Optional authored explanation, independent of the runtime-derived status label. */
    statusReason?: string;
    /**
     * The canonical projection this status was localized from. Required, not optional: a consumer
     * that has a `SessionStatus` always has the semantic answer too, so none of them needs a
     * second derivation path to fall back to.
     */
    awareness: UiSessionAwarenessProjection;
    state: SessionAwarenessPresentationStateV1;
    isConnected: boolean;
    bucket: ReturnType<typeof readSessionAwarenessWorkStatusV1>['bucket'];
    tone: ReturnType<typeof readSessionAwarenessWorkStatusV1>['tone'];
    statusText: string;
    statusLabelKey?: SessionStatusLabelKeyV1;
    detailText?: string;
    nextRetryAtMs?: number;
    shouldShowStatus: boolean;
    statusColor: string;
    statusDotColor: string;
    isPulsing?: boolean;
    /** The host-published retry of the working turn (unreachable Provider, rate limit…); Stop cancels it. */
    turnRetry?: SessionAwarenessProjectionV1['turnRetry'];
}
export const OPTIMISTIC_SESSION_THINKING_TIMEOUT_MS = SESSION_OPTIMISTIC_PENDING_THINKING_MS;
export { SESSION_RUNTIME_STATUS_STALE_SIGNAL_MS };

export type PendingPermissionRequest = SessionPendingRequest;

type SessionStatusSource = Session | SessionListRenderableSession;
type SessionDisplayNameSource = Readonly<{
    id: string;
    serverId?: string;
    metadata: unknown;
    metadataLayoutVersion?: number;
    ownerMetadataView?: unknown;
    lockedDisplayTitle?: string | null;
    access?: Session['access'];
    accessLevel?: Session['accessLevel'];
}>;
/** A name that depends on whether the content is read: the caller passes the content facts of the Session it names. */
type SessionContentNameSource = SessionDisplayNameSource & SessionContentAvailabilitySubject;
type SessionStatusColors = Readonly<{
    connected: string;
    connecting: string;
    actionRequired: string;
    disconnected: string;
    error: string;
    default: string;
}>;
/** Text roles for the status words; the dot keeps the state colour, small text needs the deeper ink. */
type SessionStatusTextColors = Readonly<{
    danger: string;
    attention: string;
    default: string;
}>;
type GetSessionStatusOptions = UiSessionManagedWakeFacts & Readonly<{
    presentationSource?: SessionListPresentationSource;
    archiving?: boolean;
    includeTitle?: boolean;
    /** Work rows already carry an age, while Session-list rows can retain Last seen. */
    disconnectedTextMode?: 'lastSeen' | 'offline';
    vibingIndex?: number;
    statusColors?: SessionStatusColors;
    /** Without text roles the words reuse the dot colour. */
    statusTextColors?: SessionStatusTextColors;
    hasPendingUserMessages?: boolean;
    optimisticPendingUserMessageAt?: number | null;
    pendingRequests?: PendingRequestSummary;
}>;
type GetSessionStatusOptionsInput = number | GetSessionStatusOptions;
type UseSessionStatusOptions = Readonly<{
    subscribeToSession?: boolean;
    subscribeToTranscript?: boolean;
    subscribeToClock?: boolean;
}>;

/** Hook inputs while no Session is bound. Never published as a Session or rendered as a status. */
const UNBOUND_SESSION_STATUS_SOURCE: SessionListRenderableSession = Object.freeze({
    id: '', seq: 0, createdAt: 0, updatedAt: 0, active: false, activeAt: 0,
    metadataVersion: 0, agentStateVersion: 0, metadata: null, thinking: false, thinkingAt: 0,
});

/**
 * The owner metadata view a display helper may read. A hydrated Session keeps it in its own
 * field; a list row composes it into `metadata`. Reading a row through the Session-only reader
 * found no owner view, so an owner's untitled row said "Untitled session" while its detail header
 * named the workspace — and a locked row then fell to "Encrypted session".
 * Narrow display projections retain `ownerMetadataView` without runtime `agentState`.
 */
function readDisplayOwnerMetadata(session: SessionDisplayNameSource): ReturnType<typeof readSessionOwnerMetadataView> {
    return 'ownerMetadataView' in session || 'agentState' in session
        ? readSessionOwnerMetadataView(session)
        : readSessionListRenderableOwnerMetadataView(session);
}

/**
 * The machine a Session ran on, as the Session itself recorded it: the name every surface falls back
 * to while that Machine's record is not loaded, so one page never names it in one pane and not the next.
 */
export function readSessionOwnerHostName(session: SessionDisplayNameSource): string | null {
    const host = readDisplayOwnerMetadata(session)?.host?.trim();
    return host ? host : null;
}

function readPrivateDisplayMachineTarget(
    session: SessionDisplayNameSource,
    ownerMetadata: ReturnType<typeof readSessionOwnerMetadataView>,
    serverId?: string | null,
): { machineId: string; basePath: string } | null {
    const resolvedServerId = serverId?.trim() || session.serverId;
    if (session.metadataLayoutVersion === 1) {
        if (!ownerMetadata) return null;
        const target = readDisplayIdentityForSession({
            sessionId: session.id,
            serverId: resolvedServerId,
            metadata: ownerMetadata,
            preferProvidedMetadata: true,
        });
        return target.machineId && target.basePath ? target : null;
    }
    if (session.metadataLayoutVersion !== undefined && session.metadataLayoutVersion !== 0) {
        return null;
    }
    return readDisplayMachineTargetForSession({
        sessionId: session.id,
        serverId: resolvedServerId,
        metadata: ownerMetadata,
    });
}

const DEFAULT_SESSION_STATUS_COLORS: SessionStatusColors = {
    connected: '#34C759',
    connecting: '#007AFF',
    actionRequired: '#FF9500',
    disconnected: '#999999',
    error: '#FF3B30',
    default: '#8E8E93',
};

export function listPendingTranscriptRequests(
    session: Session,
    messages?: ReadonlyArray<Message>,
): PendingPermissionRequest[] {
    return listPendingTranscriptRequestsFromSession(session, messages);
}

export function listPendingPermissionRequests(session: Session, messages?: ReadonlyArray<Message>): PendingPermissionRequest[] {
    return listPendingPermissionRequestsFromSession(session, messages);
}

export function listPendingUserActionRequests(session: Session, messages?: ReadonlyArray<Message>): PendingPermissionRequest[] {
    return listPendingUserActionRequestsFromSession(session, messages);
}

export function shouldReadTranscriptForPendingRequests(session: Session): boolean {
    return shouldReadTranscriptForPendingSessionRequests(session);
}

type PendingRequestSummary = Readonly<{
    hasPendingPermissionRequests: boolean;
    hasPendingUserActionRequests: boolean;
    pendingRequestObservedAt: number | null;
}>;

function readPendingRequestSummary(
    session: SessionStatusSource,
    source?: GetSessionStatusOptions['presentationSource'],
): PendingRequestSummary {
    if (!source && 'agentState' in session) return readPendingRequestSummaryFromSession(session);
    source ??= createSessionListPresentationSource(session);
    const flags = readSessionListPresentationPendingFlags(source);
    return {
        hasPendingPermissionRequests: flags.hasPendingPermissionRequests,
        hasPendingUserActionRequests: flags.hasPendingUserActionRequests,
        pendingRequestObservedAt: flags.hasPendingPermissionRequests || flags.hasPendingUserActionRequests
            ? readSessionListPresentationPendingObservedAt(source)
            : null,
    };
}

/** `nextTurnInputs`: how many of the counted inputs a loaded queue knows to be host notes for the next turn, not messages. */
export function hasPendingUserMessagesFromSource(session: Pick<SessionListRenderableSession, 'pendingCount'>, nextTurnInputs = 0): boolean {
    const { pendingCount } = session;
    return typeof pendingCount === 'number' && Number.isFinite(pendingCount) && pendingCount > nextTurnInputs;
}

type RuntimeStatusFreshnessRefreshInput = Readonly<{
    session: SessionStatusSource;
    hasPendingPermissionRequests: boolean;
    hasPendingUserActionRequests: boolean;
    pendingRequestObservedAt: number | null;
    hasPendingUserMessages: boolean;
    optimisticPendingUserMessageAt: number | null;
}>;

function readRuntimeStatusDeadline(
    input: RuntimeStatusFreshnessRefreshInput,
    nowMs: number,
): number | null {
    const session = readSessionRuntimeObservation(input.session);

    const expirations = readSessionRuntimePresentationFreshnessExpirations({
        id: session.id,
        serverId: session.serverId,
        active: session.active,
        activeAt: session.activeAt,
        archivedAt: session.archivedAt,
        presence: session.presence,
        thinking: session.thinking,
        thinkingAt: session.thinkingAt,
        optimisticThinkingAt: session.optimisticThinkingAt ?? input.optimisticPendingUserMessageAt ?? null,
        hasPendingUserMessages: input.hasPendingUserMessages,
        latestTurnStatus: session.latestTurnStatus,
        latestTurnStatusObservedAt: session.latestTurnStatusObservedAt,
        runtimeActivityState: session.runtimeActivityState ?? 'unknown',
        runtimeActivityActiveCount: session.runtimeActivityActiveCount ?? null,
        runtimeActivityScheduledWake: session.runtimeActivityScheduledWake,
        runtimeActivityObservedAt: session.runtimeActivityObservedAt ?? null,
        runtimeActivityRevision: session.runtimeActivityRevision ?? null,
        hasPendingPermissionRequests: input.hasPendingPermissionRequests,
        hasPendingUserActionRequests: input.hasPendingUserActionRequests,
        pendingRequestObservedAt: input.pendingRequestObservedAt,
    }, nowMs);
    const next = Math.min(...expirations.filter(expiresAtMs => expiresAtMs > nowMs));
    return Number.isFinite(next) ? next : null;
}

/** Next presentation change from these Session facts, for consumers of the shared runtime clock. */
export function readSessionStatusNextRefreshAtMs(session: SessionStatusSource, nowMs: number): number | null {
    const pending = readPendingRequestSummary(session);
    return readRuntimeStatusDeadline({
        session,
        hasPendingPermissionRequests: pending.hasPendingPermissionRequests,
        hasPendingUserActionRequests: pending.hasPendingUserActionRequests,
        pendingRequestObservedAt: pending.pendingRequestObservedAt,
        hasPendingUserMessages: hasPendingUserMessagesFromSource(session),
        optimisticPendingUserMessageAt: null,
    }, nowMs);
}

export function shouldShowAbortButtonForSessionState(
    state: SessionAwarenessPresentationStateV1,
    actionRequiredReason?: SessionStatus['actionRequiredReason'],
    operationalReasons?: UiSessionAwareness['operational']['reasons'],
): boolean {
    // Abort should only be available when there's an in-flight operation or a permission gate.
    // Idle online sessions are represented as `waiting` today. Blocked queued input alone has
    // nothing to stop, but an answer can run beside it.
    if (state === 'action_required') return actionRequiredReason !== 'blocked_input' || operationalReasons?.includes('working') === true;
    return state === 'thinking' || state === 'permission_required';
}

function resolveGetSessionStatusOptions(options?: GetSessionStatusOptionsInput): GetSessionStatusOptions {
    if (typeof options === 'number') return { vibingIndex: options };
    return options ?? {};
}

/**
 * Get the current state of a session based on presence and thinking status.
 * Uses centralized session state from storage.ts
 */
/**
 * Localized words for Protocol's shared presentation precedence. Readability, lifecycle,
 * runtime and freshness are decided there, along with Work buckets and tones. Every presenter —
 * the list row, the Session header and the Companion Summary pill — consumes this answer and
 * adds only its own chrome (colour, dot, pill variant, visibility).
 */
export function presentSessionAwarenessV1(
    awareness: UiSessionAwareness,
    options?: Readonly<{
        /** `activeAt` for the "last seen" wording; omit it for a plain disconnected label. */
        lastSeenAtMs?: number | null;
        disconnectedTextMode?: 'lastSeen' | 'offline';
        /** The caller's already-chosen working wording; omitted callers get the static one. */
        workingLabel?: string;
        /** Observation uncertainty changes the wording without settling reported work. */
        freshness?: UiSessionAwareness['freshness'];
        toolServersStarting?: UiSessionAwareness['toolServersStarting'];
        turnRetry?: UiSessionAwareness['turnRetry'];
        turnRetryServiceLabel?: UiSessionAwareness['turnRetryServiceLabel'];
        quietManualStanding?: true;
        staleSinceObservationAtMs?: UiSessionAwareness['staleSinceObservationAtMs'];
        othersMessageWaiting?: boolean;
        waitsForOwner?: boolean;
        /** The person's own reminder is what brings the Session up; nothing new was written. */
        reminderDue?: boolean;
    }>,
): SessionAwarenessPresentationV1 {
    const status = readUiSessionAwarenessWorkStatus({ awareness });
    const presented = presentSessionAwarenessStateV1(status.state, {
        ...options, freshness: awareness.freshness, turnRetry: awareness.turnRetry, turnRetryServiceLabel: awareness.turnRetryServiceLabel,
        contentReadFailure: awareness.contentReadFailure,
        toolServersStarting: awareness.toolServersStarting,
        quietManualStanding: status.quietManualStanding,
        staleSinceObservationAtMs: awareness.staleSinceObservationAtMs,
        othersMessageWaiting: status.actionRequiredReason === 'blocked_input' && awareness.othersMessageWaiting,
        waitsForOwner: readWaitsForOwner(status, awareness),
        reminderDue: awareness.viewer?.attention.primary === 'reminder_due',
    });
    return status.actionRequiredReason ? { ...presented, actionRequiredReason: status.actionRequiredReason } : presented;
}

/** The presented state is a request this person cannot answer: it is news about the owner, not an ask. */
function readWaitsForOwner(
    status: Pick<ReturnType<typeof readUiSessionAwarenessWorkStatus>, 'state' | 'actionRequiredReason'>,
    awareness: Pick<UiSessionAwareness, 'waitsForOwner'>,
): boolean {
    return awareness.waitsForOwner === true
        && (status.state === 'permission_required' || status.actionRequiredReason === 'request');
}

function presentSessionStatusLabel(
    state: SessionAwarenessPresentationStateV1,
    statusLabelKey: SessionStatusLabelKeyV1,
    quiet = false,
): SessionAwarenessPresentationV1 {
    return { state, statusText: t(statusLabelKey), statusLabelKey, quiet };
}

/** Localize an already classified state without running a second presentation decision. */
export function presentSessionAwarenessStateV1(
    state: SessionAwarenessPresentationStateV1,
    options?: NonNullable<Parameters<typeof presentSessionAwarenessV1>[1]> & UiSessionAwarenessContentFacts,
): SessionAwarenessPresentationV1 {
    if (state === 'archived') {
        return { state, statusText: t('session.inactiveArchived'), quiet: true };
    }
    const labels = SESSION_STATUS_LABEL_KEYS_V1;
    // Settled content blockers keep their recovery copy; unreadable content must not be guessed
    // into an operational state such as working.
    if (state === 'locked' || state === 'preparing' || state === 'repair_needed' || state === 'access_pending' || state === 'setup_required' || state === 'content_unavailable') {
        return { state, statusText: resolveSessionAwarenessContentLabel(state, options?.contentReadFailure) ?? t('status.unknown'), quiet: false };
    }
    if (state === 'recoverable_unservable') {
        return { state: 'recoverable_unservable', statusText: t('status.disconnected'), quiet: false };
    }
    if (state === 'resuming') {
        return { state: 'resuming', statusText: t('session.resuming'), quiet: false };
    }
    if (state === 'disconnected') {
        const lastSeenAtMs = options?.lastSeenAtMs;
        if (options?.disconnectedTextMode === 'offline') return { state, statusText: t('status.offline'), quiet: false };
        return typeof lastSeenAtMs === 'number'
            ? { state, statusText: t('status.lastSeen', { time: formatLastSeen(lastSeenAtMs, false) }), quiet: false }
            : presentSessionStatusLabel(state, labels.disconnected);
    }
    if (state === 'unknown') return { state: 'unknown', statusText: '—', quiet: true };
    if (state === 'stale') return { state: 'stale', statusText: formatStaleSessionStatus(options?.staleSinceObservationAtMs), quiet: false };
    switch (state) {
        case 'waiting_for_startup_lock': return { state, statusText: t('status.waitingForStartupLock'), quiet: false };
        case 'archiving': return { state, statusText: t('status.archiving'), quiet: false };
        case 'stopped': return { state, statusText: t('sessionWork.states.stopped'), quiet: false };
        case 'usage_limited': return { state, statusText: t('session.usageLimitRecovery.banner.title'), quiet: false };
        case 'mentioned': return { state, statusText: t('status.mentioned'), quiet: false };
        case 'finished_unseen':
        case 'unread':
        case 'failed':
        case 'action_required':
        case 'permission_required':
        case 'ready':
            if (options?.waitsForOwner) return { state, statusText: t('status.waitingForOwner'), quiet: false };
            if (options?.othersMessageWaiting) return { state, statusText: t('inbox.messageWaitingResume'), quiet: false };
            if (state === 'unread' && options?.reminderDue) return { state, statusText: t('sessionsList.reminders.due'), quiet: false };
            return presentSessionStatusLabel(state, labels[state]);
        case 'thinking':
            if (options?.turnRetry?.reason === 'authentication_required') {
                const agent = options.turnRetryServiceLabel;
                return { state, statusText: agent
                    ? t('session.agentAuthRequired.title', { agent })
                    : t('connectionStatus.summary.signInAgain'), quiet: false };
            }
            if (options?.turnRetry) return { state, statusText: options.turnRetryServiceLabel
                ? t('status.cantReachAgent', { agent: options.turnRetryServiceLabel })
                : t('status.tryingAgain'),
                nextRetryAtMs: options.turnRetry.nextRetryAtMs,
                ...(options.turnRetry.attempt === undefined ? {} : { detailText: t('status.retryingAttempt', { attempt: options.turnRetry.attempt }) }),
                quiet: false };
            return options?.workingLabel !== undefined
                ? { state, statusText: options.workingLabel, quiet: false }
                : presentSessionStatusLabel(state, labels.thinking);
        case 'pending_input': return { state: 'pending_input', statusText: t('status.queuedInput'), quiet: false };
        case 'background_active': return { state, quiet: false,
            statusText: options?.freshness === 'stale' ? formatStaleSessionStatus(options.staleSinceObservationAtMs) : t('status.backgroundActive') };
        case 'waiting':
            if (options?.toolServersStarting?.length) return {
                state, statusText: t('status.waitingForMcpServers', { names: options.toolServersStarting.join(', ') }), quiet: false,
            };
            // An idle, reachable Session is not news: the canonical presenter has always kept
            // this one quiet rather than labelling it.
            return options?.quietManualStanding
                ? { state, statusText: t('status.keptInAttention'), quiet: true }
                : presentSessionStatusLabel(state, labels.waiting, true);
    }
}

function formatStaleSessionStatus(observedAtMs: number | undefined): string {
    if (observedAtMs === undefined) return t('status.awaitingUpdates');
    const time = formatWithCachedDateTimeFormatter(new Date(observedAtMs), undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    return t('status.updatedAtTime', { time });
}

export function getSessionStatus(session: SessionStatusSource, nowMs: number = Date.now(), options?: GetSessionStatusOptionsInput): SessionStatus {
    const resolvedOptions = resolveGetSessionStatusOptions(options);
    const source = resolvedOptions.presentationSource;
    if (!source) session = readSessionRuntimeObservation(session);
    const pending = resolvedOptions.pendingRequests ?? readPendingRequestSummary(session, source);
    const { statusColors = DEFAULT_SESSION_STATUS_COLORS } = resolvedOptions;
    const awareness = projectUiSessionAwareness(session, nowMs, {
        ...resolvedOptions,
        hasPendingPermissionRequests: pending.hasPendingPermissionRequests,
        hasPendingUserActionRequests: pending.hasPendingUserActionRequests,
    });
    const connected = awareness.runtime !== 'offline' && awareness.runtime !== 'unknown';
    const archiving = resolvedOptions.archiving ?? (('archiving' in session && session.archiving === true)
        || Boolean(source?.baseSession && 'archiving' in source.baseSession && source.baseSession.archiving === true));
    const contentReadable = isSessionAwarenessContentReadableV1(awareness.encryption);
    const canAnimate = awareness.freshness === 'live' && contentReadable;
    const attention = session.viewer && withOthersMessageAttention(session.viewer.attention, source?.lifecycle ?? session, session.archivedAt);
    const facts = { ...awareness, viewer: !attention || attention === session.viewer?.attention ? session.viewer : { ...session.viewer, attention }, archiving };
    const decided = readUiSessionAwarenessWorkStatus({ awareness: facts });
    const waitsForOwner = readWaitsForOwner(decided, awareness);
    const status = waitsForOwner ? { ...decided, bucket: 'idle' as const, tone: 'neutral' as const } : decided;
    const setupWait = status.state === 'permission_required' && !waitsForOwner
        && 'waitingForRunSetupAnswer' in session && session.waitingForRunSetupAnswer === true
        ? resolveAgentActivityStatusPresentation('running', undefined, undefined, 'you') : null;
    const presented = presentSessionAwarenessStateV1(status.state, {
        waitsForOwner,
        freshness: awareness.freshness,
        turnRetry: awareness.turnRetry, turnRetryServiceLabel: awareness.turnRetryServiceLabel,
        contentReadFailure: awareness.contentReadFailure,
        toolServersStarting: awareness.toolServersStarting,
        quietManualStanding: status.quietManualStanding,
        staleSinceObservationAtMs: awareness.staleSinceObservationAtMs,
        othersMessageWaiting: status.actionRequiredReason === 'blocked_input' && awareness.othersMessageWaiting,
        reminderDue: attention?.primary === 'reminder_due',
        lastSeenAtMs: source ? readSessionRuntimeObservation(readSessionListPresentationRuntime(source)).activeAt : session.activeAt,
        disconnectedTextMode: resolvedOptions.disconnectedTextMode,
    });
    const color = status.tone === 'danger' ? statusColors.error
        : status.tone === 'attention' ? statusColors.actionRequired : statusColors.default;
    const textColors = resolvedOptions.statusTextColors;
    const textColor = !textColors ? color
        : status.tone === 'danger' ? textColors.danger
            : status.tone === 'attention' ? textColors.attention : textColors.default;
    const turnRetry = presented.state === 'thinking' ? awareness.turnRetry : null;
    return {
        awareness,
        state: presented.state,
        ...(status.actionRequiredReason ? { actionRequiredReason: status.actionRequiredReason } : {}),
        bucket: status.bucket,
        tone: status.tone,
        statusText: setupWait?.label ?? presented.statusText,
        ...(setupWait ? { waitingForRunSetupAnswer: true as const }
            : presented.statusLabelKey && { statusLabelKey: presented.statusLabelKey }),
        ...(presented.detailText ? { detailText: presented.detailText } : {}),
        ...(turnRetry ? { turnRetry } : {}),
        ...(!setupWait && presented.nextRetryAtMs !== undefined ? { nextRetryAtMs: presented.nextRetryAtMs } : {}),
        ...(awareness.statusReason ? { statusReason: awareness.statusReason } : {}),
        isConnected: status.bucket === 'offline' ? false : connected,
        shouldShowStatus: !presented.quiet,
        statusColor: textColor,
        statusDotColor: color,
        isPulsing: status.bucket === 'working' && awareness.runtime === 'working' && canAnimate,
    };
}

/**
 * Subscription and freshness binding around the canonical Session presenter.
 */
export function useSessionStatus(session: SessionStatusSource, options?: UseSessionStatusOptions): SessionStatus;
export function useSessionStatus(session: SessionStatusSource | null, options?: UseSessionStatusOptions): SessionStatus | null;
export function useSessionStatus(session: SessionStatusSource | null, options: UseSessionStatusOptions = {}): SessionStatus | null {
    const { theme } = useUnistyles();
    const sessionId = typeof session?.id === 'string' ? session.id : '';
    const scopedAddress = session && 'serverId' in session && typeof session.serverId === 'string'
        ? normalizeSessionAddress(session.serverId, sessionId) : null;
    const archivePending = useSessionArchivePending(scopedAddress);
    const shouldSubscribeToSession = options.subscribeToSession !== false && sessionId.length > 0;
    const rawSession = useSession(shouldSubscribeToSession ? sessionId : '');
    const shouldSubscribeToTranscript = options.subscribeToTranscript !== false && sessionId.length > 0;
    const resolvedSession = readSessionRuntimeObservation(rawSession ?? session ?? UNBOUND_SESSION_STATUS_SOURCE);
    const pending = useSessionStatusPendingFacts(sessionId, 'agentState' in resolvedSession ? resolvedSession : null, shouldSubscribeToTranscript);
    const { hasPendingPermissionRequests = false, hasPendingUserActionRequests = false, pendingRequestObservedAt = null } =
        pending?.hasPendingPermissionRequests === undefined ? readPendingRequestSummary(resolvedSession) : pending;
    const hasPendingUserMessages = hasPendingUserMessagesFromSource(resolvedSession, pending?.nextTurnInputs) || pending?.hasPendingUserMessages === true;
    const optimisticPendingUserMessageAt = pending?.optimisticPendingUserMessageAt ?? null;
    const readNextRefresh = React.useCallback((nowMs: number) =>
        readRuntimeStatusDeadline({ session: resolvedSession,
            hasPendingPermissionRequests, hasPendingUserActionRequests,
            hasPendingUserMessages, optimisticPendingUserMessageAt, pendingRequestObservedAt }, nowMs),
    [resolvedSession, hasPendingPermissionRequests, hasPendingUserActionRequests, hasPendingUserMessages, optimisticPendingUserMessageAt, pendingRequestObservedAt]);
    const presentation = useLayoutPresentationSignal();
    const now = useSessionListRuntimeDeadlineNowMs(readNextRefresh, options.subscribeToClock !== false && session !== null && presentation);

    if (!session && !rawSession) return null;
    return getSessionStatus(resolvedSession, now, {
        archiving: archivePending || Boolean(session && 'archiving' in session && session.archiving === true),
        statusColors: theme.colors.status as SessionStatusColors,
        statusTextColors: {
            danger: theme.colors.state.danger.textForeground,
            attention: theme.colors.state.attention.textForeground,
            default: theme.colors.text.secondary,
        },
        hasPendingUserMessages,
        optimisticPendingUserMessageAt,
        pendingRequests: { hasPendingPermissionRequests, hasPendingUserActionRequests, pendingRequestObservedAt },
    });
}

/**
 * The title an authorized Session may safely show while its content stays locked.
 *
 * A safe cached title is kept: encryption pending is not a reason to forget the name
 * this device already legitimately holds. Only when none exists does
 * `readSessionNameOnceRead` name it: encrypted once its content is decided unreadable,
 * only "Session" while nobody has read it yet.
 *
 * One owner on purpose, so the list row and the detail header can never disagree
 * about what a locked Session is called.
 */
export function resolveLockedSessionTitle(session: SessionContentNameSource, title: string): string {
    return title.trim().length > 0 && !isUntitledSessionName(title)
        ? title
        : readSessionNameOnceRead(session);
}

/**
 * What a Session whose content this device cannot read is called when no safe name is held: the
 * Session list, its header, the Inbox and the activity surfaces all say it the same way. (The Board's
 * "Encrypted details unavailable" is a widget sentence, not a Session name.)
 */
export function readLockedSessionName(): string {
    return t('session.access.lockedTitleFallback');
}

/** What a Session is called until its content is first read; like the locked name, it names no Session. */
export function readUnreadSessionName(): string {
    return t('message.provenanceSession');
}

/**
 * A Session's name where a held title stays private until its content is read (Inbox, Activity and what follows them:
 * the pet's bubble, notifications, the notch, widgets). The one place that decides it: read content gives the name,
 * content decided unreadable is called encrypted, and content nobody has read yet is only "Session" until its first
 * read. The Session list and its followers may keep a held title instead (`resolveLockedSessionTitle`).
 */
export function readSessionNameOnceRead(session: SessionContentNameSource, serverId?: string | null): string {
    if (isSessionContentReadable(readSessionContentAvailability(session))) return getSessionName(session, serverId);
    return isSessionContentUnsettled(session) ? readUnreadSessionName() : readLockedSessionName();
}

/**
 * Whether `name` is the fallback `getSessionName` gives a session with no title, name or path (an
 * External session imported before its transcript loaded, say). It names the session honestly
 * ("Untitled session"), never the runtime-status word "unknown".
 */
export function isUntitledSessionName(name: string): boolean {
    return name === t('session.untitled');
}

/** True when `getSessionName` named an untitled Voice conversation only by its kind ("Voice"). */
export function isVoiceConversationFallbackName(name: string): boolean {
    return name === t('voicePresence.title');
}

/** The title the Session itself carries, or null: no folder and none of this App's own words stand in for it. */
export function readSessionOwnTitle(session: SessionDisplayNameSource): string | null {
    const ownerMetadata = readDisplayOwnerMetadata(session);
    return readSessionDisplayTitleField(session).value
        || projectSessionSummaryV1(ownerMetadata?.summary, ownerMetadata?.name)?.text
        || null;
}

/**
 * The title a person or an Agent gave the Session, or null while Happier's own naming still stands in for one: its
 * first message, or what a background model made of it. The title's writers record which it is (`summary.source`).
 */
export function readSessionGivenTitle(session: SessionDisplayNameSource): string | null {
    const summary = projectSessionSummaryV1((session.metadata as { summary?: unknown } | null)?.summary)
        ?? projectSessionSummaryV1(readDisplayOwnerMetadata(session)?.summary);
    return summary?.source === 'background_task' ? null : readSessionOwnTitle(session);
}

/**
 * Extracts a display name from a session's metadata path.
 * Returns the last segment of the path, or "Untitled session" when nothing names it.
 */
export function getSessionName(
    session: SessionDisplayNameSource,
    serverId?: string | null,
    options?: Readonly<{ snapshotOnly?: boolean; fallbackToWorkspace?: boolean; fallbackTitle?: string | null }>,
): string {
    const ownTitle = readSessionOwnTitle(session);
    if (ownTitle) return ownTitle;
    const ownerMetadata = readDisplayOwnerMetadata(session);
    // The held row already owns the transcript projection. Full Sessions (headers and notices)
    // reuse its Home-qualified title instead of scanning the transcript or deriving another name.
    let fallbackTitle = options?.fallbackTitle;
    if (!options?.snapshotOnly && fallbackTitle == null && session.metadata != null && ('agentState' in session || 'ownerMetadataView' in session)) {
        const home = serverId?.trim() || session.serverId?.trim() || getActiveServerId();
        const row = readSessionListRowForServerId(storage.getState().sessionListRowsByServerId, home, session.id);
        fallbackTitle = readSessionDisplayTitleField(row).value;
    }
    if (fallbackTitle) {
        const title = readSessionDisplayTitleField(session, { fallbackTitle }).value;
        if (title) return title;
    }
    if (isVoiceConversationCustodySessionMetadata(ownerMetadata)) {
        return t('voicePresence.title');
    }
    if (readSessionDirectoryKind(ownerMetadata) === 'managed') {
        // A no-folder session is not named after its private folder.
        return t('session.folderless.untitledChat');
    }
    if (ownerMetadata && options?.fallbackToWorkspace !== false) {
        const displayMetadata = ownerMetadata;
        const displayPath = (options?.snapshotOnly ? null : readPrivateDisplayMachineTarget(session, ownerMetadata, serverId))?.basePath
            ?? readDisplayPathForSession({
            sessionId: null,
            metadata: displayMetadata ?? null,
        });
        return readSessionPathName(displayPath) ?? t('session.untitled');
    }
    return t('session.untitled');
}

/**
 * `getSessionName`, or null when nothing names the Session ("Untitled session"): for surfaces that
 * say their own generic word (a notification, a warning) rather than the untitled one. The name
 * itself is never decided anywhere else.
 */
export function readSessionNameIfNamed(
    session: SessionDisplayNameSource,
    serverId?: string | null,
    /** Exact authorized reads must not borrow another projection's cached title or path. */
    options?: Readonly<{ snapshotOnly?: boolean }>,
): string | null {
    const name = getSessionName(session, serverId, options);
    return isUntitledSessionName(name) ? null : name;
}

/**
 * Bots have a Session identity; ordinary sessions retain their workspace identity.
 */
export function getSessionAvatarId(session: SessionDisplayNameSource, serverId?: string | null): string {
    const sharedMetadata = readSessionListRenderableSharedMetadata(session);
    if (readSessionBotV1(sharedMetadata?.bot)) {
        return readSessionBotFaceV1(sharedMetadata?.botFace)?.seed ?? session.id;
    }
    const ownerMetadata = readDisplayOwnerMetadata(session);
    const displayMetadata = ownerMetadata;
    const reachableTarget = readPrivateDisplayMachineTarget(session, ownerMetadata, serverId);
    const reachableMachineId = reachableTarget?.machineId ?? readDisplayMachineIdForSession({
        sessionId: null,
        metadata: displayMetadata ?? null,
    });
    const reachablePath = reachableTarget?.basePath ?? ownerMetadata?.path ?? null;

    if (reachableMachineId && readSessionDirectoryKind(ownerMetadata) === 'managed') {
        // Every no-folder session has its own private folder; the session, not the folder, is its identity.
        return `${reachableMachineId}:${session.id}`;
    }
    if (reachableMachineId && reachablePath) {
        // Combine machine ID and path for a unique, deterministic avatar
        return `${reachableMachineId}:${reachablePath}`;
    }
    // Fallback to session ID if metadata is missing
    return session.id;
}

/**
 * The carried card's state line for a Session (DnD lab C2: "Working · happier · devbox"): its state when
 * that is news, then where it works. An idle, reachable Session's state stays quiet, as in its row.
 */
export function getSessionCarriedLine(session: SessionStatusSource, serverId?: string | null,
    source?: SessionListPresentationSource): string | null {
    const status = getSessionStatus(session, undefined, { presentationSource: source });
    return [status.shouldShowStatus ? status.statusText : null,
        getSessionWorkContext(source ? readSessionListPresentationDisplay(source) : session, serverId)].filter(Boolean).join(' · ') || null;
}

/** Display-only identity behind Work bylines and Session reference rows. */
export function getSessionWorkContextParts(session: SessionDisplayNameSource, serverId?: string | null): Readonly<{
    agentId: string | null;
    agentLabel: string | null;
    machineId: string | null;
    locationLabel: string | null;
    /** The Machine as a phrase names it ("Build box (3ca2)"); `null` when the location is a workspace, not a Machine. */
    machinePhrase: string | null;
}> {
    const state = storage.getState();
    const ownerMetadata = readDisplayOwnerMetadata(session);
    const target = readPrivateDisplayMachineTarget(session, ownerMetadata, serverId);
    const home = serverId?.trim() || getActiveServerId();
    const machineId = target?.machineId ?? ownerMetadata?.machineId ?? null;
    const machine = machineId ? state.machineListByServerId[home]?.find(item => item.id === machineId)
        ?? (home === getActiveServerId() ? state.machines[machineId] : undefined) : undefined;
    const settledMachine = machine && !isMachineDisplayNamePending(machine) ? getMachineDisplayNameParts(machine) : null;
    const host = readSessionOwnerHostName(session);
    const machineName = settledMachine ? formatMachineDisplayNameParts(settledMachine) : host;
    const agentId = readSessionPresentationAgentId({
        metadataLayoutVersion: session.metadataLayoutVersion,
        metadata: 'ownerMetadataView' in session || 'agentState' in session
            ? session.metadata
            : readSessionListRenderableSharedMetadata(session),
    });
    const agent = readConfiguredSessionAgentTitle(ownerMetadata)
        ?? (agentId ? resolveAgentCatalogProjection(agentId, { enabledAgentIds: [] }).title : null);
    const workspace = !machineName && ownerMetadata && readSessionDirectoryKind(ownerMetadata) !== 'managed'
        ? resolveSessionWorkspaceDisplayPresentation({ serverId: home, metadata: ownerMetadata,
            machineTarget: target, workspaceRefs: readProjectWorkspaceRefs(state), workspacePathDisplayModeV1: 'name' }).displayTitle
        : null;
    return { agentId, agentLabel: agent, machineId, locationLabel: machineName || workspace || null,
        machinePhrase: (settledMachine ? formatMachinePhraseName(settledMachine) : host) || null };
}

/** Compact Work identity: "Agent on Machine", otherwise what it has of the Agent and the workspace owner's display name. */
export function getSessionWorkContext(session: SessionDisplayNameSource, serverId?: string | null): string | null {
    return formatSessionWorkContext(getSessionWorkContextParts(session, serverId));
}

export function formatSessionWorkContext(parts: Readonly<{ agentLabel: string | null; locationLabel: string | null;
    machinePhrase?: string | null }>): string | null {
    if (parts.agentLabel && parts.machinePhrase) {
        return t('session.transcriptNavigation.agentOnMachine', { agent: parts.agentLabel, machine: parts.machinePhrase });
    }
    return [parts.agentLabel, parts.locationLabel].filter(Boolean).join(' · ') || null;
}

/** Returns the session path for the subtitle on existing path-oriented surfaces. */
/**
 * A session's subtitle on its own Machine's page: its folder, never the Machine the page already names. A no-folder
 * session has nothing more to say there, so it gets no subtitle.
 */
export function getSessionSubtitleOnItsMachine(session: SessionDisplayNameSource, serverId?: string | null): string | null {
    return readSessionDirectoryKind(readDisplayOwnerMetadata(session)) === 'managed' ? null : getSessionSubtitle(session, serverId);
}

/** Empty when this person can't see where the session runs (it was shared with them): that is no status. */
export function getSessionSubtitle(session: SessionDisplayNameSource, serverId?: string | null): string {
    return readSessionPlace(session, serverId) ?? '';
}

/** Where a session runs: its folder, or its Machine when it has none. Null while neither is known yet. */
export function readSessionPlace(session: SessionDisplayNameSource, serverId?: string | null): string | null {
    const ownerMetadata = readDisplayOwnerMetadata(session);
    if (readSessionDirectoryKind(ownerMetadata) === 'managed') {
        // Where a no-folder session runs is its machine; its private folder is not a place to show.
        const machineId = readPrivateDisplayMachineTarget(session, ownerMetadata, serverId)?.machineId ?? ownerMetadata?.machineId;
        const machine = machineId ? storage.getState().machines[machineId] : undefined;
        return getSettledMachineDisplayName(machine) ?? ownerMetadata?.host ?? null;
    }
    const path = readPrivateDisplayMachineTarget(session, ownerMetadata, serverId)?.basePath
        ?? ownerMetadata?.path
        ?? null;
    if (path) {
        return formatSessionPath(path, ownerMetadata?.homeDir ?? undefined);
    }
    return null;
}

/**
 * Checks if a session is currently online based on the active flag.
 * A session is considered online if the active flag is true.
 */
export function isSessionOnline(session: Session): boolean {
    return session.active;
}

/**
 * Checks if a session should be shown in the active sessions group.
 * Uses the active flag directly.
 */
export function isSessionActive(session: Session): boolean {
    return session.active;
}

/**
 * Formats OS platform string into a more readable format
 */
export function formatOSPlatform(platform?: string | null): string {
    if (!platform) return '';

    const osMap: Record<string, string> = {
        'darwin': 'macOS',
        'win32': 'Windows',
        'linux': 'Linux',
        'android': 'Android',
        'ios': 'iOS',
        'aix': 'AIX',
        'freebsd': 'FreeBSD',
        'openbsd': 'OpenBSD',
        'sunos': 'SunOS'
    };

    return osMap[platform.toLowerCase()] || platform;
}

/**
 * Formats the last seen time of a session into a human-readable relative time.
 * @param activeAt - Timestamp when the session was last active
 * @param isActive - Whether the session is currently active
 * @returns Formatted string like "Active now", "5 minutes ago", "2 hours ago", or a date
 */
export function formatLastSeen(activeAt: number, isActive: boolean = false, now = Date.now()): string {
    if (isActive) {
        return t('status.activeNow');
    }

    // Sessions can reach this without a usable timestamp (0 is the repo-wide
    // "no timestamp" convention); formatting an invalid Date throws in the
    // date-formatting path, so degrade to the unknown label instead of
    // crashing the row.
    if (typeof activeAt !== 'number' || !Number.isFinite(activeAt) || activeAt <= 0) {
        return t('status.unknown');
    }

    const diffMs = now - activeAt;
    const diffSeconds = Math.floor(diffMs / 1000);
    const diffMinutes = Math.floor(diffSeconds / 60);
    const diffHours = Math.floor(diffMinutes / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffSeconds < 60) {
        return t('time.justNow');
    } else if (diffMinutes < 60) {
        return t('time.minutesAgo', { count: diffMinutes });
    } else if (diffHours < 24) {
        return t('time.hoursAgo', { count: diffHours });
    } else if (diffDays < 7) {
        return t('sessionHistory.daysAgo', { count: diffDays });
    } else {
        // Format as date
        const date = new Date(activeAt);
        const options: Intl.DateTimeFormatOptions = {
            month: 'short',
            day: 'numeric',
            year: date.getFullYear() !== new Date(now).getFullYear() ? 'numeric' : undefined
        };
        return formatWithCachedDateTimeFormatter(date, undefined, options);
    }
}

/** Last-seen labels stop aging once the formatter switches to an absolute date. */
export function readLastSeenRefreshAtMs(activeAt: number, nowMs: number): number | null {
    if (!Number.isFinite(activeAt) || activeAt <= 0 || nowMs - activeAt >= 7 * 86_400_000) return null;
    return readRelativeTimeShortRefreshAtMs(activeAt, nowMs);
}
