import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { isTerminalProviderOutcomeProof } from '../recovery/providerOutcomeProof';
import { MultiProviderPoolRecoveryV1Schema, type MultiProviderPoolRecoveryV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import {
    readRuntimeAuthRecoverySwitchResult,
    resolveRuntimeAuthRecoveryProof,
    isLocallyCompleteWithoutProof,
    isProvenRuntimeAuthRecoverySuccess,
} from './resolveRuntimeAuthRecoveryOutcome';
import { resolvePostResetQuotaCheckAtMs } from './runtimeAuthRecoveryBackoff';

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === 'object' && value !== null;
}

function readString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readNonNegativeNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0
        ? Math.trunc(value)
        : null;
}

const GROUP_EXHAUSTED_WAIT_FLOOR_MS = 30_000;
export const DEFAULT_USAGE_LIMIT_RECOVERY_BACKOFF_MS = 600_000;
const WAITABLE_ACTION_REQUIRED_KINDS: ReadonlySet<string> = new Set([
    'profile_action_required',
    'connected_service_required',
]);
const WAITABLE_FAILURE_REASONS: ReadonlySet<string> = new Set([
    'usage_limit',
    'rate_limit',
    'temporary_throttle',
]);

const resetWaitReasons = ['no_eligible_member', 'awaiting_limit_reset', 'pool_used_up'] as const;
type ResetWaitReason = (typeof resetWaitReasons)[number];

export function isRuntimeAuthRecoveryResetWaitReason(reason: string | null): boolean {
    return resetWaitReasons.some(value => value === reason);
}

export type RuntimeAuthRecoveryResultDisposition =
    | Readonly<{ kind: 'provider_outcome_proven' }>
    | Readonly<{ kind: 'local_completion'; targetChanged: boolean }>
    | Readonly<{ kind: 'retired'; reason: 'multi_provider_pool_switched'; multiProviderPoolRecoveryV1?: MultiProviderPoolRecoveryV1 }>
    | Readonly<{ kind: 'temporary_retry_handoff'; status: 'temporary_retry_armed' | 'temporary_retry_unavailable'; ready: boolean }>
    | Readonly<{
        kind: 'durable_wait';
        nextRetryAtMs: number | null;
        reason: ResetWaitReason | 'quota_proof_unavailable' | 'credential_unavailable'
            | NonNullable<ReturnType<typeof readRuntimeAuthRecoveryDeferredRestartReason>>;
    }>
    | Readonly<{ kind: 'terminal'; reason: string; nextRetryAtMs?: number; multiProviderPoolRecoveryV1?: MultiProviderPoolRecoveryV1 }>;

export function resolveEarliestFutureWaitCandidateMs(
    candidates: ReadonlyArray<number | null>,
    nowMs: number,
): number | null {
    const future = candidates.filter((value): value is number => (
        typeof value === 'number' && Number.isFinite(value) && value > nowMs
    ));
    return future.length === 0 ? null : Math.min(...future);
}

function readExcludedMemberRetryAtMsCandidates(
    switchResult: Readonly<Record<string, unknown>>,
): ReadonlyArray<number | null> {
    if (!Array.isArray(switchResult.excluded)) return [];
    return switchResult.excluded.map(entry => isRecord(entry) ? readNonNegativeNumber(entry.retryAtMs) : null);
}

type ClassifiedProviderTiming = Readonly<{
    classificationResetsAtMs: number | null;
    classificationRetryAfterMs?: number | null;
    classificationObservedAtMs?: number;
}>;

/** Reset and Retry-After constrain the same account. Both must have elapsed. */
export function resolveRuntimeAuthRecoveryProviderFloorMs(input: ClassifiedProviderTiming): number | null {
    const resetAtMs = readNonNegativeNumber(input.classificationResetsAtMs);
    const retryAfterMs = readNonNegativeNumber(input.classificationRetryAfterMs);
    const observedAtMs = readNonNegativeNumber(input.classificationObservedAtMs);
    const relativeFloorMs = retryAfterMs !== null && retryAfterMs > 0 && observedAtMs !== null
        ? readNonNegativeNumber(observedAtMs + retryAfterMs) : null;
    if (relativeFloorMs === null) return resetAtMs;
    return Math.max(resetAtMs ?? 0, relativeFloorMs);
}

function resolveActionRequiredWaitCandidateMs(input: Readonly<{
    switchResult: Readonly<Record<string, unknown>>;
    providerRetryAtMs: number | null;
    useUnknownQuotaBackoff: boolean;
    nowMs: number;
}>): number | null | undefined {
    if (input.switchResult.status !== 'recovery_action_required') return undefined;
    const action = isRecord(input.switchResult.action) ? input.switchResult.action : null;
    const actionKind = readString(action?.kind);
    const actionReason = readString(action?.reason);
    if (!actionKind || !WAITABLE_ACTION_REQUIRED_KINDS.has(actionKind)) return undefined;
    if (!actionReason || !WAITABLE_FAILURE_REASONS.has(actionReason)) return undefined;
    return input.providerRetryAtMs
        ?? (actionReason !== 'usage_limit' ? undefined
            : input.useUnknownQuotaBackoff ? input.nowMs + DEFAULT_USAGE_LIMIT_RECOVERY_BACKOFF_MS : null);
}

