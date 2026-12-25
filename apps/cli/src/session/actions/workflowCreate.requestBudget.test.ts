import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import type { StoredCredentials } from '@/persistence';
import { createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';

function makeJwt(accountId: string, tokenEpoch = 1): string {
  const payload = Buffer.from(JSON.stringify({
    sub: accountId,
    tokenEpoch,
    provenance: { v: 1, kind: 'terminal', authority: 'present_user' },
  })).toString('base64url');
  return `header.${payload}.signature`;
}

function makeWorkflowFeatures(serverIdentityId: string) {
  return FeaturesResponseSchema.parse({
    features: {
      workflows: { enabled: true },
      automations: { enabled: true },
      artifacts: { enabled: true, queryHints: { enabled: true } },
    },
    capabilities: {
      serverIdentity: { serverIdentityId },
    },
  });
}

function createArtifactFixtureServer(params: Readonly<{
  serverApiUrl: string;
  accountId: string;
  getAccountMode: () => 'e2ee' | 'plain';
  /** An encrypted Account that saves; the Home answers with its enrolled key. */
  sealing?: Readonly<{ credentials: StoredCredentials; serverId: string }>;
}>) {
  const storedRows = new Map<string, Record<string, unknown>>();
  const counts = {
    publicFeatures: 0,
    authenticatedFeatures: 0,
    automationIndex: 0,
    accountEncryption: 0,
    sealCurrentness: 0,
    artifactCreate: 0,
    artifactGet: 0,
  };
  const authenticatedTokens: string[] = [];

  vi.spyOn(axios, 'get').mockImplementation(async (url) => {
    const pathname = new URL(String(url)).pathname;
    if (pathname === '/v1/account/encryption') {
      counts.accountEncryption += 1;
      return { status: 200, data: { mode: params.getAccountMode(), updatedAt: 1 } };
    }
    if (pathname === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 && params.sealing) {
      counts.sealCurrentness += 1;
      return { status: 200, data: await createAccountSealCurrentnessFixture(params.sealing.credentials, params.sealing.serverId) };
    }
    if (pathname.startsWith('/v1/artifacts/')) {
      counts.artifactGet += 1;
      const id = decodeURIComponent(pathname.slice('/v1/artifacts/'.length));
      const row = storedRows.get(id);
      return row ? { status: 200, data: row } : { status: 404, data: { error: 'artifact_not_found' } };
    }
    return { status: 404, data: {} };
  });

  vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
    const pathname = new URL(String(url)).pathname;
    if (pathname === '/v1/artifacts') {
      counts.artifactCreate += 1;
      const payload = body as Record<string, unknown>;
      const id = String(payload.id);
      const row = {
        id,
        ownerAccountId: params.accountId,
        access: 'owner',
        publicAudience: 'none',
        encryptionMode: params.getAccountMode(),
        header: payload.header,
        body: payload.body,
        dataEncryptionKey: payload.dataEncryptionKey,
        ...(typeof payload.provenance === 'string' ? { provenance: payload.provenance } : {}),
        ...(typeof payload.provenanceDataEncryptionKey === 'string'
          ? { provenanceDataEncryptionKey: payload.provenanceDataEncryptionKey }
          : {}),
        headerVersion: 1,
        bodyVersion: 1,
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
      };
      storedRows.set(id, row);
      return { status: 200, data: row };
    }
    return { status: 404, data: {} };
  });

  vi.spyOn(axios, 'request').mockImplementation(async (config) => {
    const pathname = new URL(String(config.url)).pathname;
    if (pathname === '/v1/automations/actions/index') {
      counts.automationIndex += 1;
      return { status: 200, data: { v: 1, rows: [] } };
    }
    return { status: 404, data: {} };
  });

  return { counts, authenticatedTokens, storedRows };
}

const sampleDefinition = {
  defaults: {
    agentTarget: {
      kind: 'agent' as const,
      identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
    },
  },
  blocks: ['Write a summary'],
};

