import { describe, expect, it, vi } from 'vitest';
import type {
  ConnectedAccountCredentialStore,
  ConnectedAccountMutationContext,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { createClaudeSubscriptionConnectedAccountRuntime } from './claudeSubscriptionRuntime.js';

function delayedStore(delayMs: number, initial: Record<string, string> = {}) {
  const values = new Map<string, string>(Object.entries(initial));
  let inFlightGet = 0;
  let maxInFlightGet = 0;
  let inFlightWrite = 0;
  let maxInFlightWrite = 0;
  const store: ConnectedAccountCredentialStore = {
    async get(key) {
      inFlightGet += 1;
      maxInFlightGet = Math.max(maxInFlightGet, inFlightGet);
      await new Promise((r) => setTimeout(r, delayMs));
      inFlightGet -= 1;
      return values.get(key) ?? null;
    },
    async set(key, value) {
      inFlightWrite += 1;
      maxInFlightWrite = Math.max(maxInFlightWrite, inFlightWrite);
      await new Promise((r) => setTimeout(r, delayMs));
      inFlightWrite -= 1;
      values.set(key, value);
    },
    async delete(key) {
      inFlightWrite += 1;
      maxInFlightWrite = Math.max(maxInFlightWrite, inFlightWrite);
      await new Promise((r) => setTimeout(r, delayMs));
      inFlightWrite -= 1;
      values.delete(key);
    },
  };
  return { values, store, getStats: () => ({ maxInFlightGet, maxInFlightWrite }) };
}

describe('Claude subscription connected account credential concurrency cost contract (W73)', () => {
  it('reads fallback credentials and writes refreshed token fields concurrently', async () => {
    const runtime = createClaudeSubscriptionConnectedAccountRuntime();
    const creds = delayedStore(15, {
      refreshToken: 'ref-1',
      providerAccountId: 'acct-1',
      providerEmail: 'a@example.com',
      scopes: JSON.stringify(['user:inference', 'user:profile']),
    });
    const staged = delayedStore(15);

    const context = {
      accountId: 'acc-1',
      credentials: creds.store,
      stagedCredentials: staged.store,
      configuration: {
        target: { kind: 'service', service: { pluginId: 'happier.claude', localId: 'claude' }, modeId: 'oauth' },
        values: {},
      },
      services: {
        http: {
          request: vi.fn(async (req: { url: string }) => ({
            status: 200,
            finalUrl: req.url,
            headers: {},
            body: new TextEncoder().encode(JSON.stringify({
              access_token: 'acc-new',
              refresh_token: 'ref-new',
              expires_in: 3600,
              scope: 'user:inference user:profile',
              account: { uuid: 'acct-1', email_address: 'a@example.com' },
              organization: { uuid: 'org-1' },
            })),
          })),
        },
      },
      signal: new AbortController().signal,
    } as unknown as ConnectedAccountMutationContext;

    const result = await runtime.refresh(context);
    expect(result.status).toBe('connected');
    expect(creds.getStats().maxInFlightGet).toBeGreaterThanOrEqual(3);
    expect(staged.getStats().maxInFlightWrite).toBeGreaterThanOrEqual(6);
  });
});
