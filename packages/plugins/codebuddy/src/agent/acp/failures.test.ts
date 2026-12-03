import { describe, expect, it } from 'vitest';

import { projectCodeBuddyTerminalEvidence } from './failures.js';

type Details = { source?: string; usageLimit?: { limitCategory?: string; quotaScope?: string; resetAtMs?: number | null } };
const detailsOf = (diagnostic: { details?: unknown } | null) => diagnostic?.details as Details | undefined;

// Shapes from @tencent-ai/codebuddy-code 2.187.0 dist/codebuddy.js classifyErrorAsRequestError: -32003
// `Quota exceeded: <details>` with data {details, statusCode, code, quotaExceed?, category: 'quota'} for both an
// exhausted quota and an overloaded model.
function quotaError(code: number, quotaExceed?: Record<string, unknown>) {
  return { kind: 'request_error' as const, code: -32003, message: 'Quota exceeded: limit reached',
    data: { details: 'limit reached', statusCode: 429, code, category: 'quota', ...(quotaExceed ? { quotaExceed } : {}) } };
}

describe('CodeBuddy terminal evidence', () => {
  it.each([
    [14001, 'account'], [14012, 'account'], [14018, 'account'],
    [14014, 'organization'], [14022, 'organization'], [14023, 'organization'],
    [14024, 'model'],
  ])('reads business code %i as a usage limit scoped to the %s', (code, quotaScope) => {
    expect(detailsOf(projectCodeBuddyTerminalEvidence(quotaError(code), { connectedAccount: false }))).toMatchObject({
      source: 'usage_limit', usageLimit: { limitCategory: 'usage_limit', quotaScope },
    });
  });

  it('reads an overloaded model or request throttle as a rate limit, not as quota', () => {
    for (const code of [6001, 6004, 6008, 14003]) {
      expect(detailsOf(projectCodeBuddyTerminalEvidence(quotaError(code), { connectedAccount: false }))?.usageLimit)
        .toMatchObject({ limitCategory: 'rate_limit', quotaScope: 'unknown' });
    }
  });

  it('takes the scope from the quota subject and the reset from an unambiguous cycle end', () => {
    const diagnostic = projectCodeBuddyTerminalEvidence(quotaError(14001, {
      subject: 'department', consumed: 10, limit: 10, cycleStart: '2026-11-01T00:00:00Z', cycleEnd: '2026-12-01T00:00:00Z',
    }), { connectedAccount: false });
    expect(detailsOf(diagnostic)?.usageLimit).toMatchObject({
      quotaScope: 'organization', resetAtMs: Date.parse('2026-12-01T00:00:00Z'),
    });
    // A date without a zone could be any time zone: no reset is invented.
    expect(detailsOf(projectCodeBuddyTerminalEvidence(quotaError(14001, { subject: 'member', cycleEnd: '2026-12-01 00:00:00' }),
      { connectedAccount: false }))?.usageLimit).toMatchObject({ quotaScope: 'account', resetAtMs: null });
  });

  it('never names the selected provider key for CodeBuddy\'s own quota', () => {
    expect(detailsOf(projectCodeBuddyTerminalEvidence(quotaError(14001), { connectedAccount: true }))?.usageLimit)
      .toMatchObject({ limitCategory: 'usage_limit', quotaScope: 'unknown' });
  });

  it('reads the same error serialized into a refused prompt response', () => {
    const errorMessage = JSON.stringify({ code: -32003, message: 'Quota exceeded: model pool', data: { code: 14024, category: 'quota' } });
    expect(detailsOf(projectCodeBuddyTerminalEvidence({ kind: 'prompt_response', stopReason: 'refusal',
      meta: { 'codebuddy.ai/errorMessage': errorMessage } }, { connectedAccount: false }))?.usageLimit)
      .toMatchObject({ limitCategory: 'usage_limit', quotaScope: 'model' });
    expect(projectCodeBuddyTerminalEvidence({ kind: 'prompt_response', stopReason: 'refusal',
      meta: { 'codebuddy.ai/errorMessage': 'queue closed' } }, { connectedAccount: false })).toBeNull();
    expect(projectCodeBuddyTerminalEvidence({ kind: 'prompt_response', stopReason: 'end_turn', meta: null },
      { connectedAccount: false })).toBeNull();
  });

  it.each([
    { rawCode: -32000, category: 'auth', code: 'provider_endpoint_auth_required', source: 'auth_error', phase: 'authentication' },
    { rawCode: -32001, category: 'network', code: 'codebuddy_network_error', source: 'stream_error', phase: 'turn' },
    { rawCode: -32001, category: 'empty_model_response', code: 'codebuddy_empty_model_response', source: 'agent_status_error', phase: 'turn' },
  ] as const)('projects $rawCode with $category without retaining the native payload', ({ rawCode, category, code, source, phase }) => {
    const diagnostic = projectCodeBuddyTerminalEvidence({
      kind: 'request_error', code: rawCode, message: 'contains a private endpoint',
      data: { category, details: 'contains a private endpoint' },
    }, { connectedAccount: false });
    expect(diagnostic).toMatchObject({
      code, details: { source, failureCause: { code, phase, providerErrorCode: rawCode } },
    });
    expect(JSON.stringify(diagnostic)).not.toContain('private endpoint');
  });

  it('leaves other errors to the host', () => {
    expect(projectCodeBuddyTerminalEvidence({ kind: 'request_error', code: -32003, message: 'Quota exceeded: 429 Too Many Requests',
      data: { statusCode: 429, category: 'quota' } }, { connectedAccount: true })).toBeNull();
    expect(projectCodeBuddyTerminalEvidence({ kind: 'request_error', code: -32000, message: 'Session writer occupied',
      data: { reason: 'writer_occupied' } }, { connectedAccount: false })).toBeNull();
  });
});
