import { describe, expect, it } from 'vitest';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';

import { activate } from '../../activate.js';
import { PLUGIN_MANIFEST } from '../../manifest.js';

type QuotaContext = Parameters<NonNullable<ConnectedAccountRuntime['quota']>>[0];

async function readQuota(http: QuotaContext['services']['http']) {
  const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
  try {
    const runtime = kit.registration('connectedAccountDescriptors', 'opencode-go');
    if (!runtime?.quota) throw new Error('OpenCode Go quota is not available from its own Connected Account');
    const context = {
      signal: new AbortController().signal,
      invokedAtMs: Date.parse('2026-12-09T12:00:00Z'),
      credentials: { async get(key: string) { return key === 'token' ? 'fixture-go-key' : null; } },
      services: { http },
      // The unexercised host services stay absent at the credential and HTTP boundary.
    } as QuotaContext;
    return await runtime.quota(context);
  } finally {
    await kit.dispose();
  }
}

describe('OpenCode Go quota', () => {
  it('projects the three vendor allowance windows with the selected credential', async () => {
    const url = 'https://opencode.ai/inference/go/v1/usage';
    const resets = ['2026-12-09T15:00:00Z', '2026-12-14T00:00:00Z', '2027-01-01T00:00:00Z'];
    const usage = {
      rolling: { status: 'ok', percent: 30, resetsAt: resets[0] },
      weekly: { status: 'rate-limited', percent: 100, resetsAt: resets[1] },
      monthly: { status: 'ok', percent: 50, resetsAt: resets[2] },
    };
    const http = createPluginHttpFixture({ async request(input) {
      expect(input).toMatchObject({ url, method: 'GET', headers: { Authorization: 'Bearer fixture-go-key' }, redirect: 'error' });
      return { status: 200, finalUrl: url, headers: {}, body: new TextEncoder().encode(JSON.stringify({ usage })) };
    } });
    const result = await readQuota(http);
    expect(result.limits).toMatchObject(Object.entries(usage).map(([id, window]) => ({
      id, utilizationPct: window.percent, resetsAtMs: Date.parse(window.resetsAt!),
      isExhausted: window.status === 'rate-limited',
    })));
    expect(result.limits.find(limit => limit.id === 'rolling')).toMatchObject({ windowDurationMs: 18_000_000 });
  });

  it('preserves a subscription refusal without classifying the key as invalid or exposing the body', async () => {
    const http = createPluginHttpFixture({ async request(input) {
      return { status: 403, finalUrl: input.url, headers: {}, body: new TextEncoder().encode(JSON.stringify({
        type: 'error', error: { type: 'EntitlementError', message: 'fixture-go-key' },
      })) };
    } });
    const result = await readQuota(http).catch((error: unknown) => error);
    expect(result).toMatchObject({ quotaFetchErrorCode: 'network', status: 403, providerCode: 'opencode_go_subscription_required' });
    expect(String(result)).not.toContain('fixture-go-key');
  });
});
