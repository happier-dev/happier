import { describe, expect, it, vi } from 'vitest';

import type { ConnectedAccountRuntime as PluginConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';

import { activate } from '../activate.js';
import { PLUGIN_MANIFEST } from '../manifest.js';
import { PluginConnectedAccountDescriptorContributionV2Schema } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { GITHUB_CHANNEL_APP_CONNECTED_ACCOUNT_MODE_ID } from '@happier-dev/plugin-sdk/protocol';
import { githubConnectedAccountRuntime } from './connectedAccountRuntime.js';
import { beginGithubAccountRequestOccurrenceV1, getGithubAccountRequestOwnerV1 } from '../observations/githubApiClient.js';
import * as processBoundary from '@happier-dev/cli-common/process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const encodeJson = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

describe('Team GitHub App installation mode', () => {
  it('declares public installation and repository fields while keeping PAT as the default', () => {
    const descriptor = PluginConnectedAccountDescriptorContributionV2Schema.parse(
      PLUGIN_MANIFEST.contributes.connectedAccountDescriptors?.[0],
    );
    expect(descriptor.authentication.defaultModeId).toBe('fine-grained-pat');
    const mode = descriptor.authentication.modes.find(candidate => candidate.id === GITHUB_CHANNEL_APP_CONNECTED_ACCOUNT_MODE_ID);
    expect(mode).toMatchObject({ kind: 'manual', title: expect.objectContaining({ fallback: 'GitHub App installation' }), configuration: { scope: 'account' } });
    if (mode?.kind !== 'manual') throw new Error('GitHub App installation mode is unavailable');
    expect(mode.fields.map(({ id, secret }) => ({ id, secret }))).toEqual([
      { id: 'installationId', secret: false }, { id: 'repositoryId', secret: false },
    ]);
    expect(mode.directExport).toBeUndefined();
  });

  it('stores the public selection and materializes a fresh bearer only with the daemon broker', async () => {
    const runtime = githubConnectedAccountRuntime;
    const mode = runtime.authentication.modes['github-app-installation'];
    if (mode?.kind !== 'manual') throw new Error('GitHub App installation mode is unavailable');
    const stageAccountConfiguration = vi.fn(async () => {});
    const credentials = { get: vi.fn(async () => null), set: vi.fn(), delete: vi.fn() };
    const signal = new AbortController().signal;
    const selection = { installationId: 'managed-installation-fixture', repositoryId: 77 };
    await expect(mode.complete({ fields: { ...selection, repositoryId: '77' } },
      { stageAccountConfiguration, attemptCredentials: credentials, signal } as unknown as Parameters<typeof mode.complete>[1]))
      .resolves.toMatchObject({ status: 'connected' });
    expect(stageAccountConfiguration).toHaveBeenCalledExactlyOnceWith({ values: selection });
    expect(credentials.set).not.toHaveBeenCalled();

    const expiresAt = Date.now() + 60_000;
    const open = vi.fn(async () => ({ ok: true as const, credential: {
      token: 'fixture-installation-token', expiresAtMs: expiresAt, githubInstallationId: '44', botLogin: 'acme[bot]',
    } }));
    const request = vi.fn();
    const context = {
      signal, credentials, services: { http: { request } },
      configuration: { target: { modeId: 'github-app-installation' }, values: selection,
        openGitHubChannelRepositoryCredential: open },
    } as unknown as Parameters<NonNullable<typeof runtime.materialize>>[1];
    const destination = { kind: 'httpHeaders', origin: 'https://api.github.com', headerNames: ['authorization'] } as const;
    await expect(runtime.materialize!(destination, context)).resolves.toEqual({
      kind: 'httpHeaders', headers: { Authorization: 'Bearer fixture-installation-token' }, expiresAt,
      facts: { githubInstallationId: '44', githubRepositoryId: '77', githubBotLogin: 'acme[bot]' },
    });
    expect(open).toHaveBeenCalledExactlyOnceWith(selection, signal);
    expect(request).not.toHaveBeenCalled();
    expect(credentials.get).not.toHaveBeenCalled();
    await expect(runtime.materialize!(destination, {
      ...context, configuration: { ...context.configuration, openGitHubChannelRepositoryCredential: undefined },
    })).rejects.toMatchObject({ code: 'publisher_unavailable' });
    await expect(runtime.materialize!({ ...destination, origin: 'https://github.com' }, context))
      .rejects.toMatchObject({ code: 'plugin_connected_account_binding_out_of_scope' });
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe('GitHub CLI login import', () => {
  it.each([
    { origin: 'https://api.github.com', hostname: 'github.com' },
    { origin: 'https://github.example.test', hostname: 'github.example.test' },
  ])('materializes the current native login for $hostname without importing an account', async ({ origin, hostname }) => {
    const home = await mkdtemp(join(tmpdir(), 'github-native-'));
    const command = vi.spyOn(processBoundary, 'execFileWithDeadline').mockImplementation(async (_bin, args) => {
      expect(args).toEqual(['auth', 'token', '--hostname', hostname]);
      return { stdout: 'fixture-native-token\n', stderr: '' };
    });
    try {
      const bin = join(home, process.platform === 'win32' ? 'gh.exe' : 'gh');
      await writeFile(bin, 'fixture');
      await chmod(bin, 0o755);
      vi.stubEnv('PATH', home);
      vi.stubEnv('HAPPIER_HOME_DIR', home);
      vi.stubEnv('HAPPIER_FIRST_PARTY_INSTALL_HOME', home);
      const signal = new AbortController().signal;
      // OS lookup/process is the boundary; native authentication has no saved-account context.
      const context = { signal, service: { pluginId: PLUGIN_MANIFEST.id, localId: 'github-account' } } as Parameters<NonNullable<PluginConnectedAccountRuntime['materializeNative']>>[1];
      await expect(githubConnectedAccountRuntime.materializeNative!(
        { kind: 'httpHeaders', origin: origin, headerNames: ['authorization'] }, context,
      )).resolves.toEqual({ kind: 'httpHeaders', headers: { Authorization: 'Bearer fixture-native-token' } });
      expect(command).toHaveBeenCalledOnce();
      command.mockClear();
      await expect(githubConnectedAccountRuntime.materializeNative!(
        { kind: 'httpHeaders', origin: origin, headerNames: ['x-request-id'] }, context,
      )).resolves.toEqual({ kind: 'httpHeaders', headers: {} });
      expect(command).not.toHaveBeenCalled();
    } finally {
      command.mockRestore();
      vi.unstubAllEnvs();
      await rm(home, { recursive: true, force: true });
    }
  });

  it.each(['connected', 'signed-out', 'absent', 'cancelled'] as const)(
    'imports through the existing attempt credential store: %s', async (scenario) => {
      const mode = githubConnectedAccountRuntime.authentication.modes['native-import'];
      expect(mode?.kind).toBe('manual');
      if (!mode || mode.kind !== 'manual') throw new Error('GitHub CLI import is unavailable');
      const home = await mkdtemp(join(tmpdir(), 'github-import-'));
      const controller = new AbortController();
      const values = new Map<string, string>();
      const requests: string[] = [];
      const command = vi.spyOn(processBoundary, 'execFileWithDeadline').mockImplementation(async (_bin, args) => {
        expect(args).toEqual(['auth', 'token', '--hostname', 'github.com']);
        if (scenario === 'cancelled') {
          controller.abort();
          throw new Error('private process output');
        }
        if (scenario === 'signed-out') throw new Error('private process output');
        return { stdout: 'fixture-native-token\n', stderr: '' };
      });
      try {
        if (scenario !== 'absent') {
          const bin = join(home, process.platform === 'win32' ? 'gh.exe' : 'gh');
          await writeFile(bin, 'fixture');
          await chmod(bin, 0o755);
        }
        vi.stubEnv('PATH', home);
        vi.stubEnv('HAPPIER_HOME_DIR', home);
        vi.stubEnv('HAPPIER_FIRST_PARTY_INSTALL_HOME', home);
        const context = {
          signal: controller.signal,
          attempt: { kind: 'connect', attemptId: 'import-attempt' },
          attemptCredentials: {
            async get(key: string) { return values.get(key) ?? null; },
            async set(key: string, value: string) { values.set(key, value); },
            async delete(key: string) { values.delete(key); },
          },
          services: { http: { async request(input: { url: string }) {
            requests.push(input.url);
            return { status: 200, headers: {}, body: encodeJson({ id: 12345, login: 'octocat' }) };
          } } },
        } as unknown as Parameters<typeof mode.complete>[1]; // HTTP/storage are external boundaries.
        const result = mode.complete({ fields: { source: 'native' } }, context);
        if (scenario === 'cancelled') {
          await expect(result).rejects.toMatchObject({ name: 'AbortError' });
        } else if (scenario === 'connected') {
          await expect(result).resolves.toEqual({ status: 'connected', credentialKind: 'token',
            providerIdentity: { accountId: '12345' }, displayName: 'octocat', scopes: [] });
          expect(values).toEqual(new Map([['token', 'fixture-native-token']]));
          expect(requests).toEqual(['https://api.github.com/user']);
          expect(command).toHaveBeenCalledTimes(1);
        } else {
          await expect(result).resolves.toMatchObject({ status: 'unavailable', diagnostic: { code: 'github_import_credentials_unavailable' } });
          expect(requests).toEqual([]);
        }
        if (scenario !== 'connected') expect(values.size).toBe(0);
        expect(PluginConnectedAccountDescriptorContributionV2Schema.parse(PLUGIN_MANIFEST.contributes.connectedAccountDescriptors?.[0]).authentication.modes).toEqual(
          expect.arrayContaining([expect.objectContaining({ id: 'native-import', credentialOrigin: 'native_import' })]),
        );
      } finally {
        command.mockRestore();
        vi.unstubAllEnvs();
        await rm(home, { recursive: true, force: true });
      }
    },
  );
});

describe('GitHub Connected Account mode contract', () => {
  it.each(['primary', 'secondary'] as const)('shares %s rate parking with real account requests and resumes only on demand', async kind => {
    const dispose = beginGithubAccountRequestOccurrenceV1();
    let clock = 1_000_000;
    const time = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const account = { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, accountId: 'rate-test' };
    const headers: Readonly<Record<string, string>> = kind === 'primary'
      ? { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1120' }
      : { 'retry-after': '120' };
    const message = kind === 'primary' ? 'API rate limit exceeded' : 'You have exceeded a secondary rate limit.';
    const request = vi.fn(async () => ({ status: 403, headers, body: encodeJson({ message }) }));
    // HTTP and credential storage are external boundaries; internal rate ownership stays real.
    const context = { account, signal: new AbortController().signal, credentials: { get: async (key: string) => key === 'token' ? 'fixture-rate-token' : null },
      services: { http: { request } } } as unknown as Parameters<typeof githubConnectedAccountRuntime.status>[0];
    try {
      await expect(githubConnectedAccountRuntime.status(context)).resolves.toMatchObject({ status: 'unavailable' });
      const owner = getGithubAccountRequestOwnerV1({ accountScope: JSON.stringify([account.service.pluginId, account.service.localId, account.accountId]),
        credentialScope: 'Bearer fixture-rate-token', executionOrigin: 'https://api.github.com' });
      await expect(owner.request({ url: 'https://api.github.com/repos/test/repo' }, { transport: request })).resolves.toMatchObject({ status: 429 });
      await expect(githubConnectedAccountRuntime.refresh({ ...context,
        operation: { operationId: 'rate-check', configurationRevision: 'fixture-configuration' },
        stagedCredentials: { get: async () => null, set: async () => {}, delete: async () => {} },
      })).resolves.toMatchObject({ status: 'unavailable' });
      expect(request).toHaveBeenCalledTimes(1);
      clock += 120_000;
      expect(request).toHaveBeenCalledTimes(1);
      await githubConnectedAccountRuntime.status(context);
      expect(request).toHaveBeenCalledTimes(2);
    } finally { dispose(); time.mockRestore(); }
  });

  it('declares a manual fine-grained PAT mode without reusing Happier login OAuth', () => {
    const descriptor = (PLUGIN_MANIFEST.contributes.connectedAccountDescriptors ?? [])[0];

    expect(descriptor).toMatchObject({
      id: 'github-account',
      authentication: {
        defaultModeId: 'fine-grained-pat',
        modes: expect.arrayContaining([expect.objectContaining({
          id: 'fine-grained-pat',
          kind: 'manual',
          outcomeReconciliation: 'none',
          fields: [
            expect.objectContaining({ id: 'token', secret: true }),
          ],
        })]),
      },
    });
    expect(descriptor).not.toHaveProperty('auth');
    expect(JSON.stringify(descriptor)).not.toContain('githubOAuth');
    expect((PLUGIN_MANIFEST.hostAccess?.required ?? [])[0]?.scope.targets).toContainEqual({
      kind: 'fixedOrigin',
      origin: 'https://api.github.com',
    });
  });

  it('confirms provider identity before staging a PAT and exposes reconnect identity mismatches', async () => {
    const registrations: Array<Readonly<{ id: string; runtime: PluginConnectedAccountRuntime }>> = [];
    const cleanup = await activate({
      actions: { register: vi.fn() },
      backgroundServices: { register: vi.fn() },
      resources: { registerDynamicResource: vi.fn() },
      scm: {
        registerHostingProvider() {
          return { dispose() {} };
        },
      },
      connectedAccounts: {
        register(id: string, runtime: PluginConnectedAccountRuntime) {
          registrations.push({ id, runtime });
          return { dispose() {} };
        },
      },
    } as unknown as Parameters<typeof activate>[0]);

    try {
      expect(registrations.map(({ id }) => id)).toEqual(['github-account']);
      const authentication = registrations[0]?.runtime.authentication.modes['fine-grained-pat'];
      expect(authentication?.kind).toBe('manual');
      if (!authentication || authentication.kind !== 'manual') return;

      const request = vi.fn()
        .mockImplementationOnce(async (input: Readonly<{ headers: Readonly<Record<string, string>> }>) => {
          // GitHub rejects identity requests without an application User-Agent.
          const userAgent = Object.entries(input.headers).find(([name]) => name.toLowerCase() === 'user-agent')?.[1];
          return userAgent?.trim() ? {
            status: 200,
            finalUrl: 'https://api.github.com/user',
            headers: { 'x-oauth-scopes': 'repo, read:org' },
            body: encodeJson({ id: 12_345, login: 'octocat', email: 'octocat@example.com' }),
          } : { status: 403, headers: {}, body: encodeJson({ message: 'User-Agent required' }) };
        })
        .mockResolvedValueOnce({
          status: 200,
          finalUrl: 'https://api.github.com/user',
          headers: {},
          body: encodeJson({ id: 67_890, login: 'renamed-octocat', email: null }),
        });
      const connectCredentialValues = new Map<string, string>();
      const connectResult = await authentication.complete({
        fields: { token: ' github_pat_test ' },
      }, {
        attempt: { kind: 'connect', attemptId: 'connect-attempt' },
        signal: new AbortController().signal,
        services: { http: { request } },
        attemptCredentials: {
          async get(key: string) { return connectCredentialValues.get(key) ?? null; },
          async set(key: string, value: string) { connectCredentialValues.set(key, value); },
          async delete(key: string) { connectCredentialValues.delete(key); },
        },
      } as unknown as Parameters<typeof authentication.complete>[1]);
      expect(connectResult).toEqual({
        status: 'connected',
        credentialKind: 'token',
        providerIdentity: { accountId: '12345', email: 'octocat@example.com' },
        displayName: 'octocat',
        scopes: ['repo', 'read:org'],
      });
      expect(connectCredentialValues).toEqual(new Map([['token', 'github_pat_test']]));
      expect(request).toHaveBeenNthCalledWith(1, {
        url: 'https://api.github.com/user',
        method: 'GET',
        headers: expect.objectContaining({ Authorization: 'Bearer github_pat_test' }),
        redirect: 'error',
      }, expect.objectContaining({ signal: expect.anything() }));

      const reconnectCredentialValues = new Map<string, string>();
      const reconnectResult = await authentication.complete({
        fields: { token: 'github_pat_replacement' },
      }, {
        attempt: {
          kind: 'reconnect',
          attemptId: 'reconnect-attempt',
          account: {
            service: {
              pluginId: 'happier.scm.forge.github',
              contributionId: 'github-account',
            },
            accountId: '12345',
          },
        },
        signal: new AbortController().signal,
        services: { http: { request } },
        attemptCredentials: {
          async get(key: string) { return reconnectCredentialValues.get(key) ?? null; },
          async set(key: string, value: string) { reconnectCredentialValues.set(key, value); },
          async delete(key: string) { reconnectCredentialValues.delete(key); },
        },
      } as unknown as Parameters<typeof authentication.complete>[1]);
      expect(reconnectResult).toEqual({
        status: 'connected',
        credentialKind: 'token',
        providerIdentity: { accountId: '67890' },
        displayName: 'renamed-octocat',
        scopes: [],
      });
      expect(reconnectCredentialValues).toEqual(new Map([['token', 'github_pat_replacement']]));
    } finally {
      if (typeof cleanup === 'function') await cleanup();
    }
  });

  it('does not stage a PAT when GitHub returns an invalid provider identity', async () => {
    const registrations: PluginConnectedAccountRuntime[] = [];
    const cleanup = await activate({
      actions: { register: vi.fn() },
      backgroundServices: { register: vi.fn() },
      resources: { registerDynamicResource: vi.fn() },
      scm: {
        registerHostingProvider() {
          return { dispose() {} };
        },
      },
      connectedAccounts: {
        register(_id: string, runtime: PluginConnectedAccountRuntime) {
          registrations.push(runtime);
          return { dispose() {} };
        },
      },
    } as unknown as Parameters<typeof activate>[0]);
    try {
      const authentication = registrations[0]?.authentication.modes['fine-grained-pat'];
      if (!authentication || authentication.kind !== 'manual') {
        throw new Error('GitHub fine-grained PAT mode was not registered');
      }

      const credentialValues = new Map<string, string>();
      const result = await authentication.complete({
        fields: { token: 'must-not-be-staged' },
      }, {
        attempt: { kind: 'connect', attemptId: 'invalid-identity-attempt' },
        signal: new AbortController().signal,
        services: {
          http: {
            request: vi.fn().mockResolvedValue({
              status: 200,
              finalUrl: 'https://api.github.com/user',
              headers: {},
              body: encodeJson({ id: 0, login: 'not-a-provider-account' }),
            }),
          },
        },
        attemptCredentials: {
          async get(key: string) { return credentialValues.get(key) ?? null; },
          async set(key: string, value: string) { credentialValues.set(key, value); },
          async delete(key: string) { credentialValues.delete(key); },
        },
      } as unknown as Parameters<typeof authentication.complete>[1]);

      expect(result).toMatchObject({
        status: 'unavailable',
        diagnostic: { code: 'github_identity_invalid' },
      });
      expect(credentialValues).toEqual(new Map());
      expect(JSON.stringify(result)).not.toContain('must-not-be-staged');
    } finally {
      if (typeof cleanup === 'function') await cleanup();
    }
  });
});
