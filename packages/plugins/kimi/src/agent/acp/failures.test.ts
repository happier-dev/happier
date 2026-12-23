import { describe, expect, it } from 'vitest';

import { decodeKimiWireRecord } from './wireEvents.js';
import { projectKimiTerminalEvidence } from './failures.js';

function usageLimitOf(diagnostic: { details?: unknown } | null | undefined) {
  const usageLimit = (diagnostic?.details as { usageLimit?: { limitCategory?: string; quotaScope?: string } } | undefined)?.usageLimit;
  return usageLimit ? { limitCategory: usageLimit.limitCategory, quotaScope: usageLimit.quotaScope } : null;
}

function requestError(code: string, message: string) {
  return projectKimiTerminalEvidence({ kind: 'request_error', code: -32603, message, data: { code } });
}

// Messages from the Kimi Code error reference (https://www.kimi.com/code/docs/en/kimi-code/error-reference.html).
describe('Kimi terminal request errors', () => {
  it.each([
    ['provider.api_error', "You've reached your 5-hour usage limit. Your quota will reset when the current 5-hour window ends."],
    ['provider.api_error', "You've reached your weekly (7-day) usage limit. Your quota will reset when the current 7-day window ends."],
    ['provider.api_error', "You've reached your monthly usage limit for this billing cycle. Your quota will be refreshed in the next cycle."],
    ['provider.api_error', 'Your credit balance is insufficient. To continue, purchase extra usage or upgrade your plan.'],
    ['provider.api_error', "You've reached the Extra Usage limit set for your account by your organization."],
    // A membership quota retried as a rate limit still says it is a quota.
    ['provider.rate_limit', "You've reached your 5-hour usage limit. Your quota will reset when the current 5-hour window ends."],
  ])('reads the documented account quota message (%s) as an account usage limit', (code, message) => {
    expect(usageLimitOf(requestError(code, message))).toEqual({ limitCategory: 'usage_limit', quotaScope: 'account' });
  });

  it('scopes the organization Extra Usage balance to the organization', () => {
    expect(usageLimitOf(requestError('provider.api_error',
      "Your organization's Extra Usage balance has run out. Please contact your organization admin to add more Extra Usage.")))
      .toEqual({ limitCategory: 'usage_limit', quotaScope: 'organization' });
  });

  it('leaves transient throttling to the host classification', () => {
    expect(requestError('provider.rate_limit', "We're receiving too many requests at the moment.")).toBeNull();
    expect(requestError('provider.rate_limit', "You've reached your concurrent request limit.")).toBeNull();
  });

  // 403s arrive as ACP auth-required (`-32000 Authentication required: <text>`, no data): upstream
  // packages/acp-server/src/events-map.ts answerForTurnEnd + isAuthError. Texts: the Kimi Code error reference and
  // upstream packages/oauth/test/managed-kimi-code.test.ts:730.
  it.each([
    "Authentication required: We're unable to verify your membership benefits at this time. Please ensure your membership is active.",
    'Authentication required: Your current subscription does not have access to this model.',
  ])('reads a 403 membership or plan refusal as a plan failure, not a sign-in to repeat (%s)', (message) => {
    const diagnostic = projectKimiTerminalEvidence({ kind: 'request_error', code: -32000, message, data: null });
    expect(diagnostic?.details).toMatchObject({
      source: 'agent_status_error',
      failureCause: { failureReason: 'plan' },
      usageLimit: { limitCategory: 'plan_invalid', quotaScope: 'account' },
    });
  });

  it('keeps a real sign-in failure an authentication failure', () => {
    expect(projectKimiTerminalEvidence({ kind: 'request_error', code: -32000,
      message: 'Authentication required: The API Key appears to be invalid or may have expired.', data: null })).toBeNull();
  });

  it('applies the same facts to a failed background turn', () => {
    const event = decodeKimiWireRecord({ type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'failed',
      error: { code: 'provider.api_error', message: "You've reached your 5-hour usage limit." } });
    expect(event?.kind === 'turn-end' && event.outcome.kind === 'failed' ? usageLimitOf(event.outcome.diagnostic) : null)
      .toEqual({ limitCategory: 'usage_limit', quotaScope: 'account' });
  });
});
