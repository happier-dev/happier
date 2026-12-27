import { expect, it } from 'vitest';

import {
  createCodexAppServerTurnFailure,
  readCodexAppServerFailureCause,
} from '../../../../runtime/appServer/turns/failure.js';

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
  ['stream rate_limit_exceeded', 'rateLimitExceeded',
    'rate limit exceeded: SERVER TEXT rate_limit_exceeded', 'account'],
  ['429 usage_not_included', 'usageLimitExceeded', upgrade, 'upgrade'],
  ['stream usage_not_included', 'usageLimitExceeded', upgrade, 'upgrade'],
  ['402 billing', { httpConnectionFailed: { httpStatusCode: 402 } },
    'unexpected status 402 Payment Required: Insufficient credits. Add more., url: http://127.0.0.1:8099/v1/responses', 'plan'],
  ['403 plain', { httpConnectionFailed: { httpStatusCode: 403 } },
    'unexpected status 403 Forbidden: Key limit exceeded (monthly limit)., url: http://127.0.0.1:8099/v1/responses', 'permission_denied'],
] as const;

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
