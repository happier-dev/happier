import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import type { ConnectedAccountAuthenticationContext, ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { createKimiNativeConnectedAccountRuntime } from './nativeRuntime.js';

const directories: string[] = [];
afterEach(async () => { vi.unstubAllEnvs(); await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
const globalCodeBase = 'https://api.kimi.ai/coding/v1';

it.each([
  { apiBase: globalCodeBase, globalCode: true, oauthHost: null },
  { apiBase: globalCodeBase + '/', globalCode: true, oauthHost: null },
  { apiBase: globalCodeBase, globalCode: true, oauthHost: 'https://auth.kimi.com' },
  { apiBase: globalCodeBase + '/', globalCode: true, oauthHost: 'https://auth.kimi.com' },
  { apiBase: globalCodeBase + '/custom/', globalCode: false, oauthHost: null },
])('uses the selected Node login at $apiBase (OAuth host $oauthHost)', async ({ apiBase, globalCode, oauthHost }) => {
  const home = await mkdtemp(join(tmpdir(), 'kimi-fake-native-')); directories.push(home);
  vi.stubEnv('KIMI_CODE_HOME', home);
  await mkdir(join(home, 'credentials'));
  const config = `default_model = "custom/b"
[providers.personal]
type = "kimi"
base_url = "${apiBase}"
[providers.personal.oauth]
storage = "file"
key = "selected-b"
${oauthHost ? `oauth_host = "${oauthHost}"\n` : ''}[models."custom/b"]
provider = "personal"
model = "b"
max_context_size = 128000
`;
  await writeFile(join(home, 'config.toml'), config);
  const original = JSON.stringify({ access_token: 'fake-b', refresh_token: 'fake-root-b', expires_at: 4102444800 });
  await writeFile(join(home, 'credentials', 'selected-b.json'), original);
  await writeFile(join(home, 'credentials', 'unrelated-a.json'), 'malformed unrelated credentials');
  const values = new Map<string, string>();
  const runtime = createKimiNativeConnectedAccountRuntime();
  const mode = runtime.authentication.modes['native-import'];
  expect(mode).toBeDefined();
  if (!mode || mode.kind !== 'manual') throw new Error('Native import mode missing');
  // OS files and persisted attempt credentials are boundaries; parser and runtime stay real.
  const daemon = new Map<string, string>([['kimi-device-id', 'fake-existing-install']]);
  const context = { invokedAtMs: 1800000000000, signal: new AbortController().signal, services: { storage: { daemon: { async transaction<T>(work: (store: { get(key: string): Promise<string | null>; set(key: string, value: string): Promise<void> }) => Promise<T>) {
    return work({ async get(key) { return daemon.get(key) ?? null; }, async set(key, value) { daemon.set(key, value); } });
  } } } }, attemptCredentials: {
    async get(key: string) { return values.get(key) ?? null; }, async set(key: string, value: string) { values.set(key, value); }, async delete(key: string) { values.delete(key); },
  } } as ConnectedAccountAuthenticationContext;
  expect(await mode.complete({ fields: { source: 'native' } }, context)).toMatchObject({ status: 'connected', credentialKind: 'oauth' });
  expect(values.get('accessToken')).toBe('fake-b');
  expect(values.get('refreshToken')).toBe('fake-root-b');
  expect(values.get('apiBase')).toBe(apiBase);
  expect(values.get('oauthHost')).toBe(oauthHost ?? undefined);
  expect(values.get('deviceId')).toBe('fake-existing-install');
  const requests: string[] = [];
  const http = createPluginHttpFixture({ async request({ url }) {
    requests.push(url);
    const body = url.endsWith('/models') ? { data: [] } : { access_token: 'fake-renewed', expires_in: 3600 };
    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)) };
  } });
  const materializationContext = { ...context, services: { ...context.services, http },
    credentials: { async get(key: string) { return values.get(key) ?? null; } },
  } as unknown as Parameters<ConnectedAccountRuntime['materialize']>[1];
  const request = { kind: 'environment' as const, keys: ['HAPPIER_KIMI_ACCESS_TOKEN', 'KIMI_CODE_BASE_URL'] };
  const expected = { kind: 'environment', env: {
    HAPPIER_KIMI_ACCESS_TOKEN: 'fake-b', KIMI_CODE_BASE_URL: apiBase,
  } };
  expect(await runtime.materialize(request, materializationContext)).toEqual(expected);
  expect(await runtime.materializeNative!(request, materializationContext)).toEqual(expected);
  await expect(runtime.materialize({ kind: 'environment', keys: ['KIMI_API_KEY'] }, materializationContext))
    .rejects.toMatchObject({ code: 'kimi_code_api_key_unavailable' });
  const gateway = { kind: 'httpHeaders', origin: 'https://api.kimi.com', headerNames: ['Authorization'] } as const;
  const deliveries = [
    runtime.materialize(gateway, materializationContext),
    runtime.materializeNative!(gateway, materializationContext),
  ];
  for (const delivery of await Promise.allSettled(deliveries)) {
    if (globalCode) {
      expect.soft(delivery).toMatchObject({ status: 'fulfilled', value: {
        kind: 'httpHeaders', headers: { Authorization: 'Bearer fake-b' }, facts: { apiBase },
      } });
    } else {
      expect(delivery).toMatchObject({ status: 'rejected', reason: new Error('Kimi selected account origin does not match') });
    }
  }

  expect(await runtime.testConnection!(materializationContext)).toEqual({ status: 'ok' });
  const staged = new Map<string, string>();
  expect(await runtime.refresh({ ...materializationContext, operation: { operationId: 'native-import-refresh', configurationRevision: '1' },
    stagedCredentials: {
      async get(key) { return staged.get(key) ?? null; },
      async set(key, value) { staged.set(key, value); },
      async delete(key) { staged.delete(key); },
    },
  })).toMatchObject({ status: 'connected', credentialKind: 'oauth' });
  expect.soft(requests).toEqual([
    `${apiBase.replace(/\/$/u, '')}/models`,
    `${oauthHost ?? (globalCode ? 'https://auth.kimi.ai' : 'https://auth.kimi.com')}/api/oauth/token`,
  ]);
  expect(staged.get('accessToken')).toBe('fake-renewed');
  expect(staged.has('apiBase')).toBe(false);
  expect(await readFile(join(home, 'credentials', 'selected-b.json'), 'utf8')).toBe(original);
  expect(await readFile(join(home, 'config.toml'), 'utf8')).toBe(config);
});
