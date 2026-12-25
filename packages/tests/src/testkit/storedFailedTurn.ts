import { randomUUID } from 'node:crypto';
import { fetchJson } from './http';
import { waitForSessionActive } from './providers/scenarios/sessionRuntime';
import { fetchSessionV2 } from './sessions';
import { waitFor } from './timing';

/** The daemon continues a Session only after its Home holds the turn that failed, as in a real Session. */
export async function storeFailedTurn(
  fixture: Readonly<{ serverBaseUrl: string; auth: Readonly<{ token: string }> }>,
  sessionId: string,
  provider: 'codex' | 'claude',
): Promise<void> {
  // Only a running Session can fail a turn.
  await waitForSessionActive({ baseUrl: fixture.serverBaseUrl, token: fixture.auth.token, sessionId, timeoutMs: 60_000 });
  const turnId = `turn-${randomUUID()}`;
  const occurredAt = Date.now();
  const base = { v: 1, sessionId, turnId, provider };
  const issue = {
    v: 1, scope: 'primary_session', status: 'failed', code: 'provider_usage_limit', source: 'usage_limit', provider, occurredAt,
    sanitizedPreview: 'Provider usage limit reached.',
    usageLimit: { v: 1, resetAtMs: occurredAt + 60_000, retryAfterMs: 60_000, quotaScope: 'account', recoverability: 'switch_account',
      providerLimitId: 'primary', planType: 'pro', utilization: 100, action: { kind: 'settings' } },
  };
  for (const step of [{ action: 'begin', observedAt: occurredAt }, { action: 'fail', observedAt: occurredAt + 1, issue }]) {
    const response = await fetchJson(`${fixture.serverBaseUrl}/v1/sessions/${sessionId}/turns/mutations`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${fixture.auth.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...base, ...step, mutationId: `mutation-${randomUUID()}` }),
      timeoutMs: 20_000,
    });
    if (response.status !== 200) throw new Error(`Could not store the failed turn (${step.action}, status=${response.status})`);
  }
  await waitFor(async () => (await fetchSessionV2(fixture.serverBaseUrl, fixture.auth.token, sessionId)).latestTurnStatus === 'failed',
    { timeoutMs: 20_000, context: 'the failed turn is stored' });
}
