import { useContext } from 'react';
import type { AdmittedUsageLimitRecoveryPreferenceV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { resolveAutomaticUsageLimitWait } from '@happier-dev/protocol/teams/managedDefaults';
import type { SessionUsageLimitRecoveryOperationResultV1 } from '@happier-dev/protocol/sessions/control/sessionUsageLimitRecoveryOperationResultV1';
import type {
    ConnectedServiceQuotaRecoveryCreditsV1} from '@happier-dev/protocol/connect/connected-service-schemas';
import type {
    PrimaryTurnStatusV1,
    SessionRuntimeIssueV1} from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type {
    SessionSharedUsageLimitWaitV1,
    SessionUsageLimitRecoveryV1,
} from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import type { MultiProviderPoolRecoveryV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import {
    buildUsageLimitIssueFingerprint,
    isDaemonRetryWaitForIssue,
    isTemporaryThrottleRecoveryFingerprint,
    readUsageLimitIssueFailureIdentity,
    isSessionUsageLimitIssueCurrentV1,
} from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
export { readSessionUsageLimitRecoveryFromMetadata } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

import type { AgentInputStatusBadge, AgentInputStatusBadgeTone } from '@/components/sessions/agentInput/agentInputContracts';
import type { SessionIntentionalRestartSourceEvent } from '@/components/sessions/agentInput/hooks/sessionIntentionalRestartSignal';
import { summarizeConnectedServiceQuotaRecoveryCredits } from '@/sync/domains/connectedServices/connectedServiceQuotaGauge';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { hasSessionUsageLimitResetElapsed, isAgentsAtOnceLimitIssue, isSessionProviderCapacityFailure, isSessionProviderCreditExhausted, isUsageLimitedRuntimeIssue } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { connectedServicePoolOutcomeText, connectedServicePoolServiceLabel } from '@/components/sessions/connectedServices/diagnostics/poolExclusionPresentation';
import { t } from '@/text';

import { VisibleUsageLimitFailureContext } from './VisibleUsageLimitFailureContext';
import { formatExhaustedAccountPoolNextStep, formatExhaustedAccountPoolWait } from './formatExhaustedAccountPoolWait';
import { readMatchingSessionUsageLimitRecovery } from './sessionUsageLimitWorkFacts';

export const SESSION_USAGE_LIMIT_RECOVERY_BADGE_KEY = 'usage-limit-recovery';

/** The owner reads the whole recovery; everybody else the wait the Session shares with them. */
export type SessionUsageLimitRecoveryState =
    Pick<SessionUsageLimitRecoveryV1, 'status' | Exclude<keyof SessionSharedUsageLimitWaitV1, 'status'>>
    & Partial<SessionUsageLimitRecoveryV1>;

/** Someone the Session is shared with. */
export type UsageLimitRecoveryGuest = Readonly<{ maySteer: boolean; mayUseComputer: boolean; sessionActive: boolean }>;

export type UsageLimitRecoverySettings = Readonly<{
    v: 1;
    mode: 'ask' | 'auto_wait';
    preference?: AdmittedUsageLimitRecoveryPreferenceV1 | null;
    promptMode?: 'standard';
    resumePromptMode?: 'standard' | 'off' | 'custom';
    customResumePrompt?: string;
}>;

export type UsageLimitRecoveryOperationStatus = 'checking' | 'ready' | 'waiting' | 'exhausted' | 'inactive';

/** Control acknowledgements do not prove that the provider accepted another turn. */
export function resolveSessionUsageLimitRecoveryOperationStatus(
    status: SessionUsageLimitRecoveryOperationResultV1['status'] | undefined,
): UsageLimitRecoveryOperationStatus | null {
    switch (status) {
        case 'ready':
        case 'already_ready':
        case 'no_recovery_needed':
            return 'ready';
        case 'resumed':
        case 'switch_attempted':
        case 'switch_applied':
        case 'switch_observed':
        case 'waiting':
        case 'rate_limited':
            return 'waiting';
        case 'exhausted':
            return 'exhausted';
        case 'inactive':
            return 'inactive';
        default:
            return null;
    }
}

export type SessionUsageLimitRecoveryActionKind =
    | 'enable'
    | 'cancel'
    | 'check_now'
    | 'resume_now'
    | 'switch_fallback_now'
    | 'switch_account_now'
    | 'consume_reset_credit'
    | 'retry_temporary_throttle'
    | 'remember'
    | 'forget';

export type SessionUsageLimitRecoverySecondaryActionPresentation = Readonly<{
    kind: SessionUsageLimitRecoveryActionKind;
    label: string;
    accessibilityLabel: string;
    testID: string;
}>;

export type SessionUsageLimitRecoveryTranslationKey =
    | 'settingsProvidersCollection.usage.keyCapRecovery'
    | 'session.runtimeFailure.providerCreditExhausted'
    | 'session.runtimeFailure.providerCreditRecovery'
    | 'multiProviderPools.exhausted'
    | 'multiProviderPools.missingMapping'
    | 'session.usageLimitRecovery.overloadTitle'
    | 'session.usageLimitRecovery.rateLimitedTitle'
    | 'session.usageLimitRecovery.overloadWaiting'
    | 'session.usageLimitRecovery.overloadDispatching'
    | 'session.usageLimitRecovery.overloadAwaiting'
    | 'session.usageLimitRecovery.overloadStopped'
    | 'session.usageLimitRecovery.overloadExhausted'
    | 'session.usageLimitRecovery.overloadOffline'
    | 'session.usageLimitRecovery.stopRetrying'
    | 'session.usageLimitRecovery.banner.title'
    | 'session.usageLimitRecovery.banner.body'
    | 'connectedServices.diagnostics.status.recovery_retry_scheduled'
    | 'session.usageLimitRecovery.banner.waitingTitle'
    | 'session.usageLimitRecovery.banner.waitingBody'
    | 'session.usageLimitRecovery.banner.readyTitle'
    | 'session.usageLimitRecovery.banner.readyBody'
    | 'session.usageLimitRecovery.banner.noWaitBody'
    | 'session.usageLimitRecovery.banner.waitEndedBody'
    | 'session.usageLimitRecovery.banner.retryManually'
    | 'session.usageLimitRecovery.banner.ownerBody'
    | 'session.usageLimitRecovery.banner.ownerReadyBody'
    | 'session.usageLimitRecovery.banner.resetCreditSummary'
    | 'session.usageLimitRecovery.actions.enable'
    | 'session.usageLimitRecovery.actions.cancel'
    | 'session.usageLimitRecovery.actions.checkNow'
    | 'session.usageLimitRecovery.actions.resumeNow'
    | 'session.usageLimitRecovery.actions.switchFallbackNow'
    | 'session.usageLimitRecovery.actions.switchAccountNow'
    | 'session.usageLimitRecovery.actions.consumeResetCredit'
    | 'session.usageLimitRecovery.actions.retryTemporaryThrottle'
    | 'session.usageLimitRecovery.actions.remember'
    | 'session.usageLimitRecovery.actions.forget'
    | 'session.usageLimitRecovery.status.ready'
    | 'session.usageLimitRecovery.status.resumeReady'
    | 'session.usageLimitRecovery.status.checking'
    | 'session.usageLimitRecovery.status.waiting'
    | 'session.usageLimitRecovery.status.waitingForQuotaReset'
    | 'session.usageLimitRecovery.status.accountRotationPending'
    | 'session.usageLimitRecovery.status.temporaryThrottle';

export type SessionUsageLimitRecoveryTranslationParams = Readonly<{
    'session.usageLimitRecovery.banner.resetCreditSummary': Readonly<{
        count: number;
        expiresAt: string | null;
    }>;
}>;

type UsageLimitRecoveryPrimaryMode =
    'enable' | 'cancel' | 'resume_now' | 'switch_fallback_now' | 'switch_account_now' | 'retry_temporary_throttle';

export type SessionUsageLimitRecoveryBannerPresentation = Readonly<{
    temporaryThrottle?: Readonly<{ kind: 'overload' | 'rate_limit'; nextCheckAtMs: number | null; attemptCount: number }>;
    quotaRetryAtMs?: number | null;
    /** When the limit resets, by the reading this card waits on; null when the provider gave no time. Absent: nothing to say. */
    resetAtMs?: number | null;
    /** The wait of a pool with no account left to switch to; it goes on at this time, not at one account's reset. */
    exhaustedPool?: Readonly<{ nextCheckAtMs: number | null }>;
    multiProviderPoolId?: string;
    actionsDisabled?: boolean;
    testID: string;
    actionTestID: string;
    title: string;
    body: string;
    /** Absent, with a null mode, when this viewer has nothing to press. */
    actionLabel?: string;
    actionAccessibilityLabel?: string;
    mode: UsageLimitRecoveryPrimaryMode | null;
    secondaryActions: readonly SessionUsageLimitRecoverySecondaryActionPresentation[];
}>;

export type SessionUsageLimitRecoveryPresentation = Readonly<{
    issueFingerprint: string;
    armedAtMs: number;
    runtimeAuthRecoveryAttemptId?: string;
    waiting: boolean;
    /** Nothing goes on by itself: the person first pays for credit or raises the key's cap. */
    needsPerson?: boolean;
    banner: SessionUsageLimitRecoveryBannerPresentation;
    statusBadge: AgentInputStatusBadge;
}>;

export type SessionUsageLimitRecoveryTranslate = <K extends SessionUsageLimitRecoveryTranslationKey>(
    key: K,
    ...params: K extends keyof SessionUsageLimitRecoveryTranslationParams
        ? [params: SessionUsageLimitRecoveryTranslationParams[K]]
        : []
) => string;

export function presentMultiProviderPoolRecovery(
    recovery: MultiProviderPoolRecoveryV1 | undefined,
    code: string | null | undefined,
    nowMs: number,
) {
    if (!recovery) return null;
    const titleKey = code === 'multi_provider_pool_mapping_missing' ? 'multiProviderPools.missingMapping'
        : code === 'multi_provider_pool_exhausted' ? 'multiProviderPools.exhausted'
        : recovery.targetLegIndex !== undefined && recovery.failure ? 'session.usageLimitRecovery.banner.title' : null;
    if (!titleKey) return null;
    const rows = recovery.legs.map(leg => {
        const time = leg.resetAtMs ?? leg.retryAtMs;
        return [connectedServicePoolServiceLabel(leg.serviceId), connectedServicePoolOutcomeText(leg),
            time == null ? null : formatMoment(time, nowMs)].filter(Boolean).join(' · ');
    });
    if (recovery.targetServiceId && !recovery.legs.some(leg => leg.legIndex === recovery.targetLegIndex)) {
        // The provider the pool was moving to never reached account selection: it says so, like every other row.
        rows.push([connectedServicePoolServiceLabel(recovery.targetServiceId), t('multiProviderPools.notReached')].join(' · '));
    }
    return { titleKey, body: rows.join('\n'), poolId: recovery.poolId } as const;
}

export function isTemporaryThrottleIssue(issue: SessionRuntimeIssueV1 | null | undefined): boolean {
    return issue?.temporaryThrottle?.v === 1 && issue.temporaryThrottle.recoverability === 'retry';
}

export function useRuntimeIssueCoveredByVisibleUsageLimitCard(issue: SessionRuntimeIssueV1 | null): boolean {
    const visibleFailure = useContext(VisibleUsageLimitFailureContext);
    return visibleFailure !== null
        && issue !== null
        && (isUsageLimitedRuntimeIssue(issue) || isTemporaryThrottleIssue(issue))
        && readUsageLimitIssueFailureIdentity(buildUsageLimitIssueFingerprint(issue)) === visibleFailure;
}

export function isSessionUsageLimitRecoveryCheckNowAction(kind: SessionUsageLimitRecoveryActionKind): boolean {
    return kind === 'check_now'
        || kind === 'switch_fallback_now'
        || kind === 'switch_account_now'
        || kind === 'consume_reset_credit'
        || kind === 'retry_temporary_throttle';
}

export function isSessionUsageLimitRecoveryCheckingOperationAction(kind: SessionUsageLimitRecoveryActionKind): boolean {
    return kind === 'enable'
        || kind === 'cancel'
        || kind === 'check_now'
        || kind === 'resume_now'
        || kind === 'switch_fallback_now'
        || kind === 'switch_account_now'
        || kind === 'consume_reset_credit'
        || kind === 'retry_temporary_throttle'
        || kind === 'remember'
        || kind === 'forget';
}

function readNumberField(value: unknown, key: string): number | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const field = (value as Record<string, unknown>)[key];
    return typeof field === 'number' && Number.isFinite(field) ? field : null;
}

function isActiveRecoveryStatus(status: SessionUsageLimitRecoveryState['status'] | null | undefined): boolean {
    return status === 'armed'
        || status === 'waiting'
        || status === 'checking'
        || status === 'paused';
}

function resolveBadgeTone(waiting: boolean): AgentInputStatusBadgeTone {
    return waiting ? 'active' : 'warning';
}

function resolveWaitingStatusLabelKey(
    recoveryState: SessionUsageLimitRecoveryState | null,
    resetAtMs: number | null,
): SessionUsageLimitRecoveryTranslationKey {
    if (resetAtMs !== null) return 'session.usageLimitRecovery.status.waitingForQuotaReset';
    if (recoveryState?.selectedAuth?.kind === 'group') return 'session.usageLimitRecovery.status.accountRotationPending';
    return 'session.usageLimitRecovery.status.waiting';
}

function readUsageLimitResetAtMs(
    issue: SessionRuntimeIssueV1,
    recoveryState: SessionUsageLimitRecoveryState | null,
): number | null {
    if (recoveryState) return recoveryState.resetAtMs;
    return readNumberField((issue as { usageLimit?: unknown }).usageLimit, 'resetAtMs');
}

/** The computer ended this wait itself; `lastProbeError` keeps its reason. */
function endedWithoutContinuing(recovery: SessionUsageLimitRecoveryState | null): boolean {
    return recovery?.status === 'cancelled' && recovery.lastProbeError?.startsWith('usage_limit_reset_') === true;
}

function isExhaustedGroupRecoveryForIssue(
    recoveryState: SessionUsageLimitRecoveryState | null,
    issue: SessionRuntimeIssueV1,
): boolean {
    if (recoveryState?.status !== 'exhausted' || recoveryState.selectedAuth?.kind !== 'group') return false;
    if (
        recoveryState.lastProbeError !== 'no_eligible_member'
        && recoveryState.lastProbeError !== 'connected_service_group_no_eligible_member'
        && recoveryState.lastProbeError !== 'all_group_members_exhausted'
    ) return false;

    const connectedService = issue.usageLimit?.connectedService;
    if (!connectedService?.groupId) return false;

    return recoveryState.selectedAuth.serviceId === connectedService.serviceId
        && recoveryState.selectedAuth.groupId === connectedService.groupId;
}

/**
 * The account, the choice to wait and the owner's settings stay the owner's. A guest who may steer the running
 * Session cancels its wait there; checking the limit also needs its computer. A stopped Session's wait is in the
 * owner's own part.
 */
function mayViewerAct(guest: UsageLimitRecoveryGuest | undefined, kind: SessionUsageLimitRecoveryActionKind | null): boolean {
    if (!guest) return true;
    if (kind === 'cancel') return guest.maySteer && guest.sessionActive;
    if (!guest.mayUseComputer) return false;
    return kind === 'resume_now'
        || (guest.sessionActive && (kind === 'check_now' || kind === 'retry_temporary_throttle'));
}

function resolvePrimaryAction(params: Readonly<{
    issue: SessionRuntimeIssueV1;
    recoveryState: SessionUsageLimitRecoveryState | null;
    ready: boolean;
    waiting: boolean;
    checkNowSupported: boolean;
}>): UsageLimitRecoveryPrimaryMode {
    if (params.ready) return 'resume_now';
    if (params.waiting) return 'cancel';
    if (isTemporaryThrottleIssue(params.issue) && params.checkNowSupported) {
        return 'retry_temporary_throttle';
    }
    const usageLimit = params.issue.usageLimit;
    if (usageLimit?.recoverability === 'switch_account') {
        const connectedService = usageLimit.connectedService;
        if (
            connectedService?.groupId
            && (
                connectedService.groupExhausted === true
                || isExhaustedGroupRecoveryForIssue(params.recoveryState, params.issue)
            )
        ) {
            return 'switch_fallback_now';
        }
        return 'switch_account_now';
    }
    return 'enable';
}

function actionLabelKeyForMode(mode: UsageLimitRecoveryPrimaryMode): SessionUsageLimitRecoveryTranslationKey {
    if (mode === 'resume_now') return 'session.usageLimitRecovery.actions.resumeNow';
    if (mode === 'cancel') return 'session.usageLimitRecovery.actions.cancel';
    if (mode === 'switch_fallback_now') return 'session.usageLimitRecovery.actions.switchFallbackNow';
    if (mode === 'switch_account_now') return 'session.usageLimitRecovery.actions.switchAccountNow';
    if (mode === 'retry_temporary_throttle') return 'session.usageLimitRecovery.actions.retryTemporaryThrottle';
    return 'session.usageLimitRecovery.actions.enable';
}

function actionTestIdForMode(mode: UsageLimitRecoveryPrimaryMode): string {
    if (mode === 'resume_now') return 'session-usageLimit-recovery-resumeNow';
    if (mode === 'cancel') return 'session-usageLimit-recovery-cancel';
    if (mode === 'switch_fallback_now') return 'session-usageLimit-recovery-switchFallbackNow';
    if (mode === 'switch_account_now') return 'session-usageLimit-recovery-switchAccountNow';
    if (mode === 'retry_temporary_throttle') return 'session-usageLimit-recovery-retryTemporaryThrottle';
    return 'session-usageLimit-recovery-enable';
}

/** One card for an automatic retry: its real state, when it runs next, and Stop retrying / Retry now. */
function buildDaemonRetryPresentation(params: Readonly<{
    issue: SessionRuntimeIssueV1;
    recovery: SessionUsageLimitRecoveryState | null;
    /** A usage limit names its limit and the retry time; an overload counts down to the next attempt. */
    usageLimit: boolean;
    machineReachable?: boolean;
    checkNowSupported?: boolean;
    guest?: UsageLimitRecoveryGuest;
    translate: SessionUsageLimitRecoveryTranslate;
}>): SessionUsageLimitRecoveryPresentation {
    const { recovery, translate, guest } = params;
    const active = isActiveRecoveryStatus(recovery?.status);
    // Whether the computer answers is known only to whoever may use it.
    const offline = params.machineReachable === false && guest?.mayUseComputer !== false;
    const dispatching = recovery?.status === 'checking';
    const nextCheckAtMs = !offline && !dispatching && active ? recovery?.nextCheckAtMs ?? null : null;
    const mode = active ? 'cancel' : 'retry_temporary_throttle';
    const canStop = recovery?.status === 'waiting' && recovery.nextCheckAtMs !== null;
    const actionLabel = translate(active ? 'session.usageLimitRecovery.stopRetrying' : 'session.usageLimitRecovery.actions.retryTemporaryThrottle');
    const retryLabel = translate('session.usageLimitRecovery.actions.retryTemporaryThrottle');
    const throttleKind = isSessionProviderCapacityFailure(params.issue) ? 'overload' : 'rate_limit';
    const title = translate(params.usageLimit ? 'session.usageLimitRecovery.banner.title'
        : throttleKind === 'overload' ? 'session.usageLimitRecovery.overloadTitle' : 'session.usageLimitRecovery.rateLimitedTitle');
    const body = translate(offline ? 'session.usageLimitRecovery.overloadOffline'
        : dispatching ? 'session.usageLimitRecovery.overloadDispatching'
        : active && params.usageLimit ? 'session.usageLimitRecovery.banner.waitingBody'
        : nextCheckAtMs !== null ? 'session.usageLimitRecovery.overloadWaiting'
        : active ? 'session.usageLimitRecovery.overloadAwaiting'
        : !mayViewerAct(guest, mode) ? 'session.usageLimitRecovery.banner.ownerReadyBody'
        : recovery?.status === 'exhausted' ? 'session.usageLimitRecovery.overloadExhausted'
        : 'session.usageLimitRecovery.overloadStopped');
    const badgeLabel = params.usageLimit
        ? translate(active ? 'session.usageLimitRecovery.status.waiting' : 'session.usageLimitRecovery.status.ready')
        : title;
    return {
        issueFingerprint: recovery?.issueFingerprint ?? buildUsageLimitIssueFingerprint(params.issue),
        armedAtMs: recovery?.armedAtMs ?? params.issue.occurredAt,
        waiting: active,
        banner: {
            testID: 'session-usageLimit-recovery', actionTestID: actionTestIdForMode(mode),
            title, body,
            ...((!active || canStop) && mayViewerAct(guest, mode) ? { mode, actionLabel, actionAccessibilityLabel: actionLabel } : { mode: null }),
            actionsDisabled: offline || (!active && params.checkNowSupported !== true),
            ...(params.usageLimit ? { quotaRetryAtMs: nextCheckAtMs, resetAtMs: readUsageLimitResetAtMs(params.issue, null) }
                : { temporaryThrottle: { kind: throttleKind, nextCheckAtMs, attemptCount: recovery?.attemptCount ?? 0 } }),
            secondaryActions: active && nextCheckAtMs !== null && params.checkNowSupported === true
                && mayViewerAct(guest, 'retry_temporary_throttle') ? [{
                kind: 'retry_temporary_throttle', label: retryLabel, accessibilityLabel: retryLabel,
                testID: 'session-usageLimit-recovery-retryTemporaryThrottle',
            }] : [],
        },
        statusBadge: { key: SESSION_USAGE_LIMIT_RECOVERY_BADGE_KEY, label: badgeLabel,
            testID: 'session-usageLimit-status-badge', tone: active && !offline ? 'active' : 'warning' },
    };
}

function hasCompletedManualSwitchAwayFromLimitedAccount(
    issue: SessionRuntimeIssueV1,
    events: readonly SessionIntentionalRestartSourceEvent[] | undefined,
): boolean {
    const account = issue.usageLimit?.connectedService;
    if (issue.usageLimit?.quotaScope !== 'account' || !account?.profileId || !events) return false;
    for (let index = events.length - 1; index >= 0; index -= 1) {
        const { event, createdAtMs } = events[index];
        if (event.type !== 'connected-service-account-switch' || event.serviceId !== account.serviceId
            || event.fromProfileId === event.toProfileId) continue;
        if (event.toProfileId === account.profileId) return false;
        if (event.fromProfileId === account.profileId) return event.reason === 'manual' && createdAtMs > issue.occurredAt;
    }
    return false;
}

export function buildSessionUsageLimitRecoveryPresentation(params: Readonly<{
    featureEnabled: boolean;
    lastRuntimeIssue: SessionRuntimeIssueV1 | null | undefined;
    latestTurnStatus?: PrimaryTurnStatusV1 | null;
    recoveryState: SessionUsageLimitRecoveryState | null;
    operationStatus?: UsageLimitRecoveryOperationStatus | null;
    checkNowSupported?: boolean;
    canConsumeResetCredit?: boolean;
    /** Set for everybody but the Session's owner. */
    guest?: UsageLimitRecoveryGuest;
    /** Its computer runs it without its person's sign-in, so nothing there can keep a wait. */
    keepsNoWait?: boolean;
    recoveryCredits?: ConnectedServiceQuotaRecoveryCreditsV1 | null;
    runtimeWorking?: boolean;
    machineReachable?: boolean;
    hasActivityAfterRuntimeIssue?: boolean;
    intentionalRestartSourceEvents?: readonly SessionIntentionalRestartSourceEvent[];
    hasInterruptedWorkToResume?: boolean;
    nowMs?: number | null;
    settings: UsageLimitRecoverySettings;
    translate: SessionUsageLimitRecoveryTranslate;
}>): SessionUsageLimitRecoveryPresentation | null {
    if (!params.featureEnabled) return null;
    const lastRuntimeIssue = params.lastRuntimeIssue;
    // No reset ends the Home's own limit on Agents working at once; the failure row offers the way on.
    if (!lastRuntimeIssue || isAgentsAtOnceLimitIssue(lastRuntimeIssue)) return null;
    const temporaryThrottle = isTemporaryThrottleIssue(lastRuntimeIssue);
    if (!isUsageLimitedRuntimeIssue(lastRuntimeIssue) && !temporaryThrottle) return null;
    const daemonRetry = isTemporaryThrottleRecoveryFingerprint(params.recoveryState?.issueFingerprint) ? params.recoveryState : null;
    if (temporaryThrottle) {
        if (lastRuntimeIssue.usageLimit?.connectedService && !isDaemonRetryWaitForIssue(lastRuntimeIssue, daemonRetry)) return null;
        if (params.latestTurnStatus === 'completed' || (!daemonRetry && params.hasActivityAfterRuntimeIssue === true)) return null;
        return buildDaemonRetryPresentation({ ...params, issue: lastRuntimeIssue, recovery: daemonRetry, usageLimit: false });
    }
    // The runtime can report working during a switch before the provider accepts another turn.
    if (!isSessionUsageLimitIssueCurrentV1({ issue: lastRuntimeIssue,
        latestTurnStatus: params.latestTurnStatus,
        hasActivityAfterRuntimeIssue: params.hasActivityAfterRuntimeIssue })) return null;
    // A completed manual switch ends the old account's warning before the next provider outcome.
    if (hasCompletedManualSwitchAwayFromLimitedAccount(lastRuntimeIssue, params.intentionalRestartSourceEvents)) return null;

    // A usage limit the daemon is already retrying on its own (a limit not scoped to the account) is
    // presented as that retry: offering an opt-in wait here contradicted the retry already scheduled.
    const matchedRecovery = readMatchingSessionUsageLimitRecovery(lastRuntimeIssue, params.recoveryState);
    if (daemonRetry && matchedRecovery && isActiveRecoveryStatus(daemonRetry.status)) {
        return buildDaemonRetryPresentation({ ...params, issue: lastRuntimeIssue, recovery: daemonRetry, usageLimit: true });
    }
    if (params.recoveryState !== matchedRecovery) {
        params = { ...params, recoveryState: matchedRecovery };
    }

    const creditExhausted = isSessionProviderCreditExhausted(lastRuntimeIssue);
    const resetsNever = lastRuntimeIssue.usageLimit?.recoveryDecision === 'manual_intervention';
    const resetAtMs = resetsNever ? null : readUsageLimitResetAtMs(lastRuntimeIssue, params.recoveryState);
    const resetElapsed = hasSessionUsageLimitResetElapsed(resetAtMs, params.nowMs);
    const recoveryActive = isActiveRecoveryStatus(params.recoveryState?.status);
    const manualPoolRetry = !creditExhausted && resetAtMs === null
        && params.recoveryState?.selectedAuth?.kind === 'group'
        && Boolean(params.recoveryState.runtimeAuthRecoveryAttemptId) && params.recoveryState.nextCheckAtMs === null;
    const exhaustedPoolRecovery = !creditExhausted
        && params.recoveryState?.selectedAuth?.kind === 'group'
        && params.recoveryState.lastProbeError === 'no_eligible_member'
        ? params.recoveryState : null;
    const ready = params.operationStatus === 'ready'
        || (params.hasInterruptedWorkToResume === true && resetElapsed && !(recoveryActive && exhaustedPoolRecovery));
    const checking = !ready && params.operationStatus === 'checking';
    // Used-up credit or a spent key cap, and no time to try again: nothing goes on until the person pays or raises it,
    // so the card never says that it waits and leads with Resume.
    const needsPerson = !ready && !manualPoolRetry && (creditExhausted || resetsNever)
        && resetAtMs === null && params.recoveryState?.nextCheckAtMs == null;
    const waiting = !needsPerson && (checking || (!ready && (params.operationStatus === 'waiting' || recoveryActive)));
    const exhaustedPoolWait = waiting && !checking && !manualPoolRetry ? exhaustedPoolRecovery : null;
    const poolWaitTitle = manualPoolRetry || exhaustedPoolWait
        ? params.translate(manualPoolRetry || exhaustedPoolWait?.nextCheckAtMs === null
            ? 'session.usageLimitRecovery.banner.title'
            : 'multiProviderPools.exhausted')
        : null;
    const poolHasNoAccountLeft = waiting && params.recoveryState?.selectedAuth?.kind === 'group'
        && (params.recoveryState.lastProbeError === 'no_eligible_member' || params.recoveryState.lastProbeError === 'pool_used_up');
    const checkNowSupported = !creditExhausted && params.checkNowSupported === true;
    const recoveryCreditSummary = creditExhausted ? null : summarizeConnectedServiceQuotaRecoveryCredits(
        params.recoveryCredits ?? params.recoveryState?.recoveryCredits ?? null,
        typeof params.nowMs === 'number' && Number.isFinite(params.nowMs) ? params.nowMs : Date.now(),
    );
    const issueFingerprint = params.recoveryState?.issueFingerprint ?? buildUsageLimitIssueFingerprint(lastRuntimeIssue);
    // The daemon keeps a cancelled wait and can take it up again beside the switch.
    const keptWait = !resetsNever && !needsPerson && !ready && !waiting && params.recoveryState?.status === 'cancelled'
        && params.recoveryState.runtimeAuthRecoveryAttemptId && !params.recoveryState.multiProviderPoolRecoveryV1;
    const rankedMode = resolvePrimaryAction({
        issue: lastRuntimeIssue,
        recoveryState: params.recoveryState,
        ready,
        waiting: recoveryActive,
        checkNowSupported,
    });
    const poolRecovery = !ready && !waiting && !recoveryActive ? presentMultiProviderPoolRecovery(params.recoveryState?.multiProviderPoolRecoveryV1,
        params.recoveryState?.lastProbeError, params.nowMs ?? Date.now()) : null;
    // Without a running wait, a pool still offers its next account first.
    const personResumes = needsPerson && !poolRecovery && (rankedMode === 'cancel' || rankedMode === 'enable'
        || (rankedMode === 'switch_account_now' && !lastRuntimeIssue.usageLimit?.connectedService?.groupId));
    // Only a wait can be checked; without one, Resume starts it, and the Agent is then asked at once.
    const primaryMode = !personResumes ? rankedMode : recoveryActive ? 'resume_now' : 'enable';
    // After the reset a running Session goes on through its wait, which is then due at once.
    const lifted = ready || (resetElapsed && !waiting && !poolRecovery && (primaryMode === 'enable' || Boolean(keptWait)));
    const mode = lifted && !ready ? 'enable' : primaryMode;
    const mayAct = mayViewerAct(params.guest, mode) && !((params.keepsNoWait || (resetsNever && !personResumes)) && mode === 'enable');
    // Without any time to wait for, the press asks the provider at once, so it never promises to wait.
    const asksAtOnce = manualPoolRetry || (resetAtMs === null && lastRuntimeIssue.usageLimit?.retryAfterMs == null);
    const title = checking && !lifted ? params.translate('session.usageLimitRecovery.status.checking')
        : poolRecovery ? params.translate(poolRecovery.titleKey) : lifted
        ? params.translate('session.usageLimitRecovery.banner.readyTitle')
        : creditExhausted ? params.translate('session.runtimeFailure.providerCreditExhausted')
        : poolWaitTitle ? poolWaitTitle
        : waiting
        ? params.translate('session.usageLimitRecovery.banner.waitingTitle')
        : params.translate('session.usageLimitRecovery.banner.title');
    const body = poolRecovery?.body || (lifted && endedWithoutContinuing(params.recoveryState) && mayViewerAct(params.guest, mode)
        ? params.translate('session.usageLimitRecovery.banner.waitEndedBody') : lifted
        ? params.translate(mayViewerAct(params.guest, mode) ? 'session.usageLimitRecovery.banner.readyBody'
            : 'session.usageLimitRecovery.banner.ownerReadyBody')
        : creditExhausted ? params.translate('session.runtimeFailure.providerCreditRecovery')
        : manualPoolRetry && keptWait ? formatExhaustedAccountPoolWait(null, params.nowMs ?? Date.now())
        : manualPoolRetry && waiting && !checking ? t('multiProviderPools.exhausted')
        : exhaustedPoolWait ? formatExhaustedAccountPoolNextStep(exhaustedPoolWait.nextCheckAtMs, params.nowMs ?? Date.now())
        : waiting
        ? params.translate('session.usageLimitRecovery.banner.waitingBody')
        : resetsNever ? params.translate('settingsProvidersCollection.usage.keyCapRecovery')
        : params.translate(params.keepsNoWait ? 'session.usageLimitRecovery.banner.noWaitBody'
            : mayAct && mode === 'enable' && asksAtOnce ? 'session.usageLimitRecovery.banner.retryManually'
            : mayAct ? 'session.usageLimitRecovery.banner.body'
            : 'session.usageLimitRecovery.banner.ownerBody'));
    const actionLabel = params.translate(actionLabelKeyForMode(lifted || personResumes || (asksAtOnce && mode === 'enable') ? 'resume_now' : mode));
    const checkNowLabel = params.translate('session.usageLimitRecovery.actions.checkNow');
    const consumeResetCreditLabel = params.translate('session.usageLimitRecovery.actions.consumeResetCredit');
    const bodyWithRecoveryCreditSummary = recoveryCreditSummary
        ? `${body}\n${params.translate('session.usageLimitRecovery.banner.resetCreditSummary', {
            count: recoveryCreditSummary.availableCount,
            expiresAt: recoveryCreditSummary.nextExpiresAtMs === null ? null : formatMoment(recoveryCreditSummary.nextExpiresAtMs, Date.now()),
        })}`
        : body;
    const cancelLabel = params.translate(actionLabelKeyForMode('cancel'));
    const waitLabel = params.translate(asksAtOnce
        ? 'session.usageLimitRecovery.actions.resumeNow' : 'session.usageLimitRecovery.actions.enable');
    const rememberActionKind = resolveAutomaticUsageLimitWait(params.settings.mode, params.settings.preference) ? 'forget' : 'remember';
    const rememberLabel = params.translate(
        rememberActionKind === 'forget'
            ? 'session.usageLimitRecovery.actions.forget'
            : 'session.usageLimitRecovery.actions.remember',
    );
    const statusLabel = lifted
        ? params.translate('session.usageLimitRecovery.status.resumeReady')
        : checking
        ? params.translate('session.usageLimitRecovery.status.checking')
        : creditExhausted ? params.translate('session.runtimeFailure.providerCreditExhausted')
        : waiting
        ? exhaustedPoolWait && exhaustedPoolWait.nextCheckAtMs !== null
            ? params.translate('connectedServices.diagnostics.status.recovery_retry_scheduled')
            : poolWaitTitle ?? params.translate(resolveWaitingStatusLabelKey(params.recoveryState, resetAtMs))
        : temporaryThrottle
        ? params.translate('session.usageLimitRecovery.status.temporaryThrottle')
        : params.translate('session.usageLimitRecovery.status.ready');
    const tone = resolveBadgeTone(waiting);

    return {
        issueFingerprint,
        armedAtMs: params.recoveryState?.armedAtMs ?? lastRuntimeIssue.occurredAt,
        ...(params.recoveryState?.runtimeAuthRecoveryAttemptId
            ? { runtimeAuthRecoveryAttemptId: params.recoveryState.runtimeAuthRecoveryAttemptId }
            : {}),
        waiting,
        ...(needsPerson ? { needsPerson } : {}),
        banner: {
            testID: 'session-usageLimit-recovery',
            actionTestID: actionTestIdForMode(mode),
            title,
            body: bodyWithRecoveryCreditSummary,
            // An exhausted pool goes on at its next check, so the card names that time and no account's own reset.
            ...(resetsNever || exhaustedPoolWait || (resetAtMs === null && (poolRecovery || manualPoolRetry || lifted)) ? {} : { resetAtMs }),
            ...(poolHasNoAccountLeft ? { exhaustedPool: { nextCheckAtMs: params.recoveryState?.nextCheckAtMs ?? null } } : {}),
            ...(poolRecovery ? { multiProviderPoolId: poolRecovery.poolId } : {}),
            ...(mayAct ? { mode, actionLabel, actionAccessibilityLabel: actionLabel } : { mode: null }),
            secondaryActions: [
                ...(needsPerson && recoveryActive && mayViewerAct(params.guest, 'cancel') ? [{
                    kind: 'cancel' as const, label: cancelLabel, accessibilityLabel: cancelLabel,
                    testID: actionTestIdForMode('cancel'),
                }] : []),
                ...(keptWait && !params.guest && mode !== 'enable' ? [{
                    kind: 'enable' as const, label: waitLabel, accessibilityLabel: waitLabel,
                    testID: actionTestIdForMode('enable'),
                }] : []),
                ...(recoveryCreditSummary && !lifted && params.canConsumeResetCredit === true && !params.guest ? [{
                    kind: 'consume_reset_credit' as const,
                    label: consumeResetCreditLabel,
                    accessibilityLabel: consumeResetCreditLabel,
                    testID: 'session-usageLimit-recovery-consumeResetCredit',
                }] : []),
                // A wait the person ended has nothing left to check; the main action starts it again.
                ...(!lifted && !needsPerson && checkNowSupported && params.recoveryState?.status !== 'cancelled' && !isSessionUsageLimitRecoveryCheckNowAction(mode)
                    && (!params.guest || waiting) && mayViewerAct(params.guest, 'check_now') ? [{
                    kind: 'check_now' as const,
                    label: checkNowLabel,
                    accessibilityLabel: checkNowLabel,
                    testID: 'session-usageLimit-recovery-checkNow',
                }] : []),
                ...(params.guest || params.keepsNoWait || resetsNever || needsPerson ? [] : [{
                    kind: rememberActionKind,
                    label: rememberLabel,
                    accessibilityLabel: rememberLabel,
                    testID: rememberActionKind === 'forget'
                        ? 'session-usageLimit-recovery-forget'
                        : 'session-usageLimit-recovery-remember',
                } as const]),
            ],
        },
        statusBadge: {
            key: SESSION_USAGE_LIMIT_RECOVERY_BADGE_KEY,
            label: statusLabel,
            testID: 'session-usageLimit-status-badge',
            tone,
        },
    };
}
