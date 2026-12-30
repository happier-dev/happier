import { describe, expect, it } from 'vitest';

import {
  classifyProviderLimitEvidence,
  PROVIDER_LIMIT_EVIDENCE_CLASSIFIER_PROJECTION_V1,
} from './providerLimitEvidence.js';

describe('provider limit evidence classification', () => {
  it('distinguishes xAI free-usage exhaustion from a transient 429', () => {
    const message = 'API error (status 429 Too Many Requests): subscription:free-usage-exhausted: You have used all your free usage.';
    for (const data of [message, { message, http_status: 429 }]) {
      expect(classifyProviderLimitEvidence(data)).toMatchObject({
        category: 'usage_limit',
        confidence: 'diagnostic',
        quotaScope: 'account',
      });
    }
    expect(classifyProviderLimitEvidence({ status: 429, message: 'Too many requests' })).toMatchObject({
      category: 'rate_limit',
      quotaScope: 'unknown',
    });
  });

  it.each([
    { status: 400, message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.' },
    { status: 403, message: 'Your team 0000 has either used all available credits or reached its monthly spending limit. To continue making API requests, please purchase more credits or raise your spending limit.' },
  ])('reads a key without credit from the vendor sentence of an HTTP $status', ({ status, message }) => {
    for (const evidence of [message, { status, error: { message } }]) {
      expect(classifyProviderLimitEvidence(evidence)).toMatchObject({ category: 'usage_limit', quotaScope: 'account' });
    }
  });

  it.each([
    ['Your credit balance is too low to access the Anthropic API.', 'usage_limit', 'account'],
    ['messages: at least one message is required', 'validation_failed', 'unknown'],
  ])('classifies an Anthropic HTTP 400 as %s', (message, category, quotaScope) => {
    expect(classifyProviderLimitEvidence({
      status: 400,
      body: { type: 'error', error: { type: 'invalid_request_error', message } },
    })).toMatchObject({ category, quotaScope });
  });

  it('requires explicit credit exhaustion before treating a payment refusal as a usage limit', () => {
    expect(classifyProviderLimitEvidence({
      http_status: 402,
      message: 'API error (status 402 Payment Required): Grok Build usage balance exhausted',
    })).toMatchObject({ category: 'usage_limit', quotaScope: 'unknown' });
    expect(classifyProviderLimitEvidence({ http_status: 402, message: 'Payment Required' }))
      .toMatchObject({ category: 'plan_invalid', quotaScope: 'unknown' });
  });

  it('does not promote raw native terminal text into trusted structured evidence', () => {
    expect(Reflect.apply(classifyProviderLimitEvidence, null, [{
      type: 'error',
      reason: 'error',
      error: {
        role: 'assistant',
        provider: 'anthropic',
        stopReason: 'error',
        content: [],
        errorMessage: '429 {"type":"error","error":{"type":"rate_limit_error","message":"rate limit exceeded"}}',
      },
    }, {
      kind: 'piTerminalProviderError',
      producerVersion: '0.82.0',
      provider: 'anthropic',
    }])).toMatchObject({ category: 'rate_limit', confidence: 'diagnostic' });
  });
  it('classifies nested provider capacity payloads and Error instances through one SDK owner', () => {
    expect(classifyProviderLimitEvidence({
      turn: {
        error: {
          message: 'Selected model is at capacity. Please try a different model.',
          codexErrorInfo: 'other',
        },
      },
    })).toMatchObject({
      category: 'capacity',
      confidence: 'diagnostic',
      quotaScope: 'unknown',
      provenance: { kind: 'stableProviderMessage' },
    });
    expect(classifyProviderLimitEvidence(
      new Error('Selected model is at capacity. Please try a different model.'),
    )).toMatchObject({
      category: 'capacity',
      confidence: 'diagnostic',
      quotaScope: 'unknown',
      provenance: { kind: 'stableProviderMessage' },
    });
    expect(classifyProviderLimitEvidence(
      new Error('The service is currently experiencing high demand. Please try again later.'),
    )).toMatchObject({
      category: 'capacity',
      confidence: 'diagnostic',
      quotaScope: 'unknown',
      provenance: { kind: 'stableProviderMessage' },
    });
    expect(classifyProviderLimitEvidence(
      new Error('Internal Server Error'),
    )).toMatchObject({
      category: 'unknown',
      confidence: 'diagnostic',
    });
  });

  it('preserves structured status and provider-code classifications', () => {
    expect(classifyProviderLimitEvidence({ error: { data: { status: 429 } } })).toEqual({
      category: 'rate_limit',
      confidence: 'high',
      quotaScope: 'unknown',
      provenance: { kind: 'structured', httpStatus: 429 },
    });
    expect(classifyProviderLimitEvidence({ code: 'usage_limit_reached' })).toEqual({
      category: 'usage_limit',
      confidence: 'high',
      quotaScope: 'unknown',
      provenance: { kind: 'structured', providerCode: 'usage_limit_reached' },
    });
    for (const status of [403, 429]) {
      expect(classifyProviderLimitEvidence({ status, error: { code: 'insufficient_quota' } })).toEqual({
        category: 'usage_limit',
        confidence: 'high',
        quotaScope: 'account',
        provenance: { kind: 'structured', providerCode: 'insufficient_quota' },
      });
    }
    for (const [providerCode, category] of [
      ['account_disabled', 'disabled'],
      ['not_entitled', 'plan_invalid'],
      ['invalid_request_error', 'validation_failed'],
    ] as const) {
      expect(classifyProviderLimitEvidence({ code: providerCode })).toEqual({
        category,
        confidence: 'high',
        quotaScope: 'unknown',
        provenance: { kind: 'structured', providerCode },
      });
    }
    expect(classifyProviderLimitEvidence({ message: 'account disabled' })).toMatchObject({
      category: 'disabled',
      confidence: 'diagnostic',
    });
    expect(classifyProviderLimitEvidence({ message: 'quota limit: 100 remaining: 95' })).toMatchObject({
      category: 'unknown',
      confidence: 'diagnostic',
    });
    for (const httpStatus of [500, 501, 502, 503, 504, 524, 529, 599]) {
      expect(classifyProviderLimitEvidence({ status: httpStatus })).toEqual({
        category: 'capacity',
        confidence: 'high',
        quotaScope: 'unknown',
        provenance: { kind: 'structured', httpStatus },
      });
    }
    expect(
      PROVIDER_LIMIT_EVIDENCE_CLASSIFIER_PROJECTION_V1
        .structuredResponseStatuses,
    ).toEqual([
      {
        statuses: [400],
        category: 'validation_failed',
        quotaScope: 'unknown',
      },
      {
        statuses: [401],
        category: 'auth_invalid',
        quotaScope: 'unknown',
      },
      {
        statuses: [402],
        category: 'plan_invalid',
        quotaScope: 'unknown',
      },
      {
        statuses: [429],
        category: 'rate_limit',
        quotaScope: 'unknown',
      },
      {
        range: { min: 500, max: 599 },
        category: 'capacity',
        quotaScope: 'unknown',
      },
    ]);

  });

  it('does not turn broad authentication prose into actionful authentication evidence', () => {
    expect(classifyProviderLimitEvidence({ message: '401 invalid bearer token' })).toEqual({
      category: 'unknown',
      confidence: 'diagnostic',
      quotaScope: 'unknown',
      provenance: { kind: 'stableProviderMessage' },
    });
    expect(classifyProviderLimitEvidence({ code: 'authentication_error' })).toEqual({
      category: 'auth_invalid',
      confidence: 'high',
      quotaScope: 'unknown',
      provenance: { kind: 'structured', providerCode: 'authentication_error' },
    });
  });

  it('does not infer provider capacity from unrelated unavailable metadata', () => {
    expect(classifyProviderLimitEvidence({
      status: 400,
      request: { status: 429 },
    })).toMatchObject({ category: 'validation_failed' });
    expect(classifyProviderLimitEvidence({
      status: 400,
      request: { note: 'Provider unavailable translation key' },
    })).toMatchObject({ category: 'validation_failed' });
    expect(classifyProviderLimitEvidence({ message: 'Provider unavailable' })).toMatchObject({
      category: 'capacity',
    });
  });

  it('reads structured provider codes from the [error, data] evidence pair the ACP boundary passes', () => {
    const error = Object.assign(new Error('Internal error'), { code: -32603 });
    expect(classifyProviderLimitEvidence([error, { code: 'insufficient_quota' }])).toMatchObject({
      category: 'usage_limit', confidence: 'high', provenance: { kind: 'structured', providerCode: 'insufficient_quota' },
    });
  });

  it('lets explicit usage-limit wording beat a bare 429 and rate-limit wording, but never a rate-limit sentence', () => {
    // A 429 whose body says usage limit is an allowance, not a throttle; scope stays unknown, so it never rotates alone.
    expect(classifyProviderLimitEvidence({ status: 429, message: "You've reached your 5-hour usage limit." }))
      .toMatchObject({ category: 'usage_limit', quotaScope: 'unknown' });
    expect(classifyProviderLimitEvidence({ message: 'Rate limit: You have hit your ChatGPT usage limit (plus plan).' }))
      .toMatchObject({ category: 'usage_limit' });
    expect(classifyProviderLimitEvidence({ status: 429, message: 'Rate limit reached for gpt-5 in organization org-x on tokens per min.' }))
      .toMatchObject({ category: 'rate_limit' });
    expect(classifyProviderLimitEvidence({ status: 429, message: 'Too many requests' })).toMatchObject({ category: 'rate_limit' });
  });

  it('reads the code of a standard nested error envelope ahead of the HTTP status', () => {
    expect(classifyProviderLimitEvidence({ status: 429, error: { code: 'insufficient_quota', message: 'balance depleted' } }))
      .toMatchObject({ category: 'usage_limit', confidence: 'high', provenance: { kind: 'structured', providerCode: 'insufficient_quota' } });
    // Anthropic API body: the top-level type is the envelope marker, the nested type is the error.
    expect(classifyProviderLimitEvidence({ status: 529, type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }))
      .toMatchObject({ category: 'capacity', provenance: { kind: 'structured', providerCode: 'overloaded_error' } });
  });

  it('keeps a broad provider type when the specific code is one it does not know, and reads documented specific codes', () => {
    // https://developers.openai.com/api/docs/guides/error-codes
    expect(classifyProviderLimitEvidence({ status: 429, code: 'some_future_quota_code', type: 'insufficient_quota', message: 'balance unavailable' }))
      .toMatchObject({ category: 'usage_limit', quotaScope: 'account' });
    for (const [code, quotaScope] of [
      ['credit_balance_exhausted', 'organization'],
      ['api_key_spend_limit_exceeded', 'unknown'],
      ['organization_usage_limit_exceeded', 'organization'],
      ['organization_spend_limit_exceeded', 'organization'],
      ['project_spend_limit_exceeded', 'project'],
    ] as const) {
      expect(classifyProviderLimitEvidence({ status: 429, error: { code, type: 'insufficient_quota', message: 'x' } }))
        .toMatchObject({ category: 'usage_limit', confidence: 'high', quotaScope });
    }
    // https://openrouter.ai/docs/api_reference/limits.md#handling-402-errors
    for (const [code, category, quotaScope] of [
      ['openrouter_credits', 'usage_limit', 'account'],
      ['openrouter_key_limit', 'usage_limit', 'account'],
      ['openrouter_credits:weight_exceeds_budget', 'unknown', 'unknown'],
      ['openrouter_in_flight_budget:in_flight_budget_exhausted', 'unknown', 'unknown'],
      ['openrouter_free_tier_daily', 'usage_limit', 'account'],
      // Every budget of this refusal belongs to the account that owns the key
      // (https://vercel.com/docs/ai-gateway/observability-and-spend/budgets).
      ['quota_for_entity_exceeded', 'usage_limit', 'account'],
    ] as const) {
      expect(classifyProviderLimitEvidence({ code })).toMatchObject({ category, quotaScope });
    }
    // Kimi platform error reference (https://platform.kimi.ai/docs/api/errors).
    for (const [type, category] of [
      ['exceeded_current_quota_error', 'usage_limit'],
      ['engine_overloaded_error', 'capacity'],
      ['rate_limit_reached_error', 'rate_limit'],
    ] as const) {
      expect(classifyProviderLimitEvidence({ status: 429, error: { type, message: 'x' } }))
        .toMatchObject({ category, confidence: 'high', quotaScope: 'unknown' });
    }
  });

  it('reads the free requests of a day as used up, and the free requests of a minute as a throttle', () => {
    // OpenRouter's answer of 2026-12-24. Agents pass on the body or only its sentence.
    const message = 'Rate limit exceeded: free-models-per-day. Add 5 credits to unlock 1000 free model requests per day';
    for (const answer of [
      { status: 429, error: { code: 429, message, metadata: { limit_source: 'openrouter_free_tier_daily' } } },
      { status: 429, error: { code: 'rate_limit_exceeded', type: 'rate_limit_error', message } },
      { code: -32603, message: `Ran into this error: Rate limit exceeded: ${message}.` },
    ]) {
      expect(classifyProviderLimitEvidence(answer)).toMatchObject({ category: 'usage_limit', quotaScope: 'account' });
    }
    expect(classifyProviderLimitEvidence({ status: 429, error: { code: 429, message: 'Rate limit exceeded: free-models-per-min.' } }))
      .toMatchObject({ category: 'rate_limit', quotaScope: 'unknown' });
  });

  it('does not call a 403 permission or policy refusal an invalid credential', () => {
    expect(classifyProviderLimitEvidence({ status: 403, message: 'permission denied for this model' }))
      .not.toMatchObject({ category: 'auth_invalid' });
    expect(classifyProviderLimitEvidence({ status: 403, message: 'Forbidden' }))
      .not.toMatchObject({ category: 'auth_invalid' });
    expect(classifyProviderLimitEvidence({ status: 403, message: 'The OAuth token has expired' }))
      .toMatchObject({ category: 'auth_invalid' });
    expect(classifyProviderLimitEvidence({ status: 403, message: 'insufficient scope for this token' }))
      .toMatchObject({ category: 'auth_invalid' });
  });

  it('recognizes rate-limited spellings as rate limits', () => {
    for (const message of ['rate limited: retrying in 5s', 'cause: rate_limited', 'Rate-limited by upstream']) {
      expect(classifyProviderLimitEvidence({ message })).toMatchObject({ category: 'rate_limit' });
    }
  });

  // Z.ai: docs.z.ai/api-reference/api-code. Google: gemini-cli packages/core/src/utils/googleQuotaErrors.ts.
  // OpenAI sharing codes: pi packages/ai/src/utils/retry.ts. Anthropic header: Claude Code 2.1.353, its own
  // description of `status: rejected` as hard exhaustion.
  const googleQuota = (...details: readonly unknown[]) => ({ status: 429, error: { error: {
    code: 429, status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota, please check your plan and billing details.', details,
  } } });
  const violations = (...quotaIds: readonly string[]) => ({
    '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: quotaIds.map(quotaId => ({ quotaId })) });
  const errorInfo = (reason: string) => ({ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason });
  const anthropic = (responseHeaders: Readonly<Record<string, string>>) => ({ status: 429,
    error: { type: 'error', error: { type: 'rate_limit_error', message: 'Refused.' } }, data: { data: { responseHeaders } } });
  it.each([
    ...['1113', '1308', '1310', '1316', '1317', '1318', '1319', '1320', '1321'].map(code =>
      [`Z.ai ${code}`, { status: 429, error: { error: { code, message: 'Refused.' } } }, 'usage_limit', 'account'] as const),
    ['Z.ai code sent as a number', { status: 429, error: { code: 1308 } }, 'usage_limit', 'account'],
    ['Z.ai throttle code sent as a number', { status: 429, error: { code: 1302 } }, 'rate_limit', 'unknown'],
    ['Z.ai weekly sentence', { message: 'Weekly/Monthly Limit Exhausted. Your limit will reset at 2026-12-28 10:00:00' }, 'usage_limit', 'unknown'],
    ['Z.ai request rate 1302', { status: 429, error: { error: { code: '1302', message: 'Rate limit reached for requests' } } }, 'rate_limit', 'unknown'],
    ['Z.ai load 1305', { status: 429, error: { error: { code: '1305', message: 'The service may be temporarily overloaded' } } }, 'rate_limit', 'unknown'],
    ['Google day', googleQuota(violations('GenerateRequestsPerDayPerProjectPerModel-FreeTier')), 'usage_limit', 'model'],
    ['Google day beside minute', googleQuota(errorInfo('RATE_LIMIT_EXCEEDED'),
      violations('GenerateRequestsPerMinutePerProjectPerModel-FreeTier', 'GenerateRequestsPerDayPerProjectPerModel-FreeTier')), 'usage_limit', 'model'],
    ['Google minute', googleQuota(violations('GenerateRequestsPerMinutePerProjectPerModel-FreeTier')), 'rate_limit', 'unknown'],
    ['Google QUOTA_EXHAUSTED', googleQuota(errorInfo('QUOTA_EXHAUSTED')), 'usage_limit', 'unknown'],
    ['Google RATE_LIMIT_EXCEEDED', googleQuota(errorInfo('RATE_LIMIT_EXCEEDED')), 'rate_limit', 'unknown'],
    ['shared ChatGPT allowance', { status: 429, error: { code: 'subscription_sharing_usage_limit_exceeded' } }, 'usage_limit', 'unknown'],
    ['shared ChatGPT member allowance', { status: 429, error: { code: 'subscription_sharing_workplace_individual_usage_limit_exceeded' } }, 'usage_limit', 'unknown'],
    ['Claude subscription used up', anthropic({ 'anthropic-ratelimit-unified-status': 'rejected', 'retry-after': '14400' }), 'usage_limit', 'account'],
    ['Claude request rate', anthropic({ 'anthropic-ratelimit-unified-status': 'allowed', 'retry-after': '20' }), 'rate_limit', 'unknown'],
    ['Claude API key', anthropic({ 'retry-after': '20' }), 'rate_limit', 'unknown'],
    ['unconfirmed quota_exceeded', { status: 429, error: { code: 'quota_exceeded' } }, 'rate_limit', 'unknown'],
  ] as const)('tells a used-up allowance from a throttle: %s', (_case, evidence, category, quotaScope) => {
    expect(classifyProviderLimitEvidence(evidence)).toMatchObject({ category, quotaScope });
  });

  it('treats the capped Go allowance as a usage limit, as the upstream classifier does', () => {
    // https://github.com/anomalyco/opencode/blob/dev/packages/core/src/session/to-session-error.ts
    for (const code of ['GoUsageLimitError', 'go_usage_limit']) {
      expect(classifyProviderLimitEvidence({ code })).toMatchObject({ category: 'usage_limit', confidence: 'high' });
    }
  });
});
