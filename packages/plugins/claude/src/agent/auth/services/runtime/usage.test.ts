import { describe, expect, it, vi } from 'vitest';

import {
  mapClaudeRateLimitEventToUsageDetails,
  mapClaudeRuntimeRateLimitsToUsageObservation,
  mapClaudeProviderFailureToUsageDetails,
  resolveClaudeRuntimeQuotaWindows,
} from './usage.js';
import { classifyClaudeConnectedServiceRuntimeAuthFailure } from './failure.js';

describe('mapClaudeRuntimeRateLimitsToUsageObservation', () => {
  it.each(['allowed', 'allowed_warning', 'rejected'])('reads every unified SDK window for %s events without mixing fraction and percent units', (status) => {
    const observation = mapClaudeRuntimeRateLimitsToUsageObservation({
      type: 'rate_limit_event', rate_limit_info: { status, rateLimitType: 'five_hour', unifiedWindows: {
        five_hour: { utilization: 1.0234, resetsAt: 1_790_378_400 },
        seven_day: { utilization: 0.2 },
        seven_day_fable: { utilization: 0.612 },
        seven_day_opus: { utilization: 0.4 },
        seven_day_sonnet: { utilization: 0.5 },
        invalid: { utilization: 'unknown' },
      } },
    });
    expect(observation).toMatchObject({ status: 'loaded_data', meters: [
      { meterId: 'five_hour', label: '5-hour', utilizationPct: 100, resetsAtMs: 1_790_378_400_000 },
      { meterId: 'seven_day', label: 'Weekly', utilizationPct: 20 },
      { meterId: 'seven_day_fable', label: 'Weekly (Fable)', utilizationPct: 61.2 },
      { meterId: 'seven_day_opus', label: 'Weekly (Opus)', utilizationPct: 40 },
      { meterId: 'seven_day_sonnet', label: 'Weekly (Sonnet)', utilizationPct: 50 },
    ] });
  });

  it('retains the older single-window SDK event without interpreting statusline percentages as fractions', () => {
    expect(mapClaudeRuntimeRateLimitsToUsageObservation({ type: 'rate_limit_event', rate_limit_info: {
      status: 'allowed', rateLimitType: 'five_hour', utilization: 0.82,
    } })).toMatchObject({ status: 'loaded_data', meters: [{ meterId: 'five_hour', utilizationPct: 82 }] });
    expect(mapClaudeRuntimeRateLimitsToUsageObservation({ rate_limits: { five_hour: { utilization: 0.82 } } }))
      .toMatchObject({ status: 'loaded_data', meters: [{ utilizationPct: 0.82 }] });
  });

  it('distinguishes missing statusline rate limits from loaded-empty rate limits', () => {
    expect(mapClaudeRuntimeRateLimitsToUsageObservation({})).toEqual({ status: 'not_loaded' });
    expect(mapClaudeRuntimeRateLimitsToUsageObservation({ rate_limits: {} })).toEqual({
      status: 'loaded_empty',
      meters: [],
    });
  });

  it('normalizes Claude statusline runtime rate_limits as structured usage evidence', () => {
    const observation = mapClaudeRuntimeRateLimitsToUsageObservation({
      rate_limits: {
        five_hour: { utilization: 81, resets_at: '2026-02-16T00:00:00Z' },
        seven_day: { used_percent: 40, reset_at: 1_768_010_000 },
      },
    });

    expect(observation).toEqual({
      status: 'loaded_data',
      meters: [
        {
          meterId: 'five_hour',
          label: '5-hour',
          utilizationPct: 81,
          resetsAtMs: Date.parse('2026-02-16T00:00:00Z'),
          source: 'runtimeSignal',
        },
        {
          meterId: 'seven_day',
          label: 'Weekly',
          utilizationPct: 40,
          resetsAtMs: 1_768_010_000_000,
          source: 'runtimeSignal',
        },
      ],
    });
  });

  it('normalizes numeric statusline resets at the shared epoch boundary', () => {
    const cases = [
      [1_700_000_000, 1_700_000_000_000],
      [1_700_000_000_000, 1_700_000_000_000],
      [1_000_000_000_000, 1_000_000_000_000],
      ['1700000000', 1_700_000_000_000],
      ['1700000000000', 1_700_000_000_000],
      ['100000000000', 100_000_000_000_000],
      ['1000000000000', 1_000_000_000_000],
    ] as const;

    for (const [resetsAt, expected] of cases) {
      expect(mapClaudeRuntimeRateLimitsToUsageObservation({
        rate_limits: {
          five_hour: { utilization: 81, resets_at: resetsAt },
        },
      })).toEqual({
        status: 'loaded_data',
        meters: [expect.objectContaining({
          meterId: 'five_hour',
          resetsAtMs: expected,
        })],
      });
    }
  });
});

