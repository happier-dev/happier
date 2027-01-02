import type { ConnectedServiceAuthGroupMemberStateV1 } from './connectedServiceSchemas.js';

/** The reason every start gives for a Pool in which no account can be used. */
export const POOL_WITHOUT_ACCOUNT = 'no_eligible_member';

/**
 * The one sentence for that reason. Only the person who started the work may read the Pool's name, so a stored or
 * shared error says it without one; their own account inventory supplies the name where it is shown.
 */
export function describePoolWithoutAccountV1(poolName?: string): string {
  return `${poolName ? `The pool “${poolName}”` : 'This pool'} has no account that can be used. Add or reconnect an account in it, then try again.`;
}

export type ConnectedServiceManualActiveProfileRuntimeBlocker = Readonly<{
    resetAtMs?: number;
}>;

const CONNECTED_SERVICE_MEMBER_RUNTIME_BLOCKER_CLEAR_KEYS = [
    'cooldownStartedAtMs',
    'cooldownUntilMs',
    'exhaustedUntilMs',
    'quotaExhaustedUntilMs',
    'rateLimitedUntilMs',
    'capacityLimitedUntilMs',
    'authInvalidUntilMs',
    'planUnavailableUntilMs',
    'modelUnavailableUntilMsByModelId',
    'validationBlockedUntilMs',
    'credentialHealthStatus',
    'autoDisabledReason',
    'lastFailureKind',
    'lastFailureProviderLimitId',
    'lastFailureCode',
    'usageLimitEarlyRetryBackoffMs',
    'lastObservedPlanType',
    'lastObservedAtMs',
] as const satisfies ReadonlyArray<keyof ConnectedServiceAuthGroupMemberStateV1>;

/**
 * Limiter cooldowns that an explicit user selection of a member overrides: the server's manual
 * active-account guard reports them, and the daemon's switch state drops them for a member the
 * user selected after the failure that set them.
 */
export const CONNECTED_SERVICE_MANUAL_OVERRIDABLE_RUNTIME_BLOCKER_KEYS = [
    'cooldownUntilMs',
    'exhaustedUntilMs',
    'quotaExhaustedUntilMs',
    'rateLimitedUntilMs',
] as const satisfies ReadonlyArray<keyof ConnectedServiceAuthGroupMemberStateV1>;

function readFutureTimestamp(value: number | null | undefined, nowMs: number): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value > nowMs ? value : null;
}

export function readConnectedServiceManualActiveProfileRuntimeBlocker(
    state: ConnectedServiceAuthGroupMemberStateV1,
    nowMs: number,
): ConnectedServiceManualActiveProfileRuntimeBlocker | null {
    const resetAtValues = CONNECTED_SERVICE_MANUAL_OVERRIDABLE_RUNTIME_BLOCKER_KEYS
        .map((key) => readFutureTimestamp(state[key], nowMs))
        .filter((value): value is number => value !== null);

    return resetAtValues.length > 0 ? { resetAtMs: Math.max(...resetAtValues) } : null;
}

export function clearConnectedServiceAuthGroupMemberRuntimeBlockers(
    state: ConnectedServiceAuthGroupMemberStateV1,
): ConnectedServiceAuthGroupMemberStateV1 {
    let changed = false;
    const next: {
        -readonly [Key in keyof ConnectedServiceAuthGroupMemberStateV1]: ConnectedServiceAuthGroupMemberStateV1[Key];
    } = { ...state };

    for (const key of CONNECTED_SERVICE_MEMBER_RUNTIME_BLOCKER_CLEAR_KEYS) {
        if (next[key] !== undefined) {
            delete next[key];
            changed = true;
        }
    }

    return changed ? next : state;
}
