import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import type { ManagedConnectionState } from '@happier-dev/connection-supervisor';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse, QualifiedConnectedAccountPurposeBindingsV1Schema } from '@happier-dev/protocol';
import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { connectedAccountCatalogCipherKindV1, sealConnectedAccountCatalogContentV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';

import { resolveSessionSpawnConnectedServicesDefaultsPayload, agentSupportsSpawnConnectedServicesDefaults } from '@/session/services/spawnConnectedServicesDefaults';
import { resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn } from '@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';

import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { Credentials, StoredCredentials, TokenOnlyCredentials } from '@/persistence';
import * as persistence from '@/persistence';
import { deriveSettingsSecretsReadKeysForCredentials } from '@/settings/secrets/settingsSecretsKey';

import {
  bootstrapAccountSettingsContext,
  resetAccountSettingsRefreshBackoff,
  AccountSettingsV2RequestError,
  resetInMemoryAccountSettingsContextForTests,
  type AccountSettingsContext,
} from './bootstrapAccountSettingsContext';
import { beginActivePromptLibraryCatalogRefresh, getActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshotLifetimeToken, setActiveAccountSettingsSnapshot } from './activeAccountSettingsSnapshot';
import { createAccountSettingsScopeKey } from './accountSettingsScopeKey';
import { resolveAccountSettingsCachePath, writeAccountSettingsCacheAtomic } from './accountSettingsCache';
import { createDeferred } from '@/testkit/async/deferred';
import released from '@/testkit/releasedContinuityFixture.json';
import { runAddedHostedSession, sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { __resetApplyAccountSettingsToProcessEnvStateForTests } from '@/settings/applyAccountSettingsToProcessEnv';
import { resolveSpawnChildEnvironment } from '@/daemon/spawn/resolveSpawnChildEnvironment';
import { buildSpawnChildProcessEnv } from '@/daemon/spawn/buildSpawnChildProcessEnv';
import { parseExplicitSpawnEnvKeysFromProcessEnv } from '@/daemon/spawn/spawnExplicitEnvKeysMarker';

function createCredentialsStub(): Credentials {
  return {
    token: 't',
    encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
  };
}

function createCredentialsStubWithToken(token: string): Credentials {
  return {
    ...createCredentialsStub(),
    token,
  };
}

function createTokenOnlyCredentialsStub(token = 'token-only'): TokenOnlyCredentials {
  return {
    token,
    encryption: null,
  };
}

function mutableConfigurationForTest(): {
  activeServerDir: string;
  serverUrl: string;
  apiServerUrl: string;
  publicServerUrl: string;
  webappUrl: string;
  clientEncryptionRequirement: 'follow_account' | 'require_e2ee';
} {
  return configuration as unknown as {
    activeServerDir: string;
  serverUrl: string;
    apiServerUrl: string;
    publicServerUrl: string;
    webappUrl: string;
    clientEncryptionRequirement: 'follow_account' | 'require_e2ee';
  };
}

describe('bootstrapAccountSettingsContext', () => {
  const originalActiveServerDir = configuration.activeServerDir;
  const originalServerUrl = configuration.serverUrl;
  const originalApiServerUrl = configuration.apiServerUrl;
  const originalPublicServerUrl = configuration.publicServerUrl;
  const originalWebappUrl = configuration.webappUrl;
  const originalClientEncryptionRequirement = configuration.clientEncryptionRequirement;

  beforeEach(() => {
    resetInMemoryAccountSettingsContextForTests();
  });

  it('keeps a hosted Session waiting for its admitted Settings version across Home reconnect', async () => {
    let state: ManagedConnectionState = { phase: 'online', reason: null, attempt: 0, nextRetryAt: null,
      lastConnectedAt: 1, lastDisconnectedAt: null, lastErrorMessage: null };
    const listeners = new Set<(value: ManagedConnectionState) => void>();
    const controller = new AbortController();
    const disconnected = Promise.withResolvers<void>();
    const fetchFromServer = vi.fn(async () => ({ settingsContent: { t: 'plain' as const, v: { themePreference: 'dark' } }, settingsVersion: 4 }));
    fetchFromServer.mockImplementationOnce(async () => {
      state = { ...state, phase: 'offline', reason: 'transport_disconnect', lastDisconnectedAt: 2 };
      for (const listener of listeners) listener(state);
      disconnected.resolve();
      throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    });
    const input = { credentials: createTokenOnlyCredentialsStub('startup-outage'), publication: 'invocation' as const,
      minSettingsVersion: 4, refresh: 'force' as const, honorAccountSettingsModeEnv: false,
      expectedAccountEncryptionMode: 'plain' as const, signal: controller.signal,
      homeConnection: { read: () => state, subscribe(listener: (value: ManagedConnectionState) => void) {
        listeners.add(listener);
        listener(state);
        return () => { listeners.delete(listener); };
      } },
      deps: { resolveCachePath: () => '/tmp/startup-settings-outage.cache', readCache: async () => null,
        writeCache: async () => {}, fetchFromServer } };
    const starting = bootstrapAccountSettingsContext(input);
    try {
      await Promise.race([disconnected.promise, starting.then(() => { throw new Error('The required Settings read never started'); })]);
      state = { ...state, phase: 'online', reason: null, lastConnectedAt: 3 };
      for (const listener of listeners) listener(state);
      await expect(starting).resolves.toMatchObject({ source: 'network', settingsVersion: 4, settings: { themePreference: 'dark' } });
      expect(fetchFromServer).toHaveBeenCalledTimes(2);
    } finally { controller.abort(); }
  });

  it.each([{ error: 'server_restarting' }, 'Service Unavailable'])('retries a short Settings HTTP 503 during hosted Session startup (%j)', async data => {
    const get = vi.spyOn(axios, 'get')
      .mockResolvedValueOnce({ status: 503, headers: {}, data })
      .mockResolvedValueOnce({ status: 200, headers: {}, data: { version: 4, content: {
        t: 'plain', v: { themePreference: 'dark' },
      } } });
    const controller = new AbortController();
    const state = { phase: 'online', lastConnectedAt: 1 } as const;
    try {
      await expect(bootstrapAccountSettingsContext({
        credentials: createTokenOnlyCredentialsStub('startup-settings-restart'), publication: 'invocation',
        minSettingsVersion: 4, refresh: 'force', honorAccountSettingsModeEnv: false,
        expectedAccountEncryptionMode: 'plain', signal: controller.signal,
        homeConnection: { read: () => state, subscribe(listener) { listener(state); return () => {}; } },
        deps: { resolveCachePath: () => '/tmp/startup-settings-restart.cache', readCache: async () => null, writeCache: async () => {} },
      })).resolves.toMatchObject({ source: 'network', settingsVersion: 4, settings: { themePreference: 'dark' } });
      expect(get).toHaveBeenCalledTimes(2);
    } finally { controller.abort(); get.mockRestore(); }
  });

  it('keeps a named Settings HTTP 503 refusal for its requester', async () => {
    const get = vi.spyOn(axios, 'get').mockResolvedValue({
      status: 503, headers: {}, data: { error: 'settings_unavailable' },
    });
    const controller = new AbortController();
    const state = { phase: 'online', lastConnectedAt: 1 } as const;
    try {
      await expect(bootstrapAccountSettingsContext({
        credentials: createTokenOnlyCredentialsStub('startup-settings-refusal'), publication: 'invocation',
        minSettingsVersion: 4, refresh: 'force', honorAccountSettingsModeEnv: false,
        expectedAccountEncryptionMode: 'plain', signal: controller.signal,
        homeConnection: { read: () => state, subscribe(listener) { listener(state); return () => {}; } },
        deps: { resolveCachePath: () => '/tmp/startup-settings-refusal.cache', readCache: async () => null },
      })).rejects.toMatchObject({ status: 503, code: 'settings_unavailable' });
      expect(get).toHaveBeenCalledOnce();
    } finally { controller.abort(); }
  });

  it('uses each hosted Session bootstrap mode instead of the host mode', async () => {
    vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'never');
    const fetchFromServer = vi.fn(async () => ({ settingsContent: { t: 'plain' as const, v: { themePreference: 'dark' } }, settingsVersion: 1 }));
    const observe = (mode: 'auto' | 'never') => runAddedHostedSession({
      environment: { NODE_ENV: 'test', HAPPIER_ACCOUNT_SETTINGS_MODE: mode }, workingDirectory: `/session/${mode}`, end() {},
    }, async () => {
      await Promise.resolve();
      return bootstrapAccountSettingsContext({ credentials: createTokenOnlyCredentialsStub(), publication: 'invocation',
        refresh: 'force', deps: { resolveCachePath: () => '/tmp/hosted-settings-mode.cache',
          readCache: async () => null, writeCache: async () => {}, fetchFromServer } });
    });
    try {
      const [automatic, disabled] = await Promise.all([observe('auto'), observe('never')]);
      expect(automatic.source).toBe('network');
      expect(automatic.settings.themePreference).toBe('dark');
      expect(disabled.source).toBe('none');
      expect(fetchFromServer).toHaveBeenCalledTimes(1);
    } finally { vi.unstubAllEnvs(); }
  });

  it('uses each hosted Session cache freshness policy', async () => {
    vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'auto');
    vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_TTL_MS', '0');
    const credentials = createCredentialsStub();
    const settingsContent = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings',
      material: { type: 'legacy', secret: new Uint8Array(32).fill(1) }, payload: {},
      randomBytes: length => new Uint8Array(length).fill(1) }) };
    const observe = (ttlMs: number) => runAddedHostedSession({ environment: {
      NODE_ENV: 'test', HAPPIER_ACCOUNT_SETTINGS_MODE: 'auto', HAPPIER_ACCOUNT_SETTINGS_TTL_MS: String(ttlMs),
    }, workingDirectory: `/session/ttl-${ttlMs}`, end() {} }, async () => {
      await Promise.resolve();
      return bootstrapAccountSettingsContext({ credentials, publication: 'invocation', expectedAccountEncryptionMode: 'e2ee', nowMs: 2_000,
        deps: { resolveCachePath: () => '/tmp/hosted-settings-ttl.cache',
          readCache: async () => ({ version: 2 as const, cachedAt: 1_000, settingsContent, settingsVersion: 1 }),
          writeCache: async () => {}, fetchFromServer: async () => ({ settingsContent, settingsVersion: 1 }) } });
    });
    try {
      const [fresh, stale] = await Promise.all([observe(5_000), observe(100)]);
      expect(fresh.source).toBe('cache');
      expect(stale.source).toBe('network');
    } finally { vi.unstubAllEnvs(); }
  });

  it('projects refreshed Account defaults into each hosted Session while preserving explicit overrides and host defaults', async () => {
    const keys = ['HAPPIER_SCM_INCLUDE_CO_AUTHORED_BY', 'HAPPIER_BACKEND_CLI_SOURCE_PREFERENCES_JSON'] as const;
    const previous = keys.map(key => [key, process.env[key]] as const);
    for (const key of keys) delete process.env[key];
    __resetApplyAccountSettingsToProcessEnvStateForTests();
    Object.assign(mutableConfigurationForTest(), { clientEncryptionRequirement: 'follow_account' });
    const credentials = createTokenOnlyCredentialsStub();
    const target = 'agent:happier.agent.codex/codex';
    const rawSettings = (enabled: boolean) => ({ scmIncludeCoAuthoredBy: enabled,
      actionsSettingsV1: { v: 1, actions: { 'review.start': { enabled, disabledSurfaces: [], disabledPlacements: [] } } },
      backendCliSourcePreferenceByTargetKey: { [target]: enabled ? 'managed-first' : 'system-first' } });
    let settingsVersion = 1;
    let settings: Record<string, unknown> = rawSettings(true);
    // Persistent cache and server reads are system boundaries; publication and projection stay real.
    const fetchFromServer = vi.fn(async () => ({
      settingsContent: { t: 'plain' as const, v: settings }, settingsVersion,
    }));
    const bootstrap = () => bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force',
      honorAccountSettingsModeEnv: false, deps: { resolveCachePath: () => '/tmp/hosted-account-settings.cache',
        readCache: async () => null, writeCache: async () => {}, fetchFromServer } });
    const readProjection = () => keys.map(key => sessionProcessEnvironment()[key]);
    const expectedProjection = (context: AccountSettingsContext) => [
      context.settings.scmIncludeCoAuthoredBy ? '1' : '0',
      JSON.stringify(context.settings.backendCliSourcePreferenceByTargetKey),
    ];
    const defaultsEnvironment = { ...process.env };
    const explicitValues = ['0', JSON.stringify(rawSettings(false).backendCliSourcePreferenceByTargetKey)];
    const explicitEnvironment = { ...process.env, ...Object.fromEntries(keys.map((key, index) => [key, explicitValues[index]])) };
    try {
      await runAddedHostedSession({ environment: defaultsEnvironment, workingDirectory: '/session/defaults', end() {} }, async () => {
        const first = await bootstrap();
        expect(readProjection()).toEqual(expectedProjection(first));
        expect(getActiveAccountSettingsSnapshot()?.settings.actionsSettingsV1).toEqual(first.settings.actionsSettingsV1);
        await runAddedHostedSession({ environment: explicitEnvironment, workingDirectory: '/session/explicit', end() {} }, async () => {
          await bootstrap();
          expect(readProjection()).toEqual(explicitValues);
        });
        settingsVersion = 2;
        settings = rawSettings(false);
        const refreshed = await bootstrap();
        expect(readProjection()).toEqual(expectedProjection(refreshed));
        settingsVersion = 3;
        settings = {};
        await bootstrap();
        expect(readProjection()).toEqual([undefined, undefined]);
      });
      expect(keys.map(key => explicitEnvironment[key])).toEqual(explicitValues);
      expect(keys.map(key => process.env[key])).toEqual([undefined, undefined]);
      settingsVersion = 4;
      settings = rawSettings(true);
      const host = await bootstrap();
      expect(keys.map(key => process.env[key])).toEqual(expectedProjection(host));
      const capturedHostValues = keys.map(key => process.env[key]);
      const prepareChild = async (explicit: boolean, unsetScm = false) => {
        const resolved = await resolveSpawnChildEnvironment({ options: { directory: '.' },
          profileEnvironmentVariables: explicit
            ? Object.fromEntries(keys.flatMap(key => typeof process.env[key] === 'string' ? [[key, process.env[key]]] : [])) : {},
          ...(unsetScm ? { providerEnvironmentOverlay: [{ source: 'provider' as const, name: keys[0], value: null }] } : {}),
          processEnv: process.env, daemonSpawnHooks: null, connectedServiceAuth: null,
          logDebug() {}, logInfo() {}, logWarn() {},
        });
        if (!resolved.ok) throw new Error(`Spawn environment refused: ${resolved.errorMessage}`);
        return buildSpawnChildProcessEnv({ processEnv: process.env, extraEnv: resolved.extraEnvForChild,
          unsetEnvKeys: resolved.unsetEnvKeys });
      };
      const inheritedChild = await prepareChild(false);
      const authoredChild = await prepareChild(true);
      const authoredUnsetChild = await prepareChild(true, true);
      // The daemon launches a separate host process: only the admitted environment
      // crosses that boundary, never this process's projection bookkeeping.
      __resetApplyAccountSettingsToProcessEnvStateForTests();
      settingsVersion = 5;
      settings = rawSettings(false);
      await runAddedHostedSession({ environment: inheritedChild, workingDirectory: '/session/inherited', end() {} }, async () => {
        const inherited = await bootstrap();
        expect(readProjection()).toEqual(expectedProjection(inherited));
        await runAddedHostedSession({ environment: authoredChild, workingDirectory: '/session/authored', end() {} }, async () => {
          await bootstrap();
          expect(readProjection()).toEqual(capturedHostValues);
        });
        await runAddedHostedSession({ environment: authoredUnsetChild, workingDirectory: '/session/unset', end() {} }, async () => {
          await bootstrap();
          expect(readProjection()).toEqual([undefined, ...capturedHostValues.slice(1)]);
        });
        settingsVersion = 6;
        settings = rawSettings(true);
        const refreshed = await bootstrap();
        expect(readProjection()).toEqual(expectedProjection(refreshed));
      });
      expect(keys.map(key => process.env[key])).toEqual(capturedHostValues);
      // A shell value in the fresh host remains deliberate, even when it equals
      // an earlier Account default from the daemon process.
      process.env[keys[0]] = '1';
      const shellBackendPreference = JSON.stringify(rawSettings(true).backendCliSourcePreferenceByTargetKey);
      process.env[keys[1]] = shellBackendPreference;
      settingsVersion = 7;
      settings = rawSettings(false);
      await bootstrap();
      const shellOverrideChild = await prepareChild(false);
      expect(parseExplicitSpawnEnvKeysFromProcessEnv(shellOverrideChild)).toContain(keys[1]);
      settingsVersion = 8;
      await runAddedHostedSession({ environment: shellOverrideChild, workingDirectory: '/session/shell', end() {} }, async () => {
        const refreshed = await bootstrap();
        expect(sessionProcessEnvironment()[keys[0]]).toBe('1');
        expect(sessionProcessEnvironment()[keys[1]]).toBe(shellBackendPreference);
        expect(getActiveAccountSettingsSnapshot()?.settings.actionsSettingsV1).toEqual(refreshed.settings.actionsSettingsV1);
      });
      // One admitted forced bootstrap performs one server read, with no Session fan-out.
      expect(fetchFromServer).toHaveBeenCalledTimes(11);
    } finally {
      __resetApplyAccountSettingsToProcessEnvStateForTests();
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('shares requester reads across different version floors but checks each publication and cancellation independently', async () => {
    Object.assign(mutableConfigurationForTest(), { clientEncryptionRequirement: 'follow_account' });
    const response = createDeferred<{ status: number; data: { version: number; content: { t: 'plain'; v: object } } }>();
    const get = vi.spyOn(axios, 'get').mockImplementation(() => response.promise);
    const logs = vi.spyOn(logger, 'infoFile');
    const cancelled = new AbortController();
    let current = true;
    const options = { credentials: createTokenOnlyCredentialsStub(), refresh: 'force' as const,
      publication: 'invocation' as const, allowCacheFallback: false,
      deps: { resolveCachePath: () => '/tmp/happier-requester-shared', readCache: async () => null } };
    const outcomes = Promise.allSettled([
      bootstrapAccountSettingsContext({ ...options, signal: cancelled.signal }),
      bootstrapAccountSettingsContext({ ...options, minSettingsVersion: 2 }),
      bootstrapAccountSettingsContext({ ...options, minSettingsVersion: 3 }),
      bootstrapAccountSettingsContext({ ...options, shouldCommit: () => current }),
    ]);
    await expect.poll(() => logs.mock.calls.filter(([label, fact]) => label === '[accountSettings] Bootstrap phase'
      && fact && typeof fact === 'object' && 'phase' in fact && fact.phase === 'cache_read'
      && 'status' in fact && fact.status === 'completed').length).toBe(4);
    cancelled.abort();
    current = false;
    response.resolve({ status: 200, data: { version: 2, content: { t: 'plain', v: {} } } });
    const results = await outcomes;
    expect(get).toHaveBeenCalledTimes(1);
    expect(results[0]).toMatchObject({ status: 'rejected', reason: { name: 'AbortError' } });
    expect(results[1]).toMatchObject({ status: 'fulfilled', value: { source: 'network', settingsVersion: 2 } });
    expect(results[2]).toMatchObject({ status: 'rejected', reason: { code: 'ACCOUNT_SETTINGS_STALE' } });
    expect(results[3]).toMatchObject({ status: 'rejected', reason: { code: 'ACCOUNT_SETTINGS_SOURCE_STALE' } });
    expect(getActiveAccountSettingsSnapshot()).toBeNull();
  });

  it('isolates requester Homes and discards cancelled or failed flights before a later read', async () => {
    Object.assign(mutableConfigurationForTest(), { clientEncryptionRequirement: 'follow_account' });
    const held = createDeferred<{ status: number; data: { version: number; content: null } }>();
    const get = vi.spyOn(axios, 'get').mockImplementation(() => held.promise);
    const options = { credentials: createTokenOnlyCredentialsStub(), refresh: 'force' as const,
      publication: 'invocation' as const, allowCacheFallback: false,
      deps: { resolveCachePath: () => '/tmp/happier-requester-home', readCache: async () => null } };
    const cancelled = new AbortController();
    const first = runWithServerHttpBaseUrl('http://home-a.test', () => bootstrapAccountSettingsContext({ ...options, signal: cancelled.signal }))
      .catch((error: unknown) => error);
    await expect.poll(() => get.mock.calls.length).toBe(1);
    const other = runWithServerHttpBaseUrl('http://home-b.test', () => bootstrapAccountSettingsContext(options));
    await expect.poll(() => get.mock.calls.length).toBe(2);
    cancelled.abort();
    await expect(first).resolves.toMatchObject({ name: 'AbortError' });
    const replacement = runWithServerHttpBaseUrl('http://home-a.test', () => bootstrapAccountSettingsContext(options));
    await expect.poll(() => get.mock.calls.length).toBe(3);
    held.resolve({ status: 200, data: { version: 1, content: null } });
    await Promise.all([other, replacement]);
    get.mockRejectedValueOnce(new Error('unavailable'));
    await expect(runWithServerHttpBaseUrl('http://home-a.test', () => bootstrapAccountSettingsContext(options)))
      .rejects.toThrow('unavailable');
    get.mockResolvedValue({ status: 200, data: { version: 2, content: null } });
    await expect(runWithServerHttpBaseUrl('http://home-a.test', () => bootstrapAccountSettingsContext(options)))
      .resolves.toMatchObject({ settingsVersion: 2 });
    expect(get).toHaveBeenCalledTimes(5);
    expect(getActiveAccountSettingsSnapshot()).toBeNull();
  });

  it('retains the stored notification choices through the CLI Settings reader', async () => {
    const { version, stored, ciphertext, keyByte } = released.settings;
    const credentials: Credentials = {
      token: 'synthetic-settings',
      encryption: { type: 'dataKey', machineKey: new Uint8Array(32).fill(keyByte), publicKey: new Uint8Array(32).fill(1) },
    };
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      expect(url).toBe('https://continuity-settings.test/v2/account/settings');
      return { status: 200, data: { version, content: { t: 'encrypted', c: ciphertext } } };
    });

    const context = await runWithServerHttpBaseUrl('https://continuity-settings.test', () =>
      bootstrapAccountSettingsContext({
        credentials, mode: 'blocking', refresh: 'force', publication: 'invocation',
        expectedAccountEncryptionMode: 'e2ee',
        deps: { readCache: async () => null, writeCache: async () => {} },
      }));
    expect(context).toMatchObject({
      source: 'network', settingsVersion: version, rawSettings: stored,
      settings: { notificationsSettingsV1: stored.notificationsSettingsV1 },
    });
  });

  it.each(['plain', 'e2ee'] as const)('parses unchanged %s refresh content once while retaining fresh reads and changed-content admission', async mode => {
    Object.assign(mutableConfigurationForTest(), { clientEncryptionRequirement: 'follow_account' });
    const credentials = mode === 'plain' ? createTokenOnlyCredentialsStub() : createCredentialsStub();
    const contents = [
      { schemaVersion: 2, themePreference: 'dark' },
      { schemaVersion: 2, themePreference: 'dark' },
      { schemaVersion: 2, themePreference: 'light' },
    ];
    let revision = 0;
    const get = vi.spyOn(axios, 'get').mockImplementation(async () => {
      const raw = contents[revision++]!;
      const content = mode === 'plain' ? { t: 'plain' as const, v: raw }
        : { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings',
          material: { type: 'legacy', secret: new Uint8Array(32).fill(1) }, payload: raw,
          randomBytes: length => new Uint8Array(length).fill(revision) }) };
      return { status: 200, data: { version: revision, content } };
    });
    // Transparent instrumentation: the canonical parser and decryptor execute unchanged.
    const parses = vi.spyOn(AccountSettingsSchema, 'parse');
    const options = { credentials, refresh: 'force' as const,
      deps: { resolveCachePath: () => '/tmp/happier-settings-parse-reuse', readCache: async () => null,
        writeCache: async () => {}, applySideEffects: () => {} } };
    const first = await bootstrapAccountSettingsContext(options);
    expect(parses).toHaveBeenCalledTimes(1);
    const same = await bootstrapAccountSettingsContext(options);
    expect(get).toHaveBeenCalledTimes(2);
    expect(parses).toHaveBeenCalledTimes(1);
    expect(same.settings).toBe(first.settings);
    const changed = await bootstrapAccountSettingsContext(options);
    expect(get).toHaveBeenCalledTimes(3);
    expect(parses).toHaveBeenCalledTimes(2);
    expect(changed.settings.themePreference).toBe('light');
    expect(changed.settings).not.toBe(first.settings);
  });

  it('identifies a failed network refresh without recording Account content or the transport error', async () => {
    const logs = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const failure = new Error('private-transport-content');
    vi.spyOn(axios, 'get').mockRejectedValue(failure);
    await expect(bootstrapAccountSettingsContext({ credentials: createTokenOnlyCredentialsStub(),
      refresh: 'force', minSettingsVersion: 1,
      deps: { resolveCachePath: () => '/tmp/happier-settings-phase', readCache: async () => null },
    })).rejects.toBe(failure);
    expect(logs.mock.calls).toContainEqual(['[accountSettings] Bootstrap phase', expect.objectContaining({
      phase: 'network_read', status: 'failed', durationMs: expect.any(Number),
    })]);
    expect(JSON.stringify(logs.mock.calls)).not.toContain('private-transport-content');
  });

  it('renews freshness after an unchanged authoritative refresh without republishing Settings', async () => {
    Object.assign(mutableConfigurationForTest(), { clientEncryptionRequirement: 'follow_account' });
    const credentials = createTokenOnlyCredentialsStub();
    // HTTP, persistent cache and process-environment writes are system boundaries.
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200,
      data: { version: 1, content: { t: 'plain', v: {} } } });
    const options = { credentials, ttlMs: 1_000,
      deps: { resolveCachePath: () => '/tmp/happier-settings-freshness', readCache: async () => null,
        writeCache: async () => {}, applySideEffects: () => {} } };
    const initial = await bootstrapAccountSettingsContext({ ...options, nowMs: 1_000 });
    const snapshot = getActiveAccountSettingsSnapshot();
    const refreshed = await bootstrapAccountSettingsContext({ ...options, nowMs: 2_000 });
    expect(getActiveAccountSettingsSnapshot()).toBe(snapshot);
    if (!snapshot?.scopeKey) throw new Error('Expected the published Account scope');
    beginActivePromptLibraryCatalogRefresh({ scopeKey: snapshot.scopeKey,
      lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken() });
    const catalogSnapshot = getActiveAccountSettingsSnapshot();
    await bootstrapAccountSettingsContext({ ...options, nowMs: 2_100 });
    const warm = await bootstrapAccountSettingsContext({ ...options, nowMs: 2_200 });
    expect(get).toHaveBeenCalledTimes(2);
    expect(warm.promptLibraryCatalog).toEqual({ status: 'loading' });
    expect(refreshed.settings).toBe(initial.settings);
    expect(getActiveAccountSettingsSnapshot()).toBe(catalogSnapshot);
    // The same existing TTL still expires; force and revision demands bypass freshness.
    await bootstrapAccountSettingsContext({ ...options, nowMs: 3_000 });
    expect(get).toHaveBeenCalledTimes(3);
    await bootstrapAccountSettingsContext({ ...options, nowMs: 3_001, refresh: 'force' });
    expect(get).toHaveBeenCalledTimes(4);
    await expect(bootstrapAccountSettingsContext({ ...options, nowMs: 3_002,
      minSettingsVersion: 2 })).rejects.toMatchObject({ code: 'ACCOUNT_SETTINGS_STALE' });
    get.mockRejectedValue(new Error('Settings service unavailable'));
    await bootstrapAccountSettingsContext({ ...options, nowMs: 4_001 });
    // A failed refresh backs off; the next ordinary read inside that window serves the cache.
    await bootstrapAccountSettingsContext({ ...options, nowMs: 4_100 });
    expect(get).toHaveBeenCalledTimes(6);
    expect(getActiveAccountSettingsSnapshot()).toBe(catalogSnapshot);
  });

  it.each(['fast', 'blocking'] as const)('starts from encrypted disk Settings with Home offline in %s mode', async mode => {
    const failure = new Error('Settings Home unavailable');
    const get = vi.spyOn(axios, 'get').mockRejectedValue(failure);
    const dir = await mkdtemp(join(tmpdir(), 'account-settings-offline-cache-'));
    const path = join(dir, 'account.settings.cache.json');
    try {
      await writeAccountSettingsCacheAtomic(path, {
        version: 2, cachedAt: 1_000_000, settingsVersion: 7,
        settingsContent: { t: 'encrypted', c: sealSettings({ themePreference: 'light' }) },
      });
      const options = { credentials: createCredentialsStub(), mode, refresh: 'force' as const,
        nowMs: 1_000_000, deps: { resolveCachePath: () => path } };
      if (mode === 'blocking') {
        await expect(bootstrapAccountSettingsContext({ ...options, refresh: 'auto', allowCacheFallback: false })).rejects.toBe(failure);
        get.mockClear();
      }
      const result = await bootstrapAccountSettingsContext(options);
      expect(result).toMatchObject({ source: 'cache', settingsVersion: 7, settings: { themePreference: 'light' } });
      if (mode === 'fast') await expect(result.whenRefreshed).resolves.toMatchObject({ source: 'cache', settingsVersion: 7 });
      expect(get.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/v2/account/settings']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('makes no Home requests on a fresh encrypted disk cache fast start', async () => {
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
      switch (new URL(url).pathname) {
        case '/v1/account/encryption':
          return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
        case '/v2/account/settings':
          return { status: 200, data: { version: 8, content: {
            t: 'encrypted', c: sealSettings({ themePreference: 'dark' }),
          } } };
        default:
          throw new Error('Unexpected Home request');
      }
    });
    const dir = await mkdtemp(join(tmpdir(), 'account-settings-fast-cache-'));
    const path = join(dir, 'account.settings.cache.json');
    try {
      await writeAccountSettingsCacheAtomic(path, {
        version: 2, cachedAt: 1_000_000, settingsVersion: 7,
        settingsContent: { t: 'encrypted', c: sealSettings({ themePreference: 'light' }) },
      });
      const options = { credentials: createCredentialsStub(), mode: 'fast' as const,
        nowMs: 1_000_000, ttlMs: 60_000, deps: { resolveCachePath: () => path } };
      await expect(bootstrapAccountSettingsContext(options)).resolves.toMatchObject({
        source: 'cache', settingsVersion: 7, settings: { themePreference: 'light' }, whenRefreshed: null,
      });
      expect(get).toHaveBeenCalledTimes(0);
      await expect(bootstrapAccountSettingsContext({ ...options, mode: 'blocking', refresh: 'force' })).resolves.toMatchObject({
        source: 'network', settingsVersion: 8, settings: { themePreference: 'dark' },
      });
      expect(get.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/v2/account/settings']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('revalidates expired encrypted disk Settings once across ordinary invocations', async () => {
    const settingsContent = { t: 'encrypted' as const, c: sealSettings({ themePreference: 'dark' }) };
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { version: 7, content: settingsContent } });
    const dir = await mkdtemp(join(tmpdir(), 'account-settings-invocation-cache-'));
    const path = join(dir, 'account.settings.cache.json');
    try {
      await writeAccountSettingsCacheAtomic(path, { version: 2, cachedAt: 1_000, settingsVersion: 7, settingsContent });
      const options = { credentials: createCredentialsStub(), publication: 'invocation' as const,
        expectedAccountEncryptionMode: 'e2ee' as const, ttlMs: 100, deps: { resolveCachePath: () => path } };
      const incumbent = getActiveAccountSettingsSnapshot();
      await expect(bootstrapAccountSettingsContext({ ...options, nowMs: 2_000 })).resolves.toMatchObject({
        source: 'network', settingsVersion: 7, settings: { themePreference: 'dark' },
      });
      await expect(bootstrapAccountSettingsContext({ ...options, nowMs: 2_001 })).resolves.toMatchObject({
        source: 'cache', settingsVersion: 7, settings: { themePreference: 'dark' },
      });
      expect(get.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/v2/account/settings']);
      expect(getActiveAccountSettingsSnapshot()).toBe(incumbent);
      get.mockResolvedValueOnce({ status: 200, data: { version: 8,
        content: { t: 'encrypted', c: sealSettings({ themePreference: 'light' }) } } });
      await expect(runWithServerHttpBaseUrl('https://other-home.example', () =>
        bootstrapAccountSettingsContext({ ...options, nowMs: 2_002 }))).resolves.toMatchObject({
        source: 'network', settingsVersion: 8, settings: { themePreference: 'light' },
      });
      expect(get.mock.calls[1]?.[0]).toBe('https://other-home.example/v2/account/settings');
      await expect(bootstrapAccountSettingsContext({ ...options, nowMs: 2_003 })).resolves.toMatchObject({
        source: 'cache', settingsVersion: 7, settings: { themePreference: 'dark' },
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each([{ mode: 'plain' as const, custodian: true }, { mode: 'e2ee' as const, custodian: true },
    { mode: 'plain' as const, custodian: false }])('loads invocation-bound requester $mode policy without replacing custodian state or process defaults (custodian=$custodian)', async ({ mode, custodian }) => {
    const alice = { source: 'network' as const, settings: accountSettingsParse({}), settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: 'alice' };
    if (custodian) setActiveAccountSettingsSnapshot(alice);
    const applySideEffects = vi.fn();
    const writeCache = vi.fn(async () => {});
    const credentials = mode === 'plain' ? createTokenOnlyCredentialsStub('bob') : createCredentialsStubWithToken('bob');
    const raw = { actionsSettingsV1: {} };
    const content = mode === 'plain' ? { t: 'plain' as const, v: raw }
      : { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings',
        material: { type: 'legacy', secret: new Uint8Array(32).fill(1) }, payload: raw,
        randomBytes: length => new Uint8Array(length).fill(7) }) };
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { content, version: 9 } });
    const bob = await runWithServerHttpBaseUrl('https://requester-home.example', () => bootstrapAccountSettingsContext({ credentials,
      publication: 'invocation', mode: 'blocking', refresh: 'force', honorAccountSettingsModeEnv: false,
      deps: {
        // Persistent cache, HTTP, and process environment are genuine boundaries.
        resolveCachePath: () => '/tmp/happier-requester-bob-policy', readCache: async () => null,
        writeCache, applySideEffects,
      },
    }));
    expect(bob.settingsVersion).toBe(9);
    expect(bob.rawSettings).toEqual(raw);
    expect(bob.scopeKey).toBe(createAccountSettingsScopeKey({ cachePath: '/tmp/happier-requester-bob-policy', token: credentials.token }));
    expect(getActiveAccountSettingsSnapshot()).toBe(custodian ? alice : null);
    expect(writeCache).not.toHaveBeenCalled();
    expect(applySideEffects).not.toHaveBeenCalled();
    expect(get.mock.calls[0]?.[0]).toBe('https://requester-home.example/v2/account/settings');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Object.assign(mutableConfigurationForTest(), {
      activeServerDir: originalActiveServerDir,
      serverUrl: originalServerUrl,
      apiServerUrl: originalApiServerUrl,
      publicServerUrl: originalPublicServerUrl,
      webappUrl: originalWebappUrl,
      clientEncryptionRequirement: originalClientEncryptionRequirement,
    });
  });

  const codexScope = resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn({
    agentId: 'codex', contributions: readCurrentContributionRegistry(),
  })?.authorizedPurposes.find((scope) => scope.serviceRefs[0]?.localId === 'openai-codex');
  const sealSettings = (raw: unknown, kind: Parameters<typeof sealAccountScopedBlobCiphertext>[0]['kind'] = 'account_settings') => sealAccountScopedBlobCiphertext({
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
    kind, material: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    payload: raw, randomBytes: length => new Uint8Array(length).fill(7),
  });
  const resolveOmittedSelection = (credentials: StoredCredentials = createCredentialsStub()) => resolveSessionSpawnConnectedServicesDefaultsPayload({
    agentId: 'codex', credentials,
  });
  const validQualifiedDefaults = () => {
    if (!codexScope || !agentSupportsSpawnConnectedServicesDefaults('codex')) {
      throw new Error('The real bundled Codex purpose must be available for the composed defaults test');
    }
    return { connectedAccountPurposeBindingsV1: QualifiedConnectedAccountPurposeBindingsV1Schema.parse({ v: 1, bindings: [{
      purpose: codexScope.purpose, target: { kind: 'account', account: {
        service: codexScope.serviceRefs[0], accountId: 'saved-codex',
      } },
    }] }) };
  };

  it.each([{ withCache: false, encrypted: false }, { withCache: true, encrypted: true },
    { withCache: false, encrypted: true }])('refuses malformed fetched defaults for omitted qualified selection (cache=$withCache, encrypted=$encrypted)', async ({ withCache, encrypted }) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-qualified-default-bootstrap-'));
    Object.assign(mutableConfigurationForTest(), { activeServerDir: directory, clientEncryptionRequirement: 'follow_account' });
    try {
      const credentials = encrypted ? createCredentialsStub() : createTokenOnlyCredentialsStub();
      vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
      if (withCache) await writeAccountSettingsCacheAtomic(resolveAccountSettingsCachePath(credentials), {
        version: 2, cachedAt: 0, settingsVersion: 1,
        settingsContent: { t: 'encrypted', c: sealSettings(validQualifiedDefaults()) },
      });
      // HTTP and persistent storage are genuine boundaries; the qualified catalog/default owner and bootstrap are real.
      // Defaults live in their own row since f54f5ef3d46; Settings no longer carries them.
      const malformed = { key: 'purposes', value: { v: 1, bindings: 'broken' } };
      const mode = encrypted ? 'e2ee' : 'plain';
      const crypto = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
        material: { type: 'legacy', secret: new Uint8Array(32).fill(1) } });
      vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
          mode, version: 1, signingKeyFingerprint: null, updatedAt: 1,
          contentKeyFingerprint: encrypted
            ? convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(crypto.contentPublicKeyFingerprint)
            : null,
        } };
        if (path === '/v1/account/entity-rows/connected-accounts/purposes') return {
          status: 200, data: { status: 'present', revision: 1, content: encrypted
            ? { t: 'encrypted', c: sealSettings(malformed, connectedAccountCatalogCipherKindV1('purposes')) } : { t: 'plain', v: malformed } },
        };
        if (path === '/v2/account/settings') return { status: 200, data: {
          version: 2, content: encrypted ? { t: 'encrypted', c: sealSettings({}) } : { t: 'plain', v: {} },
        } };
        if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
        throw new Error(`Unexpected defaults Home read: ${path}`);
      });
      const mutate = vi.spyOn(axios, 'post').mockRejectedValue(new Error('Unexpected purpose row activation'));
      await expect(resolveOmittedSelection(credentials)).rejects.toMatchObject({
        code: 'connected_services_default_unavailable',
        details: { reason: 'connected_account_purpose_catalog_unavailable', catalogReason: 'invalid-stored-content' },
      });
      expect(mutate).not.toHaveBeenCalled();
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it.each(['network', 'cache'] as const)('keeps valid omitted qualified defaults from %s', async (source) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-qualified-default-bootstrap-'));
    Object.assign(mutableConfigurationForTest(), { activeServerDir: directory, clientEncryptionRequirement: 'follow_account' });
    try {
      const valid = validQualifiedDefaults();
      const credentials = createCredentialsStub();
      vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
      const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(1) };
      const crypto = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material });
      const purposeContent = sealConnectedAccountCatalogContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), mode: 'e2ee', material,
        record: { key: 'purposes', value: valid.connectedAccountPurposeBindingsV1 } });
      if (source === 'cache') {
        await writeAccountSettingsCacheAtomic(resolveAccountSettingsCachePath(createCredentialsStub()), {
          version: 2, cachedAt: 0, settingsVersion: 1,
          settingsContent: { t: 'encrypted', c: sealSettings({}) },
        });
      }
      // Settings and its independent purpose row share real admission/crypto;
      // only Home HTTP and the stored bearer are substituted.
      vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
          mode: 'e2ee', version: 1, signingKeyFingerprint: null,
          contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(crypto.contentPublicKeyFingerprint), updatedAt: 1,
        } };
        if (path === '/v1/account/entity-rows/connected-accounts/purposes') return {
          status: 200, data: { status: 'present', revision: 1, content: purposeContent },
        };
        if (path === '/v2/account/settings') {
          if (source === 'cache') throw new Error('offline');
          return { status: 200, data: { version: 2, content: { t: 'encrypted', c: sealSettings({}) } } };
        }
        if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
        throw new Error(`Unexpected defaults Home read: ${path}`);
      });
      await expect(resolveOmittedSelection()).resolves.toMatchObject({
        connectedServices: { v: 2, bindingsByServiceId: {
          'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'saved-codex' },
        } },
      });
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it('rejects plaintext settings before publishing when the environment requires E2EE', async () => {
    Object.assign(mutableConfigurationForTest(), { clientEncryptionRequirement: 'require_e2ee' });
    await expect(bootstrapAccountSettingsContext({
      credentials: createTokenOnlyCredentialsStub(),
      mode: 'blocking',
      refresh: 'force',
      nowMs: 1_000_000,
      ttlMs: 60_000,
      deps: {
        resolveCachePath: () => '/tmp/server/account.settings.cache.json',
        readCache: async () => null,
        decryptCiphertext: async () => null,
        fetchFromServer: async () => ({
          settingsContent: { t: 'plain', v: {} },
          settingsVersion: 12,
        } as any),
        writeCache: async () => {},
        applySideEffects: () => {},
      },
    })).rejects.toMatchObject({ code: 'CLIENT_E2EE_REQUIRED' });
  });

  it('rejects plaintext settings that carry a synced E2EE requirement', async () => {
    await expect(bootstrapAccountSettingsContext({
      credentials: createTokenOnlyCredentialsStub(),
      mode: 'blocking',
      refresh: 'force',
      nowMs: 1_000_000,
      ttlMs: 60_000,
      deps: {
        resolveCachePath: () => '/tmp/server/account.settings.cache.json',
        readCache: async () => null,
        decryptCiphertext: async () => null,
        fetchFromServer: async () => ({
          settingsContent: { t: 'plain', v: { clientEncryptionRequirementV1: 'require_e2ee' } },
          settingsVersion: 12,
        } as any),
        writeCache: async () => {},
        applySideEffects: () => {},
      },
    })).rejects.toMatchObject({ code: 'CLIENT_E2EE_REQUIRED' });
  });

  it('does not reuse in-memory settings across servers (different cache paths)', async () => {
    const nowMs = 1_000_000;
    const res1 = await bootstrapAccountSettingsContext({
      credentials: createCredentialsStub(),
      mode: 'blocking',
      expectedAccountEncryptionMode: 'e2ee',
      refresh: 'auto',
      nowMs,
      ttlMs: 60_000,
      deps: {
        resolveCachePath: () => '/tmp/server-a/account.settings.cache.json',
        readCache: async (_path) => ({
          version: 1,
          cachedAt: nowMs - 1_000,
          settingsCiphertext: 'cipher-a',
          settingsVersion: 101,
        }),
        decryptCiphertext: async () => ({ notificationsSettingsV1: { v: 1, pushEnabled: true, ready: true, permissionRequest: true } }),
        fetchFromServer: async () => ({ settingsCiphertext: null, settingsVersion: 999 }),
        writeCache: async () => {},
        applySideEffects: () => {},
      },
    });
    expect(res1.settingsVersion).toBe(101);

    const res2 = await bootstrapAccountSettingsContext({
      credentials: createCredentialsStub(),
      mode: 'blocking',
      expectedAccountEncryptionMode: 'e2ee',
      refresh: 'auto',
      nowMs: nowMs + 1_000,
      ttlMs: 60_000,
      deps: {
        resolveCachePath: () => '/tmp/server-b/account.settings.cache.json',
        readCache: async (_path) => ({
          version: 1,
          cachedAt: nowMs - 1_000,
          settingsCiphertext: 'cipher-b',
          settingsVersion: 202,
        }),
        decryptCiphertext: async () => ({ notificationsSettingsV1: { v: 1, pushEnabled: true, ready: true, permissionRequest: true } }),
        fetchFromServer: async () => ({ settingsCiphertext: null, settingsVersion: 999 }),
        writeCache: async () => {},
        applySideEffects: () => {},
      },
    });

    expect(res2.settingsVersion).toBe(202);
  });

  it('does not reuse in-memory settings across accounts on the same server', async () => {
    const nowMs = 1_000_000;
    const cachePath = '/tmp/server/account.settings.cache.json';

    const res1 = await bootstrapAccountSettingsContext({
      credentials: { ...createCredentialsStub(), token: 'token-a' },
      mode: 'blocking',
      expectedAccountEncryptionMode: 'e2ee',
      refresh: 'auto',
      nowMs,
      ttlMs: 60_000,
      deps: {
        resolveCachePath: () => cachePath,
        readCache: async () => ({
          version: 1,
          cachedAt: nowMs - 1_000,
          settingsCiphertext: 'cipher-a',
          settingsVersion: 101,
        }),
        decryptCiphertext: async () => ({ notificationsSettingsV1: { v: 1, pushEnabled: true, ready: true, permissionRequest: true } }),
        fetchFromServer: async () => ({ settingsCiphertext: null, settingsVersion: 999 }),
        writeCache: async () => {},
        applySideEffects: () => {},
      },
    });
    expect(res1.settingsVersion).toBe(101);

    const res2 = await bootstrapAccountSettingsContext({
      credentials: { ...createCredentialsStub(), token: 'token-b' },
      mode: 'blocking',
      expectedAccountEncryptionMode: 'e2ee',
      refresh: 'auto',
      nowMs: nowMs + 1_000,
      ttlMs: 60_000,
      deps: {
        resolveCachePath: () => cachePath,
        readCache: async () => ({
          version: 1,
          cachedAt: nowMs - 1_000,
          settingsCiphertext: 'cipher-b',
          settingsVersion: 202,
        }),
        decryptCiphertext: async () => ({ notificationsSettingsV1: { v: 1, pushEnabled: true, ready: true, permissionRequest: true } }),
        fetchFromServer: async () => ({ settingsCiphertext: null, settingsVersion: 999 }),
        writeCache: async () => {},
        applySideEffects: () => {},
      },
    });

    expect(res2.settingsVersion).toBe(202);
  });

  it('uses fresh cache and does not fetch when refresh=auto', async () => {
    const fetchFromServer = vi.fn(async () => ({ settingsCiphertext: null, settingsVersion: 10 }));
    const nowMs = 1_000_000;
    const res = await bootstrapAccountSettingsContext({
      credentials: createCredentialsStub(),
      mode: 'blocking',
      expectedAccountEncryptionMode: 'e2ee',
      refresh: 'auto',
      nowMs,
      ttlMs: 60_000,
      deps: {
        resolveCachePath: () => '/tmp/server/account.settings.cache.json',
        readCache: async () => ({
          version: 1,
          cachedAt: nowMs - 1_000,
          settingsCiphertext: 'cipher',
          settingsVersion: 9,
        }),
        decryptCiphertext: async () => ({ notificationsSettingsV1: { v: 1, pushEnabled: true, ready: true, permissionRequest: true } }),
        fetchFromServer,
        writeCache: async () => {},
        applySideEffects: () => {},
      },
    });

    expect(res.source).toBe('cache');
    expect(fetchFromServer).not.toHaveBeenCalled();
  });

  it('resolves the disk cache path from the authenticated credentials', async () => {
    const nowMs = 1_000_000;
    const tokenA = 'token-account-a';
    const tokenB = 'token-account-b';
    const resolveCachePath = vi.fn((credentials?: StoredCredentials) => `/tmp/server/${credentials?.token ?? 'missing'}/account.settings.cache.json`);

    await bootstrapAccountSettingsContext({
      credentials: createCredentialsStubWithToken(tokenA),
      mode: 'blocking',
      expectedAccountEncryptionMode: 'e2ee',
      refresh: 'auto',
      nowMs,
      ttlMs: 60_000,
      deps: {
        resolveCachePath,
        readCache: async () => ({
          version: 1,
          cachedAt: nowMs - 1_000,
          settingsCiphertext: 'cipher-a',
          settingsVersion: 9,
        }),
        decryptCiphertext: async () => ({ notificationsSettingsV1: { v: 1, pushEnabled: true, ready: true, permissionRequest: true } }),
        fetchFromServer: async () => ({ settingsCiphertext: null, settingsVersion: 999 }),
        writeCache: async () => {},
        applySideEffects: () => {},
      },
    });

    await bootstrapAccountSettingsContext({
      credentials: createCredentialsStubWithToken(tokenB),
      mode: 'blocking',
      expectedAccountEncryptionMode: 'e2ee',
      refresh: 'auto',
      nowMs,
      ttlMs: 60_000,
      deps: {
        resolveCachePath,
        readCache: async () => ({
          version: 1,
          cachedAt: nowMs - 1_000,
          settingsCiphertext: 'cipher-b',
          settingsVersion: 10,
        }),
        decryptCiphertext: async () => ({ notificationsSettingsV1: { v: 1, pushEnabled: true, ready: true, permissionRequest: true } }),
        fetchFromServer: async () => ({ settingsCiphertext: null, settingsVersion: 999 }),
        writeCache: async () => {},
        applySideEffects: () => {},
      },
    });

    expect(resolveCachePath).toHaveBeenCalledWith(expect.objectContaining({ token: tokenA }));
    expect(resolveCachePath).toHaveBeenCalledWith(expect.objectContaining({ token: tokenB }));
  });

  it('does not synthesize a generic Codex setting during bootstrap', async () => {
    const nowMs = 1_000_000;
    const applySideEffects = vi.fn();

    await bootstrapAccountSettingsContext({
      credentials: createCredentialsStub(),
      mode: 'blocking',
      expectedAccountEncryptionMode: 'e2ee',
      refresh: 'auto',
      nowMs,
      ttlMs: 60_000,
      deps: {
        resolveCachePath: () => '/tmp/server/account.settings.cache.json',
        readCache: async () => ({
          version: 1,
          cachedAt: nowMs - 1_000,
          settingsCiphertext: 'cipher',
          settingsVersion: 123,
        }),
        writeCache: async () => {},
        fetchFromServer: async () => ({ settingsContent: null, settingsVersion: 999 }),
        decryptCiphertext: async () => ({ schemaVersion: 5 }),
        applySideEffects,
      },
    });

    expect(applySideEffects).toHaveBeenCalledOnce();
    const appliedSettings = applySideEffects.mock.calls[0]?.[0].settings;
    expect(appliedSettings).not.toHaveProperty('codexBackendMode');
  });

  it('rejects disabled configured ACP backend targets during bootstrap side effects', async () => {
    const nowMs = 1_000_000;

    await expect(bootstrapAccountSettingsContext({
      credentials: createCredentialsStub(),
      mode: 'blocking',
      expectedAccountEncryptionMode: 'e2ee',
      refresh: 'auto',
      nowMs,
      ttlMs: 60_000,
      backendTarget: { kind: 'configuredAcpBackend', backendId: 'review-bot' },
      deps: {
        resolveCachePath: () => '/tmp/server/account.settings.cache.json',
        readCache: async () => ({
          version: 1,
          cachedAt: nowMs - 1_000,
          settingsCiphertext: 'cipher',
          settingsVersion: 123,
        }),
        writeCache: async () => {},
        fetchFromServer: async () => ({ settingsContent: null, settingsVersion: 999 }),
        decryptCiphertext: async () => ({
          backendEnabledByTargetKey: {
            'acpBackend:review-bot': false,
          },
        }),
      },
    })).rejects.toThrow(/review-bot/i);
  });

  it('re-applies side effects when returning a fresh in-memory context', async () => {
    const nowMs = 1_000_000;
    const applySideEffects = vi.fn();

    await bootstrapAccountSettingsContext({
      credentials: createCredentialsStub(),
      mode: 'blocking',
      expectedAccountEncryptionMode: 'e2ee',
      refresh: 'auto',
      nowMs,
      ttlMs: 60_000,
      backendTarget: { kind: 'configuredAcpBackend', backendId: 'review-bot' },
      deps: {
        resolveCachePath: () => '/tmp/server/account.settings.cache.json',
        readCache: async () => ({
          version: 1,
          cachedAt: nowMs - 1_000,
          settingsCiphertext: 'cipher',
          settingsVersion: 123,
        }),
        writeCache: async () => {},
        fetchFromServer: async () => ({ settingsContent: null, settingsVersion: 999 }),
        decryptCiphertext: async () => ({
          backendEnabledByTargetKey: {
            'acpBackend:review-bot': false,
          },
        }),
        applySideEffects,
      },
    }).catch(() => undefined);

    const result = await bootstrapAccountSettingsContext({
      credentials: createCredentialsStub(),
      mode: 'blocking',
      expectedAccountEncryptionMode: 'e2ee',
      refresh: 'auto',
      nowMs: nowMs + 10,
      ttlMs: 60_000,
      backendTarget: { kind: 'configuredAcpBackend', backendId: 'review-bot' },
      deps: {
        resolveCachePath: () => '/tmp/server/account.settings.cache.json',
        readCache: async () => {
          throw new Error('should not read cache when in-memory context is fresh');
        },
        writeCache: async () => {},
        fetchFromServer: async () => ({ settingsContent: null, settingsVersion: 999 }),
        decryptCiphertext: async () => null,
        applySideEffects,
      },
    });

    expect(result.source).toBe('cache');
    expect(applySideEffects).toHaveBeenCalledTimes(2);
    expect(applySideEffects).toHaveBeenLastCalledWith(expect.objectContaining({
      source: 'cache',
      backendTarget: { kind: 'configuredAcpBackend', backendId: 'review-bot' },
      settings: expect.objectContaining({
        // The canonical Account Settings catalog rewrites the legacy
        // `acpBackend:<id>` spelling to the V2 target key on parse, so the
        // published context carries that spelling.
        backendEnabledByTargetKey: {
          'agent:happier.agent.custom-acp/custom-acp:definition:review-bot': false,
        },
      }),
    }));
  });

  it('fetches when cache is stale and refresh=auto (blocking)', async () => {
    const fetchFromServer = vi.fn(async () => ({ settingsCiphertext: 'cipher2', settingsVersion: 11 }));
    const nowMs = 1_000_000;
    const res = await bootstrapAccountSettingsContext({
      credentials: createCredentialsStub(),
      mode: 'blocking',
      refresh: 'auto',
      nowMs,
      ttlMs: 60_000,
      deps: {
        resolveCachePath: () => '/tmp/server/account.settings.cache.json',
        readCache: async () => ({
          version: 1,
          cachedAt: nowMs - 120_000,
          settingsCiphertext: 'cipher',
          settingsVersion: 9,
        }),
        decryptCiphertext: async () => ({}),
        fetchFromServer,
        writeCache: async () => {},
        applySideEffects: () => {},
      },
    });

    expect(res.source).toBe('network');
    expect(fetchFromServer).toHaveBeenCalledTimes(1);
  });

  it('fetches even when cache is fresh if refresh=force', async () => {
    const fetchFromServer = vi.fn(async () => ({ settingsCiphertext: null, settingsVersion: 12 }));
    const nowMs = 1_000_000;
    const res = await bootstrapAccountSettingsContext({
      credentials: createCredentialsStub(),
      mode: 'blocking',
      refresh: 'force',
      nowMs,
      ttlMs: 60_000,
      deps: {
        resolveCachePath: () => '/tmp/server/account.settings.cache.json',
        readCache: async () => ({
          version: 1,
          cachedAt: nowMs - 1_000,
          settingsCiphertext: 'cipher',
          settingsVersion: 9,
        }),
        decryptCiphertext: async () => ({}),
        fetchFromServer,
        writeCache: async () => {},
        applySideEffects: () => {},
      },
    });

    expect(res.source).toBe('network');
    expect(fetchFromServer).toHaveBeenCalledTimes(1);
  });

  it('still applies network-fetched settings when cache write fails', async () => {
    const nowMs = 1_000_000;
    const applySideEffects = vi.fn();
    const res = await bootstrapAccountSettingsContext({
      credentials: createCredentialsStub(),
      mode: 'blocking',
      refresh: 'force',
      nowMs,
      ttlMs: 60_000,
      deps: {
        resolveCachePath: () => '/tmp/server/account.settings.cache.json',
        readCache: async () => ({
          version: 1,
          cachedAt: nowMs - 1_000,
          settingsCiphertext: 'cipher',
          settingsVersion: 9,
        }),
        decryptCiphertext: async () => ({ notificationsSettingsV1: { v: 1, pushEnabled: true, ready: false, permissionRequest: true } }),
        fetchFromServer: async () => ({ settingsCiphertext: 'cipher2', settingsVersion: 11 }),
        writeCache: async () => {
          throw new Error('disk full');
        },
        applySideEffects,
      },
    });

    expect(res.source).toBe('network');
    expect(res.settingsVersion).toBe(11);
    expect(res.settings.notificationsSettingsV1.ready).toBe(false);
    expect(applySideEffects).toHaveBeenCalledWith(expect.objectContaining({ source: 'network', settingsVersion: 11 }));
  });

  it('does not let a delayed older fetch publish its values while reapplying the accepted winner for the caller', async () => {
    const credentials = createCredentialsStub();
    const cachePath = '/tmp/server/account.settings.cache.json';
    let finishDecrypt: (value: Record<string, unknown>) => void = () => {};
    const decryptCiphertext = vi.fn(() => new Promise<Record<string, unknown>>((resolve) => {
      finishDecrypt = resolve;
    }));
    const writeCache = vi.fn(async () => {});
    const applySideEffects = vi.fn();

    const pending = bootstrapAccountSettingsContext({
      credentials,
      mode: 'blocking',
      refresh: 'force',
      nowMs: 100,
      deps: {
        resolveCachePath: () => cachePath,
        readCache: async () => null,
        fetchFromServer: async () => ({ settingsCiphertext: 'older', settingsVersion: 3 }),
        decryptCiphertext,
        writeCache,
        applySideEffects,
      },
    });
    await vi.waitFor(() => expect(decryptCiphertext).toHaveBeenCalled());

    const winner = {
      source: 'network' as const,
      settings: accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_runtime_idle' }),
      settingsVersion: 5,
      loadedAtMs: 200,
      settingsSecretsReadKeys: deriveSettingsSecretsReadKeysForCredentials(credentials),
      scopeKey: createAccountSettingsScopeKey({ cachePath, token: credentials.token }),
    };
    setActiveAccountSettingsSnapshot(winner);
    finishDecrypt({ sessionPendingQueueDeliveryTiming: 'after_foreground_ready' });

    await expect(pending).resolves.toMatchObject({
      settingsVersion: 5,
      settings: expect.objectContaining({ sessionPendingQueueDeliveryTiming: 'after_runtime_idle' }),
    });
    expect(getActiveAccountSettingsSnapshot()).toBe(winner);
    expect(writeCache).not.toHaveBeenCalled();
    expect(applySideEffects).toHaveBeenCalledTimes(1);
    expect(applySideEffects).toHaveBeenCalledWith(expect.objectContaining({
      settingsVersion: 5,
      settings: expect.objectContaining({ sessionPendingQueueDeliveryTiming: 'after_runtime_idle' }),
    }));

    const reused = await bootstrapAccountSettingsContext({
      credentials,
      mode: 'blocking',
      refresh: 'auto',
      nowMs: 201,
      ttlMs: 60_000,
      deps: {
        resolveCachePath: () => cachePath,
        readCache: async () => { throw new Error('winner should be reused from memory'); },
        fetchFromServer: async () => { throw new Error('winner should not refetch'); },
        decryptCiphertext: async () => ({}),
        writeCache: async () => {},
        applySideEffects: vi.fn(),
      },
    });
    expect(reused.settingsVersion).toBe(5);
  });

  it('returns a newer same-scope winner that arrives while the accepted candidate cache write is in flight', async () => {
    const credentials = createCredentialsStub();
    const cachePath = '/tmp/server/account.settings.cache.json';
    let finishWrite: () => void = () => {};
    const writeCache = vi.fn(() => new Promise<void>((resolve) => {
      finishWrite = resolve;
    }));

    const pending = bootstrapAccountSettingsContext({
      credentials,
      mode: 'blocking',
      refresh: 'force',
      nowMs: 100,
      deps: {
        resolveCachePath: () => cachePath,
        readCache: async () => null,
        fetchFromServer: async () => ({
          settingsContent: { t: 'encrypted', c: 'older' },
          settingsVersion: 3,
        }),
        decryptCiphertext: async () => ({
          sessionPendingQueueDeliveryTiming: 'after_foreground_ready',
        }),
        writeCache,
        applySideEffects: vi.fn(),
      },
    });
    await vi.waitFor(() => expect(writeCache).toHaveBeenCalled());

    const newer = {
      source: 'network' as const,
      settings: accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_runtime_idle' }),
      settingsVersion: 4,
      loadedAtMs: 200,
      settingsSecretsReadKeys: deriveSettingsSecretsReadKeysForCredentials(credentials),
      scopeKey: createAccountSettingsScopeKey({ cachePath, token: credentials.token }),
    };
    setActiveAccountSettingsSnapshot(newer);
    const acceptedWinner = getActiveAccountSettingsSnapshot();
    finishWrite();

    await expect(pending).resolves.toMatchObject({ settingsVersion: 4 });
    expect(getActiveAccountSettingsSnapshot()).toBe(acceptedWinner);
    expect(acceptedWinner?.settings).toEqual(newer.settings);
  });

  it('persists a forced encrypted fetch when an equal-version live snapshot is already active', async () => {
    const credentials = createCredentialsStub();
    const cachePath = '/tmp/server/account.settings.cache.json';
    const scopeKey = createAccountSettingsScopeKey({ cachePath, token: credentials.token });
    const writeCache = vi.fn(async () => {});
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: accountSettingsParse({ sessionPendingQueueDeliveryTiming: 'after_runtime_idle' }),
      settingsVersion: 3,
      loadedAtMs: 900,
      settingsSecretsReadKeys: deriveSettingsSecretsReadKeysForCredentials(credentials),
      scopeKey,
    });

    await bootstrapAccountSettingsContext({
      credentials,
      mode: 'blocking',
      refresh: 'force',
      minSettingsVersion: 3,
      nowMs: 1_000,
      deps: {
        resolveCachePath: () => cachePath,
        readCache: async () => ({
          version: 2,
          cachedAt: 800,
          settingsContent: { t: 'encrypted', c: 'older-ciphertext' },
          settingsVersion: 2,
        }),
        fetchFromServer: async () => ({
          settingsContent: { t: 'encrypted', c: 'equal-version-current-ciphertext' },
          settingsVersion: 3,
        }),
        decryptCiphertext: async ({ ciphertext }) => ({
          sessionPendingQueueDeliveryTiming: ciphertext === 'equal-version-current-ciphertext'
            ? 'after_runtime_idle'
            : 'after_foreground_ready',
        }),
        writeCache,
        applySideEffects: () => {},
      },
    });

    expect(writeCache).toHaveBeenCalledExactlyOnceWith(cachePath, {
      version: 2,
      cachedAt: 1_000,
      settingsContent: { t: 'encrypted', c: 'equal-version-current-ciphertext' },
      settingsVersion: 3,
    }, expect.objectContaining({ shouldCommit: expect.any(Function) }));
  });

  it('fast mode returns immediately and exposes whenRefreshed for stale cache', async () => {
    const fetchFromServer = vi.fn(async () => ({ settingsCiphertext: null, settingsVersion: 12 }));
    const nowMs = 1_000_000;
    const res = await bootstrapAccountSettingsContext({
      credentials: createCredentialsStub(),
      mode: 'fast',
      expectedAccountEncryptionMode: 'e2ee',
      refresh: 'auto',
      nowMs,
      ttlMs: 60_000,
      deps: {
        resolveCachePath: () => '/tmp/server/account.settings.cache.json',
        readCache: async () => ({
          version: 1,
          cachedAt: nowMs - 120_000,
          settingsCiphertext: 'cipher',
          settingsVersion: 9,
        }),
        decryptCiphertext: async () => ({}),
        fetchFromServer,
        writeCache: async () => {},
        applySideEffects: () => {},
      },
    });

    expect(res.source).toBe('cache');
    expect(res.whenRefreshed).toBeTruthy();
    expect(fetchFromServer).toHaveBeenCalledTimes(1);
    await res.whenRefreshed;
  });

  it('supports plaintext settings content envelopes (v2) without decrypting', async () => {
    const nowMs = 1_000_000;
    const res = await bootstrapAccountSettingsContext({
      credentials: createTokenOnlyCredentialsStub(),
      mode: 'blocking',
      refresh: 'force',
      nowMs,
      ttlMs: 60_000,
      deps: {
        resolveCachePath: () => '/tmp/server/account.settings.cache.json',
        readCache: async () => null,
        decryptCiphertext: async () => {
          throw new Error('unexpected decryptCiphertext');
        },
        fetchFromServer: async () => ({
          settingsContent: { t: 'plain', v: { notificationsSettingsV1: { v: 1, pushEnabled: false, ready: true, permissionRequest: true } } },
          settingsVersion: 12,
        } as any),
        writeCache: async () => {},
        applySideEffects: () => {},
      },
    });
    expect(res.settingsVersion).toBe(12);
    expect((res.settings as any).notificationsSettingsV1?.pushEnabled).toBe(false);
  });

  it('starts a keyless Plain Account with one Home Settings read and no durable cache write', async () => {
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
      switch (new URL(url).pathname) {
        case '/v1/account/encryption':
          return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        case '/v2/account/settings':
          return {
            status: 200, data: { version: 13, content: {
              t: 'plain', v: { sessionPendingQueueDeliveryTiming: 'after_runtime_idle' },
            } },
          };
        default:
          throw new Error('Unexpected Home request');
      }
    });
    const writeCache = vi.fn(async () => {});
    const decryptCiphertext = vi.fn(async () => {
      throw new Error('unexpected decryptCiphertext');
    });

    const result = await bootstrapAccountSettingsContext({
      credentials: createTokenOnlyCredentialsStub(),
      mode: 'blocking',
      refresh: 'force',
      nowMs: 1_000_000,
      deps: {
        resolveCachePath: () => '/tmp/server/account.settings.cache.json',
        readCache: async () => null,
        decryptCiphertext,
        writeCache,
        applySideEffects: () => {},
      },
    });

    expect(result).toMatchObject({
      source: 'network',
      settingsVersion: 13,
      settingsSecretsReadKeys: [],
    });
    expect(result.settings.sessionPendingQueueDeliveryTiming).toBe('after_runtime_idle');
    expect(decryptCiphertext).not.toHaveBeenCalled();
    expect(writeCache).not.toHaveBeenCalled();
    expect(get.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/v2/account/settings']);
  });

  it.each(['plain', 'e2ee'] as const)('reads Home Settings for a %s Account when an old encrypted cache has no keys', async mode => {
    const dir = await mkdtemp(join(tmpdir(), 'account-settings-mode-cache-'));
    const path = join(dir, 'account.settings.cache.json');
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
      switch (new URL(url).pathname) {
        case '/v1/account/encryption':
          return { status: 200, data: { mode, updatedAt: 1 } };
        case '/v2/account/settings':
          return { status: 200, data: { version: 14, content: mode === 'plain'
            ? { t: 'plain', v: { themePreference: 'dark' } }
            : { t: 'encrypted', c: sealSettings({ themePreference: 'dark' }) } } };
        default:
          throw new Error('Unexpected Home request');
      }
    });
    try {
      await writeAccountSettingsCacheAtomic(path, {
        version: 2, cachedAt: 1_000_000, settingsContent: { t: 'encrypted', c: sealSettings({ themePreference: 'light' }) },
        settingsVersion: 13,
      });
      const result = bootstrapAccountSettingsContext({
        credentials: createTokenOnlyCredentialsStub(), mode: 'fast', nowMs: 1_000_000, ttlMs: 60_000,
        deps: { resolveCachePath: () => path },
      });
      if (mode === 'plain') {
        await expect(result).resolves.toMatchObject({
          source: 'network', settingsVersion: 14, settings: { themePreference: 'dark' }, whenRefreshed: null,
        });
      } else {
        await expect(result).rejects.toMatchObject({ code: 'ACCOUNT_SETTINGS_ENCRYPTION_MATERIAL_UNAVAILABLE' });
        expect(getActiveAccountSettingsSnapshot()).toBeNull();
      }
      expect(get.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/v2/account/settings']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each(['encrypted', 'absent'] as const)('refuses an unadmitted Plain Settings response with active custody and %s disk cache', async cache => {
    const dir = await mkdtemp(join(tmpdir(), 'account-settings-active-custody-'));
    const path = join(dir, 'account.settings.cache.json');
    const get = vi.spyOn(axios, 'get').mockResolvedValue({
      status: 200, data: { version: 14, content: { t: 'plain', v: { themePreference: 'dark' } } },
    });
    try {
      if (cache === 'encrypted') {
        await writeAccountSettingsCacheAtomic(path, {
          version: 2, cachedAt: 1_000_000, settingsContent: { t: 'encrypted', c: sealSettings({ themePreference: 'light' }) },
          settingsVersion: 13,
        });
      }
      const failure = await bootstrapAccountSettingsContext({
        credentials: createCredentialsStub(), mode: 'blocking', refresh: 'force', nowMs: 1_000_000,
        deps: { resolveCachePath: () => path },
      }).then(() => undefined, (error: unknown) => error);
      expect.soft(getActiveAccountSettingsSnapshot() === null).toBe(true);
      expect(failure).toMatchObject({ code: 'account_mode_downgrade_unverified' });
      expect(get.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/v2/account/settings']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each(['token-only', 'historical'] as const)(
    'starts a later hosted Session on Plain Home Settings after E2EE conversion with %s credentials',
    async custody => {
      const dir = await mkdtemp(join(tmpdir(), 'account-settings-host-conversion-'));
      const path = join(dir, 'account.settings.cache.json');
      const token = `test.${Buffer.from(JSON.stringify({ sub: 'converted-account' })).toString('base64url')}.test`;
      const encryptedCredentials = createCredentialsStubWithToken(token);
      let mode: 'e2ee' | 'plain' = 'e2ee';
      vi.spyOn(axios, 'get').mockImplementation(async url => {
        switch (new URL(url).pathname) {
          case '/v1/account/encryption':
            return { status: 200, data: { mode, updatedAt: 1 } };
          case '/v2/account/settings':
            return { status: 200, data: mode === 'e2ee'
              ? { version: 13, content: { t: 'encrypted', c: sealSettings({ themePreference: 'light' }) } }
              : { version: 14, content: { t: 'plain', v: { themePreference: 'dark' } } } };
          default:
            throw new Error('Unexpected Home request');
        }
      });
      const start = (credentials: StoredCredentials, mode: 'blocking' | 'fast') => runAddedHostedSession({
        environment: { HAPPIER_ACCOUNT_SETTINGS_MODE: 'auto' }, workingDirectory: dir, end() {},
      }, () => bootstrapAccountSettingsContext({
        credentials, mode, nowMs: 1_000_000, ttlMs: 60_000, deps: { resolveCachePath: () => path },
      }));
      try {
        await expect(start(encryptedCredentials, 'blocking')).resolves.toMatchObject({
          source: 'network', settingsVersion: 13, settings: { themePreference: 'light' },
        });
        mode = 'plain';
        const recoveredCredentials = custody === 'historical'
          ? { ...encryptedCredentials, accountE2eeCustody: 'historical' as const }
          : createTokenOnlyCredentialsStub(token);
        await expect(start(recoveredCredentials, 'fast')).resolves.toMatchObject({
          source: 'network', settingsVersion: 14, settings: { themePreference: 'dark' }, whenRefreshed: null,
        });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  it.each([
    { mode: 'plain', content: { t: 'encrypted', c: sealSettings({ themePreference: 'light' }) } },
    { mode: 'e2ee', content: { t: 'plain', v: { themePreference: 'light' } } },
  ] as const)('refuses a mismatched Home envelope for an admitted $mode Account', async ({ mode, content }) => {
    const credentials = mode === 'plain' ? createTokenOnlyCredentialsStub() : createCredentialsStub();
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { version: 14, content } });
    await expect(bootstrapAccountSettingsContext({
      credentials, expectedAccountEncryptionMode: mode, mode: 'blocking', refresh: 'force',
      deps: { readCache: async () => null },
    })).rejects.toMatchObject({ code: 'ACCOUNT_SETTINGS_CONTENT_INVALID' });
    expect(getActiveAccountSettingsSnapshot()).toBeNull();
  });

  it('reports retained encrypted settings as unavailable for token-only credentials', async () => {
    await expect(bootstrapAccountSettingsContext({
      credentials: createTokenOnlyCredentialsStub(),
      mode: 'blocking',
      refresh: 'force',
      nowMs: 1_000_000,
      deps: {
        resolveCachePath: () => '/tmp/server/account.settings.cache.json',
        readCache: async () => null,
        fetchFromServer: async () => ({
          settingsContent: { t: 'encrypted', c: 'retained-e2ee-settings' },
          settingsVersion: 14,
        }),
        decryptCiphertext: async () => {
          throw new Error('token-only credentials must not enter account-cipher code');
        },
        writeCache: async () => {},
        applySideEffects: () => {},
      },
    })).rejects.toMatchObject({
      code: 'ACCOUNT_SETTINGS_ENCRYPTION_MATERIAL_UNAVAILABLE',
    });
  });

  it('keeps a fast token-only refresh explicitly unavailable for retained encrypted settings', async () => {
    const result = await bootstrapAccountSettingsContext({
      credentials: createTokenOnlyCredentialsStub(),
      mode: 'fast',
      refresh: 'force',
      nowMs: 1_000_000,
      deps: {
        resolveCachePath: () => '/tmp/server/account.settings.cache.json',
        readCache: async () => null,
        fetchFromServer: async () => ({
          settingsContent: { t: 'encrypted', c: 'retained-e2ee-settings' },
          settingsVersion: 14,
        }),
        decryptCiphertext: async () => {
          throw new Error('token-only credentials must not enter account-cipher code');
        },
        writeCache: async () => {},
        applySideEffects: () => {},
      },
    });

    expect(result.source).toBe('none');
    await expect(result.whenRefreshed).rejects.toMatchObject({
      code: 'ACCOUNT_SETTINGS_ENCRYPTION_MATERIAL_UNAVAILABLE',
    });
  });

  it('keeps the fast Settings caller alive when it does not await a refused refresh', async () => {
    const result = await bootstrapAccountSettingsContext({
      credentials: createTokenOnlyCredentialsStub(),
      mode: 'fast',
      refresh: 'force',
      nowMs: 1_000_000,
      deps: {
        resolveCachePath: () => '/tmp/server/account.settings.cache.json',
        readCache: async () => null,
        fetchFromServer: async () => ({
          settingsContent: { t: 'encrypted', c: 'retained-e2ee-settings' },
          settingsVersion: 14,
        }),
        writeCache: async () => {},
        applySideEffects: () => {},
      },
    });
    expect(result.source).toBe('none');
    // Let the background rejection settle without attaching a handler in this caller.
    await new Promise<void>(resolve => setImmediate(resolve));
  });

  it('does not replace unopenable encrypted settings with defaults', async () => {
    await expect(bootstrapAccountSettingsContext({
      credentials: createCredentialsStub(),
      mode: 'blocking',
      refresh: 'force',
      nowMs: 1_000_000,
      deps: {
        resolveCachePath: () => '/tmp/server/account.settings.cache.json',
        readCache: async () => null,
        fetchFromServer: async () => ({
          settingsContent: { t: 'encrypted', c: 'corrupt-e2ee-settings' },
          settingsVersion: 15,
        }),
        decryptCiphertext: async () => null,
        writeCache: async () => {},
        applySideEffects: () => {},
      },
    })).rejects.toMatchObject({
      code: 'ACCOUNT_SETTINGS_DECRYPT_FAILED',
    });
  });

  it('does not replace an empty encrypted envelope with defaults', async () => {
    await expect(bootstrapAccountSettingsContext({
      credentials: createCredentialsStub(),
      mode: 'blocking',
      refresh: 'force',
      nowMs: 1_000_000,
      deps: {
        resolveCachePath: () => '/tmp/server/account.settings.cache.json',
        readCache: async () => null,
        fetchFromServer: async () => ({
          settingsContent: { t: 'encrypted', c: '' },
          settingsVersion: 16,
        }),
        decryptCiphertext: async () => null,
        writeCache: async () => {},
        applySideEffects: () => {},
      },
    })).rejects.toMatchObject({
      code: 'ACCOUNT_SETTINGS_DECRYPT_FAILED',
    });
  });

  it('uses apiServerUrl for default v2 fetches when canonical serverUrl differs', async () => {
    Object.assign(mutableConfigurationForTest(), {
      serverUrl: 'https://public.example.test',
      apiServerUrl: 'http://127.0.0.1:3005',
      publicServerUrl: 'https://public.example.test',
      webappUrl: 'https://public.example.test',
    });

    const getSpy = vi.spyOn(axios, 'get').mockResolvedValue({
      status: 200,
      data: {
        version: 12,
        content: {
          t: 'plain',
          v: {
            schemaVersion: 6,
            mcpServersStrictMode: true,
          },
        },
      },
    } as any);

    const res = await bootstrapAccountSettingsContext({
      credentials: createTokenOnlyCredentialsStub('t'),
      mode: 'blocking',
      refresh: 'force',
      nowMs: 1_000_000,
      ttlMs: 60_000,
      deps: {
        resolveCachePath: () => '/tmp/server/account.settings.cache.json',
        readCache: async () => null,
        writeCache: async () => {},
        decryptCiphertext: async () => {
          throw new Error('unexpected decryptCiphertext');
        },
        applySideEffects: () => {},
      },
    });

    expect(getSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:3005/v2/account/settings',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer t' }),
      }),
    );
    expect(res.settings.mcpServersStrictMode).toBe(true);
  });

  it('uses apiServerUrl for v1 fallback fetches when canonical serverUrl differs', async () => {
    Object.assign(mutableConfigurationForTest(), {
      serverUrl: 'https://public.example.test',
      apiServerUrl: 'http://127.0.0.1:3005',
      publicServerUrl: 'https://public.example.test',
      webappUrl: 'https://public.example.test',
    });

    const getSpy = vi.spyOn(axios, 'get')
      .mockResolvedValueOnce({ status: 404, data: {} } as any)
      .mockResolvedValueOnce({ status: 200, data: { settings: null, settingsVersion: 12 } } as any);

    const res = await bootstrapAccountSettingsContext({
      credentials: createCredentialsStub(),
      mode: 'blocking',
      refresh: 'force',
      nowMs: 1_000_000,
      ttlMs: 60_000,
      deps: {
        resolveCachePath: () => '/tmp/server/account.settings.cache.json',
        readCache: async () => null,
        writeCache: async () => {},
        decryptCiphertext: async () => {
          throw new Error('unexpected decryptCiphertext');
        },
        applySideEffects: () => {},
      },
    });

    expect(res.settingsVersion).toBe(12);
    expect(getSpy).toHaveBeenNthCalledWith(
      1,
      'http://127.0.0.1:3005/v2/account/settings',
      expect.any(Object),
    );
    expect(getSpy).toHaveBeenNthCalledWith(
      2,
      'http://127.0.0.1:3005/v1/account/settings',
      expect.any(Object),
    );
  });

  describe('when the server keeps failing', () => {
    const cachePath = '/tmp/server/account.settings.cache.json';
    const ttlMs = 60_000;
    const t0 = 1_000_000;

    function createFailingServer({ stored = true } = {}) {
      let failing = false;
      const attemptsAtMs: number[] = [];
      let clock = t0;
      const fetchFromServer = vi.fn(async () => {
        attemptsAtMs.push(clock);
        if (failing) throw new Error('Failed to fetch /v2/account/settings (502)');
        return { settingsContent: { t: 'encrypted' as const, c: 'cipher' }, settingsVersion: 5 };
      });
      const read = (nowMs: number, refresh: 'auto' | 'force' = 'auto', allowCacheFallback = true) => {
        clock = nowMs;
        return bootstrapAccountSettingsContext({
          credentials: createCredentialsStub(),
          mode: 'blocking',
          expectedAccountEncryptionMode: 'e2ee',
          refresh,
          allowCacheFallback,
          nowMs,
          ttlMs,
          deps: {
            resolveCachePath: () => cachePath,
            readCache: async () => stored ? ({ version: 2, cachedAt: t0, settingsContent: { t: 'encrypted', c: 'cipher' }, settingsVersion: 5 }) : null,
            writeCache: async () => {},
            decryptCiphertext: async () => ({ schemaVersion: 6 }),
            fetchFromServer,
            applySideEffects: () => {},
          },
        });
      };
      return { fetchFromServer, attemptsAtMs, read, fail: (value: boolean) => { failing = value; } };
    }

    it('backs off growing intervals instead of re-reading on every 1 s call, and resets on success', async () => {
      const server = createFailingServer();
      await server.read(t0);
      server.fail(true);
      const firstStaleMs = t0 + ttlMs + 1;
      for (let second = 0; second < 120; second++) {
        const result = await server.read(firstStaleMs + second * 1_000);
        expect(result.settingsVersion).toBe(5);
      }
      expect(server.attemptsAtMs[0]).toBe(firstStaleMs);
      const failedAttempts = [...server.attemptsAtMs];
      expect(failedAttempts.length).toBeGreaterThan(2);
      expect(failedAttempts.length).toBeLessThanOrEqual(8);
      const gaps = failedAttempts.slice(1).map((at, index) => at - failedAttempts[index]!);
      expect(gaps.at(-1)!).toBeGreaterThanOrEqual(16_000);

      server.fail(false);
      const recoveredAtMs = firstStaleMs + 400_000;
      const beforeRecovery = server.attemptsAtMs.length;
      expect((await server.read(recoveredAtMs)).settingsVersion).toBe(5);
      expect(server.attemptsAtMs.length).toBe(beforeRecovery + 1);
      server.fail(true);
      const before = server.attemptsAtMs.length;
      await server.read(recoveredAtMs + ttlMs + 1);
      await server.read(recoveredAtMs + ttlMs + 1 + 2_000);
      expect(server.attemptsAtMs.length - before).toBe(2);
    });

    it('waits at least the server\'s Retry-After before reading again', async () => {
      const server = createFailingServer();
      await server.read(t0);
      server.fetchFromServer.mockImplementationOnce(async () => {
        throw new AccountSettingsV2RequestError(503, { retryAfterMs: 300_000 });
      });
      const staleMs = t0 + ttlMs + 1;
      for (let second = 0; second < 120; second++) await server.read(staleMs + second * 1_000);
      // The cache is fresh at t0, so the one read is the failing one; nothing more inside Retry-After.
      expect(server.fetchFromServer).toHaveBeenCalledTimes(1);
      await server.read(staleMs + 300_000);
      expect(server.fetchFromServer).toHaveBeenCalledTimes(2);
    });

    it('does not re-read a healthy server on every call after an equal-version refresh', async () => {
      const server = createFailingServer();
      await server.read(t0);
      const staleMs = t0 + ttlMs + 1;
      for (let second = 0; second < 30; second++) await server.read(staleMs + second * 1_000);
      expect(server.attemptsAtMs).toEqual([staleMs]);
    });

    it('gives a caller that accepts no fallback the failure during backoff, never the outdated copy', async () => {
      const server = createFailingServer();
      server.fail(true);
      const staleMs = t0 + ttlMs + 1;
      expect((await server.read(staleMs)).source).toBe('cache');
      await expect(server.read(staleMs + 100, 'auto', false)).rejects.toThrow('502');
      server.fail(false);
      expect((await server.read(staleMs + 200, 'auto', false)).source).toBe('network');
    });

    it('keeps the defaults of a failed first read only until the pause ends', async () => {
      const server = createFailingServer({ stored: false });
      server.fail(true);
      expect((await server.read(t0)).source).toBe('none');
      expect((await server.read(t0 + 100)).source).toBe('none');
      expect(server.attemptsAtMs).toEqual([t0]);
      server.fail(false);
      expect((await server.read(t0 + 30_000)).source).toBe('network');
    });

    it('lets a forced refresh or a reconnect reset try the server at once during backoff', async () => {
      const server = createFailingServer();
      await server.read(t0);
      server.fail(true);
      const staleMs = t0 + ttlMs + 1;
      await server.read(staleMs);
      const backedOff = server.attemptsAtMs.length;
      await server.read(staleMs + 100);
      expect(server.attemptsAtMs.length).toBe(backedOff);
      const lastMs = staleMs;

      await server.read(lastMs + 200, 'force');
      expect(server.attemptsAtMs.length).toBe(backedOff + 1);

      resetAccountSettingsRefreshBackoff();
      await server.read(lastMs + 300);
      expect(server.attemptsAtMs.length).toBe(backedOff + 2);
    });
  });
});
