import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { resetHttpConditionalCacheForTests } from '@/sync/api/httpConditionalCache';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';

const runtime = vi.hoisted(() => ({
  serverFetch: vi.fn(),
}));

vi.mock('@/sync/http/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/sync/http/client')>();
  return {
    ...original,
    serverFetch: (path: string, ...args: Parameters<typeof original.serverFetch> extends [unknown, ...infer Rest] ? Rest : never) => (
      path === '/v1/account/encryption/currentness' || path.startsWith('/v1/account/plugin-settings/')
        ? runtime.serverFetch(path, ...args)
        : original.serverFetch(path, ...args)
    ),
  };
});

installDisconnectedServerSocketBoundary();
const { scopedPluginSettingsStorageAdapterForTests: adapter } = await import(
  '@/sync/domains/plugins/settings/scopedPluginSettingsRuntime'
);

function readHeader(headers: HeadersInit | undefined, name: string): string | null {
  if (!headers) return null;
  if (headers instanceof Headers) return headers.get(name);
  if (Array.isArray(headers)) {
    const found = headers.find(([k]) => k.toLowerCase() === name.toLowerCase());
    return found ? found[1] : null;
  }
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return String(v);
  }
  return null;
}

describe('W88 Pass 6 Plugin Account Settings Wire ETag/304 + Coalescing Cost Contract', () => {
  afterEach(() => {
    vi.clearAllMocks();
    resetHttpConditionalCacheForTests();
  });

  it('W88-WIRE-02: scopedPluginSettingsRuntime sends If-None-Match (0-byte 304), coalesces 6 concurrent GETs to 1, and invalidates on write', async () => {
    let revision = 1;
    let payloadValues: Record<string, unknown> = { endpoint: 'https://endpoint.test', pad: 'x'.repeat(2048) };
    let etag = '"w88-plugin-settings-v1"';
    let pluginGetCalls = 0;
    let totalBodyBytes = 0;
    let notModifiedHits = 0;
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve; });

    runtime.serverFetch.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === '/v1/account/encryption/currentness') {
        return Response.json(createPlainAccountEncryptionCurrentnessFixture());
      }
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        revision += 1;
        payloadValues = body.content.v.values;
        etag = `"w88-plugin-settings-v${revision}"`;
        return Response.json({ status: 'updated', revision });
      }
      pluginGetCalls += 1;
      if (pluginGetCalls === 1) {
        await gate;
      }
      if (readHeader(init?.headers, 'If-None-Match') === etag) {
        notModifiedHits += 1;
        return new Response(null, { status: 304, headers: { etag } });
      }
      const raw = JSON.stringify({
        status: 'present',
        revision,
        content: { t: 'plain', v: { v: 1, values: payloadValues } },
      });
      totalBodyBytes += raw.length;
      return new Response(raw, {
        status: 200,
        headers: { 'content-type': 'application/json', etag },
      });
    });

    const token = createAccountTokenForTests('account-w88');
    const connection = await restoreServerAccountForTest({
      serverUrl: 'https://plugin-wire-w88.test',
      serverIdentityId: 'srv_plugin_wire_w88',
      accountId: 'account-w88',
      credentials: { token },
      request: async (url) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        return null;
      },
    });
    onTestFinished(async () => {
      await connection.dispose();
    });

    const settings = {
      pluginId: 'acme.wire',
      scope: { kind: 'account' },
      target: { kind: 'account', serverIdentityId: 'srv_plugin_wire_w88' },
      fields: [{ key: 'endpoint', redacted: false }],
    } as const;

    const concurrent = Promise.all(Array.from({ length: 6 }, () => adapter.read(settings)));
    await new Promise((r) => setTimeout(r, 15));
    releaseFirst();
    const results = await concurrent;
    expect(pluginGetCalls).toBe(1);
    expect(results[0]).toMatchObject({ status: 'ready', snapshot: { values: { endpoint: 'https://endpoint.test' } } });

    const coldBytes = totalBodyBytes;
    for (let i = 0; i < 5; i++) {
      const r = await adapter.read(settings);
      expect(r).toMatchObject({ status: 'ready', snapshot: { values: { endpoint: 'https://endpoint.test' } } });
    }
    expect(notModifiedHits).toBe(5);
    expect(totalBodyBytes).toBe(coldBytes);

    const writeRes = await adapter.write({
      ...settings,
      fieldId: 'endpoint',
      mutation: { kind: 'set', value: 'https://updated.test' },
      expectedRevision: { kind: 'account', value: 1 },
      isCurrent: () => true,
    });
    expect(writeRes).toMatchObject({ status: 'ready' });
    const afterWrite = await adapter.read(settings);
    expect(afterWrite).toMatchObject({ status: 'ready', snapshot: { values: { endpoint: 'https://updated.test' } } });
  });
});