export function isRuntimeAuthRecoveryDeferredRestartReason(reason: unknown): reason is 'restart_disallowed_by_execution_policy' {
    return reason === 'restart_disallowed_by_execution_policy';
}

export function readRuntimeAuthRecoveryDeferredRestartReason(result: unknown): 'restart_disallowed_by_execution_policy' | null {
    const switchResult = readRuntimeAuthRecoverySwitchResult(result);
    return switchResult?.status === 'generation_apply_failed' && isRuntimeAuthRecoveryDeferredRestartReason(switchResult.errorCode)
        ? switchResult.errorCode
        : null;
}

/** Canonical wait/terminal decision shared by retry, intake, and projection. */
export function resolveRuntimeAuthRecoveryResultDisposition(input: ClassifiedProviderTiming & Readonly<{
    result: unknown;
    classificationProfileId?: string | null;
    classificationFailureKind?: string | null;
    singleAccountUsageLimit?: boolean;
    classificationProviderLimitId?: string | null;
    additionalWaitCandidatesMs?: ReadonlyArray<number | null>;
    preservePoolWait?: boolean;
    unknownNoEligibleMemberBackoffMs?: number | null;
    nowMs: number;
}>): RuntimeAuthRecoveryResultDisposition | null {
    const switchResult = readRuntimeAuthRecoverySwitchResult(input.result);
    if (!switchResult) return null;
    const additionalCandidates = input.additionalWaitCandidatesMs ?? [];
    const unknownQuotaRetryAtMs = input.nowMs + Math.max(
        GROUP_EXHAUSTED_WAIT_FLOOR_MS,
        readNonNegativeNumber(input.unknownNoEligibleMemberBackoffMs) ?? 0,
    );
    if (isProvenRuntimeAuthRecoverySuccess(input.result)) return { kind: 'provider_outcome_proven' };
    const outer = isRecord(input.result) ? input.result : null;
    if (outer?.status === 'multi_provider_pool_switched') {
        const pool = MultiProviderPoolRecoveryV1Schema.safeParse(outer.multiProviderPoolRecoveryV1);
        return { kind: 'retired', reason: outer.status, ...(pool.success ? { multiProviderPoolRecoveryV1: pool.data } : {}) };
    }
    if (outer?.status === 'pool_used_up') {
        const nextRetryAtMs = resolveEarliestFutureWaitCandidateMs([
            readNonNegativeNumber(outer.resetsAtMs) ?? resolveRuntimeAuthRecoveryProviderFloorMs(input),
        ], input.nowMs);
        if (input.preservePoolWait || outer.preservePoolWait === true) return { kind: 'durable_wait', reason: 'pool_used_up', nextRetryAtMs };
        return { kind: 'terminal', reason: 'pool_used_up', ...(nextRetryAtMs === null ? {} : { nextRetryAtMs }) };
    }
    if (outer?.status === 'multi_provider_pool_exhausted' || outer?.status === 'multi_provider_pool_blocked') {
        const pool = MultiProviderPoolRecoveryV1Schema.safeParse(outer.multiProviderPoolRecoveryV1);
        return { kind: 'terminal', reason: readString(outer.errorCode) ?? outer.status,
            ...(pool.success ? { multiProviderPoolRecoveryV1: pool.data } : {}) };
    }
    if (outer?.status === 'temporary_retry_armed' || outer?.status === 'temporary_retry_unavailable') {
        return { kind: 'temporary_retry_handoff', status: outer.status, ready: isLocallyCompleteWithoutProof(input.result) };
    }

    // The generation committed. A foreground terminal applies it on a later launch.
    const deferredRestart = readRuntimeAuthRecoveryDeferredRestartReason(switchResult);
    if (deferredRestart) return { kind: 'durable_wait', reason: deferredRestart, nextRetryAtMs: null };

    // A plan refusal can recover when a different member's limit clears.
    if (switchResult.status === 'no_eligible_member' && input.classificationFailureKind === 'plan') {
        const excluded = Array.isArray(switchResult.excluded) ? switchResult.excluded : [];
        const nextRetryAtMs = resolveEarliestFutureWaitCandidateMs(excluded.map(entry =>
            isRecord(entry) && entry.profileId !== input.classificationProfileId && entry.reason !== 'plan_unavailable'
                ? readNonNegativeNumber(entry.retryAtMs) : null), input.nowMs);
        return nextRetryAtMs === null
            ? { kind: 'terminal', reason: 'no_eligible_member' }
            : { kind: 'durable_wait', reason: 'no_eligible_member', nextRetryAtMs };
    }
    if (switchResult.status === 'quota_proof_unavailable') {
        return { kind: 'durable_wait', reason: 'quota_proof_unavailable', nextRetryAtMs: resolveEarliestFutureWaitCandidateMs([readNonNegativeNumber(switchResult.retryAtMs)], input.nowMs)
            ?? unknownQuotaRetryAtMs };
    }
    if (switchResult.status === 'no_eligible_member' && switchResult.groupExhausted === true) {
        const transientAlternative = Array.isArray(switchResult.excluded)
            && switchResult.excluded.some((entry) => isRecord(entry) && entry.reason === 'credential_unavailable');
        const switchEvidenceCandidate = resolveEarliestFutureWaitCandidateMs([
            readNonNegativeNumber(switchResult.retryAtMs),
            readNonNegativeNumber(switchResult.resetsAtMs),
            ...readExcludedMemberRetryAtMsCandidates(switchResult),
            // Retryable alternatives use the scheduler's bounded backoff, not the exhausted
            // account's weekly reset or a second retry owner.
            transientAlternative ? unknownQuotaRetryAtMs : null,
        ], input.nowMs);
        const classificationResetApplies = !('activeProfileId' in switchResult)
            || (readString(switchResult.activeProfileId) !== null
                && readString(switchResult.activeProfileId) === readString(input.classificationProfileId));
        const fallbackCandidate = resolveEarliestFutureWaitCandidateMs([
            // A current-member observation cannot borrow another member's reset or prior wait.
            ...(classificationResetApplies ? [input.classificationResetsAtMs, ...additionalCandidates] : []),
        ], input.nowMs);
        return {
            kind: 'durable_wait',
            reason: transientAlternative ? 'credential_unavailable' : 'no_eligible_member',
            nextRetryAtMs: switchEvidenceCandidate ?? fallbackCandidate
                ?? (input.classificationFailureKind === 'usage_limit' ? null : unknownQuotaRetryAtMs),
        };
    }
    const providerRetryAtMs = resolveEarliestFutureWaitCandidateMs([resolveRuntimeAuthRecoveryProviderFloorMs(input)], input.nowMs);
    if (outer?.status === 'awaiting_limit_reset' && outer.followPoolOnly === true) {
        return { kind: 'durable_wait', reason: outer.status, nextRetryAtMs: null };
    }
    if (outer?.status === 'awaiting_limit_reset' && input.singleAccountUsageLimit) {
        return { kind: 'terminal', reason: outer.status,
            ...(providerRetryAtMs === null ? {} : { nextRetryAtMs: providerRetryAtMs }) };
    }
    const accountResetAtMs = input.singleAccountUsageLimit ? readNonNegativeNumber(input.classificationResetsAtMs) : null;
    const accountRetryAtMs = accountResetAtMs !== null && accountResetAtMs <= input.nowMs
        ? Math.max(providerRetryAtMs ?? 0, resolvePostResetQuotaCheckAtMs(accountResetAtMs, input.nowMs))
        : providerRetryAtMs;
    // Without a provider reset or an identified quota to check, wait for the person.
    const useUnknownQuotaBackoff = !input.singleAccountUsageLimit || Boolean(input.classificationProviderLimitId);
    const actionRequiredCandidate = resolveActionRequiredWaitCandidateMs({
        switchResult,
        providerRetryAtMs: accountRetryAtMs,
        useUnknownQuotaBackoff,
        nowMs: input.nowMs,
    });
    if (actionRequiredCandidate !== undefined) {
        return {
            kind: 'durable_wait',
            reason: 'awaiting_limit_reset',
            nextRetryAtMs: actionRequiredCandidate,
        };
    }
    if (
        switchResult.status === 'not_group_selection'
        && input.classificationFailureKind
        && WAITABLE_FAILURE_REASONS.has(input.classificationFailureKind)
    ) {
        const nextRetryAtMs = accountRetryAtMs ?? (input.classificationFailureKind === 'usage_limit' && useUnknownQuotaBackoff
            ? input.nowMs + DEFAULT_USAGE_LIMIT_RECOVERY_BACKOFF_MS : null);
        if (nextRetryAtMs !== null || input.singleAccountUsageLimit) {
            return {
                kind: 'durable_wait',
                reason: 'awaiting_limit_reset',
                nextRetryAtMs,
            };
        }
    }
    const proof = resolveRuntimeAuthRecoveryProof(input.result);
    if (isTerminalProviderOutcomeProof(proof)) return { kind: 'terminal', reason: proof };
    if (isLocallyCompleteWithoutProof(input.result)) return { kind: 'local_completion', targetChanged: outer?.status === 'switch_attempted' };
    const status = readString(switchResult.status);
    if (status === 'recovery_action_required' && isRecord(switchResult.action) && switchResult.action.kind === 'reconnect_profile') {
        return { kind: 'terminal', reason: CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired };
    }
    if (
        status === 'auto_switch_disabled'
        || status === 'switch_reason_disabled'
        || status === 'manual_strategy'
        || status === 'recovery_action_required'
        || (status === 'no_eligible_member' && switchResult.groupExhausted !== true)
    ) {
        return { kind: 'terminal', reason: status };
    }
    return null;
}
