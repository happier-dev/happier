import { expect, it } from 'vitest';

import {
  createCodexAppServerTurnFailure,
  readCodexAppServerFailureCause,
} from '../../../../runtime/appServer/turns/failure.js';

import { CODEX_OPENAI_API_KEY_SERVICE_ID } from '../../../../runtime/connectedAccountKeys.js';

const quota = 'Quota exceeded. Check your plan and billing details.';
const upgrade = 'To use Codex with your ChatGPT plan, upgrade to Plus: https://chatgpt.com/explore/plus.';
const keyCap = 'Your API key has reached its spend limit.';
const projectCap = 'Your API project has reached its spend limit.';
const orgCap = 'Your API organization has reached its spend limit.';

const recorded = [
  ['429 insufficient_quota', 'usageLimitExceeded', quota, 'account'],
  ['stream insufficient_quota', 'usageLimitExceeded', quota, 'account'],
  ['429 api_key_spend_limit_exceeded', 'apiKeySpendLimitExceeded', keyCap, 'account'],
  ['stream api_key_spend_limit_exceeded', 'apiKeySpendLimitExceeded', keyCap, 'account'],
  ['429 project_spend_limit_exceeded', 'projectSpendLimitExceeded', projectCap, 'account'],
  ['stream project_spend_limit_exceeded', 'projectSpendLimitExceeded', projectCap, 'account'],
  ['429 organization_spend_limit_exceeded', 'organizationSpendLimitExceeded', orgCap, 'account'],
  ['stream organization_spend_limit_exceeded', 'organizationSpendLimitExceeded', orgCap, 'account'],
  ['429 rate_limit_exceeded', { responseTooManyFailedAttempts: { httpStatusCode: 429 } },
    'exceeded retry limit, last status: 429 Too Many Requests', 'rate_limit'],
  ['stream quota in a rate-limit error', 'rateLimitExceeded', "You've hit your usage limit.", 'account'],
  ['429 usage_not_included', 'usageLimitExceeded', upgrade, 'upgrade'],
  ['stream usage_not_included', 'usageLimitExceeded', upgrade, 'upgrade'],
  ['402 billing', { httpConnectionFailed: { httpStatusCode: 402 } },
    'unexpected status 402 Payment Required: Insufficient credits. Add more., url: http://127.0.0.1:8099/v1/responses', 'plan'],
  ['403 plain', { httpConnectionFailed: { httpStatusCode: 403 } },
    'unexpected status 403 Forbidden: Key limit exceeded (monthly limit)., url: http://127.0.0.1:8099/v1/responses', 'permission_denied'],
] as const;

it.each([
  ['tokens per min (TPM)', '11s', 11_000],
  ['requests per min (RPM)', '1m12s', 72_000],
  ['tokens per min (TPM)', '940ms', 940],
  ['tokens per day (TPD)', '11s', null],
  ['requests per month', '11s', null],
] as const)('reads native HTTP 429 for %s with a %s delay', (limit, delay, retryAfterMs) => {
  const turn = createCodexAppServerTurnFailure({
    value: { turn: { status: 'failed', error: {
      codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 429 } },
      message: `unexpected status 429 Too Many Requests: Rate limit reached for gpt-5.5 on ${limit}. Please try again in ${delay}.`,
    } } },
    sourceAccountIdentity: { serviceId: CODEX_OPENAI_API_KEY_SERVICE_ID, profileId: 'work' },
  });
  if (retryAfterMs === null) {
    expect(turn).toMatchObject({ runtimeAuthClassification: null });
    expect(readCodexAppServerFailureCause(turn)).toMatchObject({ failureReason: 'rate_limit' });
  } else {
    expect(turn).toMatchObject({ runtimeAuthClassification: {
      kind: 'temporary_throttle', retryAfterMs, connectedServiceRecovery: 'available', profileId: 'work', groupId: null,
    } });
  }
});

it.each(recorded)('reads native Codex refusal %s', (_label, codexErrorInfo, message, outcome) => {
  const spendLimit = message === keyCap || message === projectCap || message === orgCap;
  const turn = createCodexAppServerTurnFailure({
    ...(spendLimit ? { turnRateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 2_000_000_000 } } } : {}),
    value: { turn: { status: 'failed', error: { codexErrorInfo, message, additionalDetails: null, misalignment: null } } },
    authContext: { profileId: 'work', groupId: 'pool' },
  });
  if (outcome === 'account') {
    expect(turn).toMatchObject({
      runtimeAuthClassification: { kind: 'usage_limit', quotaScope: 'account', resetsAtMs: null },
    });
    if (spendLimit) expect(readCodexAppServerFailureCause(turn)).toMatchObject({
      failureReason: 'usage_limit',
      providerErrorCode: codexErrorInfo,
      providerErrorMessage: message,
    });
    return;
  }
  expect(turn).toMatchObject({ runtimeAuthClassification: null });
  expect(readCodexAppServerFailureCause(turn)).toMatchObject(outcome === 'upgrade'
    ? { failureReason: 'unclassified_provider_error', providerErrorMessage: message }
    : { failureReason: outcome });
});

it.each([
  ['rate limit exceeded: Rate limit reached for gpt-5.5 in organization org-x on tokens per min (TPM): Limit 30000, Used 22999, Requested 12528. Please try again in 11.054s.', 11_054],
  ['rate limit exceeded: Rate limit reached for gpt-5.5 on requests per min (RPM): Limit 500, Used 500, Requested 1. Please try again in 120ms.', 120],
  ['rate limit exceeded: Rate limit reached for requests', null],
] as const)('waits on the same account for the short pause %s', (message, retryAfterMs) => {
  const turn = createCodexAppServerTurnFailure({
    turnRateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 2_000_000_000 } },
    value: { turn: { status: 'failed', error: { codexErrorInfo: 'rateLimitExceeded', message, additionalDetails: null, misalignment: null } } },
    authContext: { profileId: 'work', groupId: 'pool' },
  });
  expect(turn).toMatchObject({
    runtimeAuthClassification: { kind: 'temporary_throttle', limitCategory: 'rate_limit', retryAfterMs, resetsAtMs: null },
  });
  expect(turn).not.toMatchObject({ runtimeAuthClassification: { quotaScope: 'account' } });
});

it.each([
  ['temporary throttle', 'API Error: Server is temporarily limiting requests (not your usage limit) · Rate limited', 'temporary_throttle'],
  ['one model', 'You’ve hit your usage limit for gpt-5.4. Try again at 9:04 PM.', 'usage_limit'],
] as const)('keeps a native rate-limit enum with an explicit %s off account recovery', (_label, message, kind) => {
  const turn = createCodexAppServerTurnFailure({
    value: { turn: { status: 'failed', error: { codexErrorInfo: 'rateLimitExceeded', message } } },
    authContext: { profileId: 'work', groupId: 'pool' },
  });
  expect(turn).toMatchObject({ runtimeAuthClassification: { kind } });
  expect(turn).not.toMatchObject({ runtimeAuthClassification: { quotaScope: 'account' } });
});