afterEach(() => {
  resetServerFeaturesClientForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('workflowCreate request budget', () => {
  it('eliminates public GET /v1/features and duplicate GET /v1/features/authenticated across workflow.definition.create and workflow.definition.get', async () => {
    const accountId = 'acct-wf-budget-1';
    const serverId = 'srv_wf-budget-1';
    const serverApiUrl = 'https://wf-budget-1.example.invalid';
    const token = makeJwt(accountId);
    const machineKey = new Uint8Array(32).fill(9);
    const credentials = {
      token,
      encryption: {
        type: 'dataKey' as const,
        machineKey,
        publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey,
        contentRoot: deriveAccountContentRootV2(machineKey),
      },
      credentialProvenance: 'stored_session' as const,
    };
    const features = makeWorkflowFeatures(serverId);
    const fixture = createArtifactFixtureServer({
      serverApiUrl,
      accountId,
      getAccountMode: () => 'e2ee',
      sealing: { credentials, serverId },
    });

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      if (url.pathname === '/v1/features') {
        fixture.counts.publicFeatures += 1;
        return Response.json(features);
      }
      if (url.pathname === '/v1/features/authenticated') {
        fixture.counts.authenticatedFeatures += 1;
        fixture.authenticatedTokens.push(String(new Headers(init?.headers).get('authorization') ?? ''));
        return Response.json(features);
      }
      return new Response(null, { status: 404 });
    }));

    const executor = createCliActionExecutorFromCredentials({
      credentials,
      readCredentials: async () => credentials,
      serverId,
      serverIdentityId: serverId,
      serverApiUrl,
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
    });

    const definitionId = '11111111-1111-4111-8111-111111111111';
    const context = {
      surface: 'cli' as const,
      authority: 'present_user' as const,
      actionCaller: { kind: 'host' as const },
      serverId,
      serverIdentityId: serverId,
    };

    const created = await executor.execute('workflow.definition.create', {
      definitionId,
      metadata: { title: 'Budget workflow' },
      definition: sampleDefinition,
    }, context);
    expect(created, JSON.stringify(created)).toMatchObject({ ok: true });

    const readback = await executor.execute('workflow.definition.get', {
      definitionId,
    }, context);
    expect(readback, JSON.stringify(readback)).toMatchObject({ ok: true });

    expect(fixture.counts.publicFeatures).toBe(0);
    expect(fixture.counts.authenticatedFeatures).toBe(1);
    expect(fixture.counts.automationIndex).toBe(1);
    expect(fixture.counts.artifactCreate).toBe(1);
    expect(fixture.counts.sealCurrentness).toBe(1);
    expect(fixture.counts.artifactGet).toBe(1);
    expect(fixture.authenticatedTokens).toEqual([`Bearer ${token}`]);
  });

  it('retries non-ready authenticated features and refreshes when the credential token rotates', async () => {
    const accountId = 'acct-wf-budget-2';
    const serverId = 'srv_wf-budget-2';
    const serverApiUrl = 'https://wf-budget-2.example.invalid';
    const token1 = makeJwt(accountId, 1);
    const token2 = makeJwt(accountId, 2);
    const machineKey = new Uint8Array(32).fill(10);
    const encryption = {
      type: 'dataKey' as const,
      machineKey,
      publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey,
    };
    let currentCredentials = { token: token1, encryption, credentialProvenance: 'stored_session' as const };
    const features = makeWorkflowFeatures(serverId);
    const fixture = createArtifactFixtureServer({
      serverApiUrl,
      accountId,
      getAccountMode: () => 'e2ee',
    });

    let failFirstAuthenticatedFetch = true;
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      if (url.pathname === '/v1/features') {
        fixture.counts.publicFeatures += 1;
        return Response.json(features);
      }
      if (url.pathname === '/v1/features/authenticated') {
        fixture.counts.authenticatedFeatures += 1;
        fixture.authenticatedTokens.push(String(new Headers(init?.headers).get('authorization') ?? ''));
        if (failFirstAuthenticatedFetch) {
          failFirstAuthenticatedFetch = false;
          return new Response('{}', { status: 503 });
        }
        return Response.json(features);
      }
      return new Response(null, { status: 404 });
    }));

    const executor = createCliActionExecutorFromCredentials({
      credentials: currentCredentials,
      readCredentials: async () => currentCredentials,
      serverId,
      serverIdentityId: serverId,
      serverApiUrl,
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
    });

    const definitionId = '22222222-2222-4222-8222-222222222222';
    const context = {
      surface: 'cli' as const,
      authority: 'present_user' as const,
      actionCaller: { kind: 'host' as const },
      serverId,
      serverIdentityId: serverId,
    };

    // 1. First read hits 503 -> must fail closed and NOT cache the error.
    const first = await executor.execute('workflow.definition.get', { definitionId }, context);
    expect(first).toMatchObject({ ok: false, errorCode: 'storage_unavailable' });
    expect(fixture.counts.authenticatedFeatures).toBe(1);

    // 2. Second read retries fresh and succeeds with ready snapshot (missing artifact -> content_unavailable).
    const second = await executor.execute('workflow.definition.get', { definitionId }, context);
    expect(second).toMatchObject({ ok: false, errorCode: 'content_unavailable' });
    expect(fixture.counts.authenticatedFeatures).toBe(2);

    // 3. Third read with same token reuses the ready snapshot.
    const third = await executor.execute('workflow.definition.get', { definitionId }, context);
    expect(third).toMatchObject({ ok: false, errorCode: 'content_unavailable' });
    expect(fixture.counts.authenticatedFeatures).toBe(2);

    // 4. Token rotation invalidates the held snapshot and fetches fresh under the new bearer.
    currentCredentials = { token: token2, encryption, credentialProvenance: 'stored_session' as const };
    const fourth = await executor.execute('workflow.definition.get', { definitionId }, context);
    expect(fourth).toMatchObject({ ok: false, errorCode: 'content_unavailable' });
    expect(fixture.counts.authenticatedFeatures).toBe(3);
    expect(fixture.authenticatedTokens).toEqual([
      `Bearer ${token1}`,
      `Bearer ${token1}`,
      `Bearer ${token2}`,
    ]);
    expect(fixture.counts.publicFeatures).toBe(0);
  });

  it('reuses admittedAccountEncryptionMode on workflow artifact store while preserving fresh mode checks when unadmitted', async () => {
    const accountId = 'acct-wf-budget-3';
    const serverId = 'srv_wf-budget-3';
    const serverApiUrl = 'https://wf-budget-3.example.invalid';
    const token = makeJwt(accountId);
    const machineKey = new Uint8Array(32).fill(11);
    const credentials = {
      token,
      encryption: {
        type: 'dataKey' as const,
        machineKey,
        publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey,
        contentRoot: deriveAccountContentRootV2(machineKey),
      },
      credentialProvenance: 'stored_session' as const,
    };
    const features = makeWorkflowFeatures(serverId);
    let serverMode: 'e2ee' | 'plain' = 'e2ee';
    const fixture = createArtifactFixtureServer({
      serverApiUrl,
      accountId,
      getAccountMode: () => serverMode,
      sealing: { credentials, serverId },
    });

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      if (url.pathname === '/v1/features') {
        fixture.counts.publicFeatures += 1;
        return Response.json(features);
      }
      if (url.pathname === '/v1/features/authenticated') {
        fixture.counts.authenticatedFeatures += 1;
        return Response.json(features);
      }
      return new Response(null, { status: 404 });
    }));

    const definitionId = '33333333-3333-4333-8333-333333333333';
    const context = {
      surface: 'cli' as const,
      authority: 'present_user' as const,
      actionCaller: { kind: 'host' as const },
      serverId,
      serverIdentityId: serverId,
    };

    // Admitted executor consumes admittedAccountEncryptionMode -> 0 GET /v1/account/encryption.
    const admittedExecutor = createCliActionExecutorFromCredentials({
      credentials,
      readCredentials: async () => credentials,
      serverId,
      serverIdentityId: serverId,
      serverApiUrl,
      admittedAccountEncryptionMode: 'e2ee',
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
    });

    const admittedCreate = await admittedExecutor.execute('workflow.definition.create', {
      definitionId,
      metadata: { title: 'Admitted workflow' },
      definition: sampleDefinition,
    }, context);
    expect(admittedCreate, JSON.stringify(admittedCreate)).toMatchObject({ ok: true });
    expect(await admittedExecutor.execute('workflow.definition.get', { definitionId }, context))
      .toMatchObject({ ok: true });
    expect(fixture.counts.accountEncryption).toBe(0);
    expect(fixture.counts.publicFeatures).toBe(0);
    expect(fixture.counts.authenticatedFeatures).toBe(1);

    // Unadmitted default executor still observes Account mode fresh on each invocation.
    const defaultExecutor = createCliActionExecutorFromCredentials({
      credentials,
      readCredentials: async () => credentials,
      serverId,
      serverIdentityId: serverId,
      serverApiUrl,
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
    });
    expect(await defaultExecutor.execute('workflow.definition.get', { definitionId }, context))
      .toMatchObject({ ok: true });
    expect(fixture.counts.accountEncryption).toBe(1);

    // The Home now says plain without a statement of the Account's own keys: this device looks again
    // and keeps using its keys (c8ee1abb825).
    serverMode = 'plain';
    const afterSwitch = await defaultExecutor.execute('workflow.definition.get', { definitionId }, context);
    expect(fixture.counts.accountEncryption).toBe(2);
    expect(afterSwitch).toMatchObject({ ok: true });
  });
});