describe('mapClaudeRateLimitEventToUsageDetails', () => {
  it('retains the declared quota and reset on a recorded assistant error without a separate rate-limit event', () => {
    expect(mapClaudeProviderFailureToUsageDetails({
      type: 'assistant', error: 'rate_limit', is_api_error_message: true,
      api_error_status: 429, api_error_type: 'rate_limit_error', api_error: 'usage_limit_reached',
      api_error_params: { rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1_793_444_400 } },
      message: { content: [{ type: 'text', text: "You've hit your 5-hour limit" }] },
    })).toMatchObject({
      limitCategory: 'usage_limit', quotaScope: 'account', providerLimitId: 'five_hour', resetAtMs: 1_793_444_400_000,
    });
  });
  it('retains the declared quota and reset on a recorded assistant error without a separate rate-limit event', () => {
    expect(mapClaudeProviderFailureToUsageDetails({
      type: 'assistant', error: 'rate_limit', is_api_error_message: true,
      api_error_status: 429, api_error_type: 'rate_limit_error', api_error: 'usage_limit_reached',
      api_error_params: { rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1_793_444_400 } },
      message: { content: [{ type: 'text', text: "You've hit your 5-hour limit" }] },
    })).toMatchObject({
      limitCategory: 'usage_limit', quotaScope: 'account', providerLimitId: 'five_hour', resetAtMs: 1_793_444_400_000,
    });
  });
  it.each([-60_000, -10_000, 10_000, 60_000])('uses the structured reset for a midnight refusal with %i ms clock skew', (skewMs) => {
    const resetsAtMs = Date.parse('2026-12-29T08:00:00Z');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(resetsAtMs + skewMs);
    try {
      const error = {
        type: 'assistant', error: 'rate_limit', is_api_error_message: true,
        api_error_status: 429, api_error_type: 'rate_limit_error', api_error: 'usage_limit_reached',
        api_error_params: { rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAtMs } },
        message: { content: [{ type: 'text', text: "You've hit your 5-hour limit · resets 12am (America/Los_Angeles)" }] },
      };
      expect(classifyClaudeConnectedServiceRuntimeAuthFailure({
        serviceId: 'claude-subscription', profileId: 'account-a', groupId: null, error,
      })).toMatchObject({ kind: 'usage_limit', resetsAtMs, retryAfterMs: Math.max(0, -skewMs) });
    } finally {
      clock.mockRestore();
    }
  });

  it('keeps tomorrow for a text-only reset whose local time passed hours ago', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-29T17:00:00Z'));
    try {
      expect(mapClaudeProviderFailureToUsageDetails({
        status: 429, message: "You've hit your 5-hour limit · resets 12am (America/Los_Angeles)",
      })).toMatchObject({ resetAtMs: Date.parse('2026-12-30T08:00:00Z') });
    } finally {
      clock.mockRestore();
    }
  });
  it('recognizes a named allowance in a synthetic provider rejection', () => {
    expect(mapClaudeProviderFailureToUsageDetails({ status: 429, error: 'rate_limit_error', providerLimitId: 'five_hour', utilization: 95 }))
      .toMatchObject({ limitCategory: 'usage_limit', quotaScope: 'account', providerLimitId: 'five_hour', utilization: 95 });
  });
  it('keeps an unnamed rejection unknown to account quota and preserves only its retry delay', () => {
    const details = mapClaudeProviderFailureToUsageDetails({ status: 429, headers: { 'Retry-After': '2' }, utilization: 100 });
    expect(details).toMatchObject({ limitCategory: 'rate_limit', quotaScope: 'unknown', resetAtMs: null, retryAfterMs: 2000, utilization: null });
    expect(details?.providerLimitId).toBeUndefined();
    if (!details) throw new Error('Expected a typed rate-limit failure');
    expect(resolveClaudeRuntimeQuotaWindows(details, []).windows).toEqual([]);
  });
  it.each([
    { apiErrorParams: { rate_limit_info: { resetsAt: 1_793_444_400, rateLimitType: 'seven_day', utilization: 0.95 } } },
    { quotaLimits: { resetsAt: 1_793_444_400, rateLimitType: 'seven_day', utilization: 0.95 } },
  ])('preserves structured usage rejection timing and allowance through classification: %j', (structured) => {
    const error = { type: 'assistant', isApiErrorMessage: true, apiError: 'usage_limit_reached',
      message: { content: [{ type: 'text', text: "You've hit your limit" }] }, ...structured };
    expect(mapClaudeRateLimitEventToUsageDetails(error)).toMatchObject({
      resetAtMs: 1_793_444_400_000, providerLimitId: 'seven_day', limitCategory: 'usage_limit',
    });
    expect(classifyClaudeConnectedServiceRuntimeAuthFailure({
      serviceId: 'claude-subscription', profileId: 'account-a', groupId: 'pool-a', error,
    })).toMatchObject({ kind: 'usage_limit', resetsAtMs: 1_793_444_400_000, providerLimitId: 'seven_day' });
  });
  it('names the used-up Fable limit as its usage window does', () => {
    const rate_limit_info = { status: 'rejected', rateLimitType: 'seven_day_overage_included', utilization: 1, resetsAt: 1_793_444_400 };
    expect(mapClaudeRateLimitEventToUsageDetails({ type: 'rate_limit_event', rate_limit_info })?.providerLimitId).toBe('seven_day_fable');
    expect(mapClaudeRuntimeRateLimitsToUsageObservation({ type: 'rate_limit_event', rate_limit_info }))
      .toMatchObject({ meters: [{ meterId: 'seven_day_fable', label: 'Weekly (Fable)' }] });
    expect(mapClaudeRateLimitEventToUsageDetails({ type: 'rate_limit_event', rate_limit_info: { ...rate_limit_info, resetsAt: undefined,
      unifiedWindows: { seven_day_overage_included: { utilization: 1, resetsAt: 1_793_444_400 } } } })).toMatchObject({ utilization: 100, resetAtMs: 1_793_444_400_000 });
    expect(mapClaudeRateLimitEventToUsageDetails({ type: 'assistant', isApiErrorMessage: true, apiError: 'usage_limit_reached',
      message: { content: [{ type: 'text', text: "You've hit your limit" }] }, apiErrorParams: { rate_limit_info } })?.providerLimitId).toBe('seven_day_fable');
  });
  it('does not fabricate allowance IDs from generic errors, but preserves an explicit allowance', () => {
    const event = { type: 'assistant', isApiErrorMessage: true, error: {
      error_status: 429, type: 'rate_limit_error', message: 'Usage limit reached',
    } };
    expect(mapClaudeRateLimitEventToUsageDetails(event)?.providerLimitId).toBeUndefined();
    expect(mapClaudeRateLimitEventToUsageDetails({ ...event, error: {
      ...event.error, providerLimitId: 'seven_day_opus',
    } })?.providerLimitId).toBe('seven_day_opus');
  });
  it.each([
    ['Context limit reached \u00b7 /compact or /clear to continue', false],
    ["You've hit your context window limit", false],
    ["You've reached your output token limit", false],
    ['Max turns limit reached', false],
    ["You've hit your session limit \u00b7 resets 3pm", true],
    ['Usage limit reached', true],
    ['5-hour limit reached', true],
    ['Monthly token limit reached', true],
  ] as const)('reads only an account allowance as a used-up account: %s', (text, usedUp) => {
    for (const error of [
      { type: 'result', subtype: 'success', is_error: true, result: text, session_id: 'session' },
      { type: 'assistant', isApiErrorMessage: true, error: 'invalid_request', message: { role: 'assistant', content: [{ type: 'text', text }] } },
    ]) expect(mapClaudeProviderFailureToUsageDetails(error)?.limitCategory === 'usage_limit').toBe(usedUp);
  });
  it.each([undefined, 0.95])('uses the matching rejected unified window even with conflicting top-level utilization %s', (utilization) => {
    const event = { type: 'rate_limit_event', rate_limit_info: {
      status: 'rejected', rateLimitType: 'five_hour', utilization, unifiedWindows: {
        five_hour: { utilization: 1, resetsAt: 1_790_378_400 },
        seven_day: { utilization: 0.2, resetsAt: 1_790_378_500 },
      },
    } };
    expect(mapClaudeRateLimitEventToUsageDetails(event)).toMatchObject({
      providerLimitId: 'five_hour', utilization: 100, resetAtMs: 1_790_378_400_000,
    });
    expect(mapClaudeRateLimitEventToUsageDetails({ ...event, rate_limit_info: {
      ...event.rate_limit_info, rateLimitType: 'unknown_window',
    } })).toMatchObject({ providerLimitId: 'unknown_window', utilization: utilization === undefined ? null : 95, resetAtMs: null });
  });

  // @anthropic-ai/claude-agent-sdk@0.3.332 sdk.d.ts:6358-6384 (SDKRateLimitInfo: optional window id,
  // `errorCode: 'credits_required'`, `limitScope` naming a shared budget).
  it('reads a rejected credit requirement as a usage limit even without a window id', () => {
    expect(mapClaudeRateLimitEventToUsageDetails({ type: 'rate_limit_event', rate_limit_info: {
      status: 'rejected', errorCode: 'credits_required',
    } })).toMatchObject({ limitCategory: 'usage_limit', quotaScope: 'unknown' });
  });
  it('does not call a shared budget denial the member account\'s own limit', () => {
    expect(mapClaudeRateLimitEventToUsageDetails({ type: 'rate_limit_event', rate_limit_info: {
      status: 'rejected', rateLimitType: 'overage', limitScope: 'group_pool',
    } })).toMatchObject({ limitCategory: 'usage_limit', quotaScope: 'unknown', providerLimitId: 'overage' });
  });

  // anthropic-sdk-typescript@554d74b2 src/core/error-classes.ts:295-296, resources/shared.ts:204-221:
  // these 429s carry `error.details.error_code` and are organization spend caps, not throttles.
  it.each(['enforced_spend_limit_reached', 'contract_spend_limit_reached'])('reads the %s spend cap as an organization usage limit', (code) => {
    expect(mapClaudeProviderFailureToUsageDetails({ status: 429, error: { type: 'error', error: {
      type: 'rate_limit_error', message: 'Request blocked', details: { error_code: code },
    } } })).toMatchObject({ limitCategory: 'usage_limit', quotaScope: 'organization' });
  });

  it('maps synthetic Claude assistant API-error rate-limit records that report 429 via error_status', () => {
    expect(mapClaudeRateLimitEventToUsageDetails({
      type: 'assistant',
      uuid: 'api-error-assistant-1',
      isApiErrorMessage: true,
      error: {
        type: 'api_error',
        message: 'Connection error.',
        error_status: 429,
        reset_at: '2026-05-17T12:00:00.000Z',
      },
    })).toMatchObject({
      v: 1,
      resetAtMs: Date.parse('2026-05-17T12:00:00.000Z'),
      retryAfterMs: null,
      quotaScope: 'unknown',
      recoverability: 'wait',
    });
  });
});
