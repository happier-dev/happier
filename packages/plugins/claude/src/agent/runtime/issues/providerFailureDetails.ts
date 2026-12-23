import { isRecord } from '@happier-dev/plugin-sdk';
import { array as zArray, boolean as zBoolean, discriminatedUnion as zDiscriminatedUnion, enum as zEnum, int as zInt, literal as zLiteral, maximum as zMaximum, minLength as zMinLength, minimum as zMinimum, nonnegative as zNonnegative, nullable as zNullable, number as zNumber, optional as zOptional, strictObject as zStrictObject, string as zString, trim as zTrim, url as zUrl } from 'zod/mini';

const CLAUDE_NATIVE_OAUTH_ORGANIZATION_REFUSAL = 'oauth_org_not_allowed';
export const CLAUDE_OAUTH_ORGANIZATION_REFUSAL_CODE = `claude_${CLAUDE_NATIVE_OAUTH_ORGANIZATION_REFUSAL}`;

export function isClaudeOAuthOrganizationRefusal(evidence: unknown): boolean {
  return isRecord(evidence) && (evidence.error === CLAUDE_NATIVE_OAUTH_ORGANIZATION_REFUSAL
    || evidence.code === CLAUDE_OAUTH_ORGANIZATION_REFUSAL_CODE);
}

export const ClaudeSessionRuntimeUsageLimitDetailsSchema = zStrictObject({
  v: zLiteral(1),
  resetAtMs: zNullable(zNumber().check(zInt(), zNonnegative())),
  retryAfterMs: zNullable(zNumber().check(zInt(), zNonnegative())),
  quotaScope: zEnum(['account', 'workspace', 'organization', 'model', 'provider', 'unknown']),
  recoverability: zEnum(['wait', 'switch_account', 'manual', 'unknown']),
  providerLimitId: zOptional(zString().check(zTrim(), zMinLength(1))),
  planType: zOptional(zNullable(zString().check(zTrim(), zMinLength(1)))),
  utilization: zOptional(zNullable(zNumber().check(zMinimum(0), zMaximum(100)))),
  limitCategory: zOptional(zEnum([
    'usage_limit',
    'rate_limit',
    'capacity',
    'temporary_throttle',
    'auth_invalid',
    'plan_invalid',
    'validation_failed',
    'disabled',
    'unknown',
  ])),
  quotaSnapshotRef: zOptional(zStrictObject({
    serviceId: zString().check(zTrim(), zMinLength(1)),
    profileId: zOptional(zString().check(zTrim(), zMinLength(1))),
    groupId: zOptional(zString().check(zTrim(), zMinLength(1))),
    fetchedAtMs: zOptional(zNumber().check(zInt(), zNonnegative())),
  })),
  effectiveMeterId: zOptional(zString().check(zTrim(), zMinLength(1))),
  effectiveRemainingPct: zOptional(zNumber().check(zMinimum(0), zMaximum(100))),
  allWindows: zOptional(zArray(zStrictObject({
    meterId: zString().check(zTrim(), zMinLength(1)),
    scope: zOptional(zString().check(zTrim(), zMinLength(1))),
    remainingPct: zOptional(zNumber().check(zMinimum(0), zMaximum(100))),
    resetAtMs: zOptional(zNumber().check(zInt(), zNonnegative())),
    status: zOptional(zString().check(zTrim(), zMinLength(1))),
  }))),
  recoveryDecision: zOptional(zEnum([
    'switching',
    'waiting_for_reset',
    'manual_intervention',
    'not_recoverable',
  ])),
  overage: zOptional(zNullable(zStrictObject({
    status: zEnum(['allowed', 'allowed_warning', 'rejected', 'unknown']),
    resetAtMs: zNullable(zNumber().check(zInt(), zNonnegative())),
    disabledReason: zOptional(zNullable(zString().check(zTrim(), zMinLength(1)))),
  }))),
  action: zOptional(zNullable(zDiscriminatedUnion('kind', [
    zStrictObject({
      kind: zLiteral('open_url'),
      labelKey: zOptional(zString().check(zTrim(), zMinLength(1))),
      url: zString().check(zUrl()),
    }),
    zStrictObject({ kind: zLiteral('settings') }),
    zStrictObject({ kind: zLiteral('none') }),
  ]))),
  connectedService: zOptional(zNullable(zStrictObject({
    serviceId: zString().check(zTrim(), zMinLength(1)),
    profileId: zNullable(zString().check(zTrim(), zMinLength(1))),
    groupId: zNullable(zString().check(zTrim(), zMinLength(1))),
    groupExhausted: zOptional(zBoolean()),
  }))),
});

export const ClaudeSessionRuntimeTemporaryThrottleDetailsSchema = zStrictObject({
  v: zLiteral(1),
  retryAfterMs: zNullable(zNumber().check(zInt(), zNonnegative())),
  recoverability: zEnum(['retry', 'manual', 'wait', 'unknown']),
});
