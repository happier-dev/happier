import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PluginAvailabilityIntentsListActionInputV1Schema } from '@happier-dev/protocol/plugins/availability';
import { ACCOUNT_SECURITY_PATH_V1 } from '@happier-dev/protocol/auth/accountSecurity';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
  ProviderConnectionsRowMutationV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import * as persistence from '@/persistence';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { emptyAccountSettingsHistoryCaptureResponse } from '@/settings/accountSettings/emptyAccountSettingsHistoryCapture.testkit';
import { installAxiosRequestMethodAdapter } from '@/testkit/http/axiosAdapter';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { captureStderr, captureStdout } from '@/testkit/logger/captureOutput';
import { handleProvidersCliCommand } from '../providers';
import { resolveProviderCliDependencies } from './deps';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => {
      if (args[0] === '/dev/tty') throw Object.assign(new Error('No controlling terminal'), { code: 'ENXIO' });
      return actual.openSync(...args);
    },
  };
});

describe('standalone Provider CLI bootstrap', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetServerFeaturesClientForTests();
    resetInMemoryAccountSettingsContextForTests();
  });

  it.each(['declarations', 'create'] as const)('uses the standalone Provider CLI for %s', async mode => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-provider-cli-'));
    const original = {
      happyHomeDir: configuration.happyHomeDir,
      settingsFile: configuration.settingsFile,
      activeServerDir: configuration.activeServerDir,
      serverUrl: configuration.serverUrl,
      apiServerUrl: configuration.apiServerUrl,
      clientEncryptionRequirement: configuration.clientEncryptionRequirement,
    };
    Object.assign(configuration, {
      happyHomeDir: directory,
      settingsFile: join(directory, 'settings.json'),
      activeServerDir: directory,
      serverUrl: 'https://standalone-provider.example.test',
      apiServerUrl: 'https://standalone-provider.example.test',
      clientEncryptionRequirement: 'follow_account',
    });
    // Credential storage and HTTP are system boundaries; contribution admission,
    // settings bootstrap and feature policy remain real.
    const claims = Buffer.from(JSON.stringify({ sub: 'provider-account',
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url');
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue({
      token: `e30.${claims}.http-fixture`, encryption: null, credentialProvenance: 'stored_session',
    });
    installAxiosRequestMethodAdapter();
    let catalog = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1;
    let revision = 7;
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v2/account/settings') return { status: 200, data: { version: 4, content: { t: 'plain', v: {} } } };
      if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, settingsVersion: 4, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return { status: 200, data: { v: 1, rows: [] } };
      if (path === ACCOUNT_SECURITY_PATH_V1) return { status: 404, data: {} };
      if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(url), []) };
      if (path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) return { status: 200, data: {
        status: 'present', revision, content: { t: 'plain', v: catalog },
      } };
      const history = emptyAccountSettingsHistoryCaptureResponse(path);
      if (history) return history;
      throw new Error(`Unexpected Home read: ${path}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      const path = new URL(String(url)).pathname;
      if (path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) {
        const mutation = ProviderConnectionsRowMutationV1Schema.parse(body);
        expect(mutation.expectedRevision).toBe(revision);
        if (mutation.content?.t !== 'plain') throw new Error('Expected a plain catalog mutation');
        catalog = mutation.content.v;
        revision += 1;
        return { status: 200, data: { status: 'updated', revision, cursor: revision } };
      }
      if (path === '/v1/artifacts/read') return artifactReadResponse(body, () => null);
      // The Home's answer for an Account that never changed a plugin setting.
      const { pluginIds } = PluginAvailabilityIntentsListActionInputV1Schema.parse(body);
      return { status: 200, data: { availabilityCursor: 0, pluginIds, nextCursor: null, failedPluginIds: [],
        intentReads: (pluginIds ?? []).map(pluginId => ({ pluginId,
          response: { availabilityCursor: 0, hostingCapability: { enabled: false }, intent: null, release: null,
            uiArtifacts: [], packageAssets: [] } })) } };
    });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({
      features: { providers: { enabled: true } }, capabilities: {},
    })));
    try {
      if (mode === 'create') {
        const input = new PassThrough();
        const stdin = Object.getOwnPropertyDescriptor(process, 'stdin')!;
        Object.defineProperty(process, 'stdin', { value: input, configurable: true });
        const stdout = captureStdout();
        const stderr = captureStderr();
        const exitCode = process.exitCode;
        // The real readline interface resumes stdin once for each question.
        const answers = ['Engineering gateway\n', '\n'];
        input.on('resume', () => {
          const answer = answers.shift();
          if (answer !== undefined) input.write(answer);
        });
        try {
          const args = ['providers', 'add', '--custom', '--protocol', 'openai-chat', '--base-url',
            'https://gateway.example.test/v1', '--catalog', 'manual', '--credential-style', 'bearer', '--json'];
          await handleProvidersCliCommand({ args, rawArgv: ['node', 'happier', ...args], terminalRuntime: null });
          const envelope = JSON.parse(stdout.text());
          expect(envelope.ok, stdout.text()).toBe(true);
          expect(envelope).toMatchObject({ kind: 'providers_add', data: { created: true } });
          expect(catalog.connections).toEqual([expect.objectContaining({ displayName: 'Engineering gateway' })]);
          expect(stderr.text()).toContain('Provider connection name');
          expect(stderr.text()).toContain('API key');
        } finally {
          stdout.restore();
          stderr.restore();
          Object.defineProperty(process, 'stdin', stdin);
          input.destroy();
          process.exitCode = exitCode;
        }
        return;
      }
      const deps = await resolveProviderCliDependencies();
      const snapshot = await deps.loadSnapshot();
      expect(snapshot.machineId).toBeTruthy();
      expect([...snapshot.registry.providersByContributionKey.values()])
        .toEqual(expect.arrayContaining([expect.objectContaining({ pluginId: 'happier.provider.deepseek' })]));
      // A declaration projection does not fabricate executable currentness.
      expect(snapshot.registry.runtimeRegistryGeneration).toBeUndefined();
    } finally {
      Object.assign(configuration, original);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('overlaps server feature decision and stored credentials read while preserving feature-disabled precedence', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const requestsMayFinish = Promise.withResolvers<void>();
    const home = 'https://provider-cli-overlap.example.test';
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async url => {
      expect(String(url)).toBe(`${home}/v1/features`);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await requestsMayFinish.promise;
      inFlight--;
      return Response.json({ features: { providers: { enabled: false } }, capabilities: {} });
    }));
    vi.spyOn(persistence, 'readStoredCredentials').mockImplementation(async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // The public feature cache may schedule its HTTP request after the credential read begins.
      await requestsMayFinish.promise;
      inFlight--;
      return null;
    });
    const dependencies = runWithServerHttpBaseUrl(home, () => resolveProviderCliDependencies());
    await Promise.all([
      expect(dependencies).rejects.toMatchObject({ code: 'provider_feature_disabled' }),
      vi.waitFor(() => expect(maxInFlight).toBe(2)).finally(requestsMayFinish.resolve),
    ]);
  });
});
