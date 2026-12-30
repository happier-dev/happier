import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createDeferred } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { storage } from '@/sync/domains/state/storage';
import { settingsParse } from '@/sync/domains/settings/settings';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { disconnectActiveServerConnection, restoreConnectionToActiveServer } from '@/sync/runtime/orchestration/connectionManager';
import {
  normalizeRecipientContractV1,
} from '@happier-dev/protocol/plugins/recipientContractV1';
import {
  VoiceProviderContributionSchema,
} from '@happier-dev/protocol/plugins/contributions/voice';
import {
  captureActiveServerAccountScopeLifetime,
  retireActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import { sync } from '@/sync/sync';
import {
  applySavedSecretCatalogPage,
  invalidateSavedSecretCatalog,
  resetSavedSecretCatalogSnapshotsForTests,
  resolveSavedSecretReference,
} from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { mutateScopedAccountVoiceCredentialSource } from './accountVoiceCredential';
import { ConnectedAccountCatalogRowMutationV1Schema, ConnectedPurposeCatalogV1Schema } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import {
  applyConnectedAccountCatalogSnapshot,
  resetConnectedAccountCatalogSnapshotsForTests,
} from '@/sync/store/settings/connectedAccountCatalogSnapshot';

import {
  createAccountVoiceCredentialAuthorityLease,
  createAccountVoiceOperationService as createQualifiedAccountVoiceOperationService,
} from './accountVoiceOperationService';
import { createVoiceClientRawCredentialAccess } from './rawCredentialClient';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { refreshSavedSecretCatalog } from '@/sync/engine/settings/savedSecretCatalogEngine';

const contribution = Object.freeze({
  pluginId: 'happier.voice.openai',
  localId: 'realtime-openai',
});

const rawCredentialIdentity = Object.freeze({
  pluginId: contribution.pluginId,
  contributionId: contribution.localId,
  artifactId: 'voice-runtime-web',
  artifactDigest: `sha256:${'a'.repeat(64)}`,
  hostAppVersion: '2.0.0',
  hostUiApiVersion: '1.0.0',
  reactVersion: '19.0.0',
  reactNativeVersion: '0.83.4',
  platform: 'web' as const,
  channel: 'internal' as const,
  nativeCapabilitiesDigest: `sha256:${'b'.repeat(64)}`,
  projectionGeneration: 12,
});

const rawCredentialRequest = Object.freeze({
  kind: 'httpHeaders' as const,
  origin: 'https://voice.example.test',
  headerNames: Object.freeze(['authorization']),
});

type TestConnectedAccountPurposeBindings = Readonly<{
  v: 1;
  bindings: readonly Readonly<{
    purpose: Readonly<{
      consumer: typeof contribution;
      purpose: string;
    }>;
    target: Readonly<{
      kind: 'account';
      account: Readonly<{
        service: Readonly<{ pluginId: string; localId: string }>;
        accountId: string;
      }>;
    }>;
  }>[];
}>;

let credentialFixture = {
    settingsScope: Object.freeze({ serverId: 'server-1', accountId: 'account-1' }) as Readonly<{
      serverId: string;
      accountId: string;
    }> | null,
    settings: {
      voiceSettingsV1: {
        providers: {
          'happier.voice.openai/realtime-openai': {
            schemaVersion: 1,
            config: {
              model: 'gpt-realtime',
              session: { voice: 'marin', modalities: ['audio', 'text'] },
            },
          },
        },
        credentialBindings: [{
          contribution: {
            pluginId: 'happier.voice.openai',
            localId: 'realtime-openai',
          },
          credentialSlotId: 'api_key',
          credentialSource: { kind: 'savedSecret' as 'savedSecret' | 'connectedAccount' | 'none' },
          credentialBindings: { account: { api_key: 'secret-1' } },
        }],
      },
      secrets: [{
        id: 'secret-1',
        name: 'OpenAI',
        kind: 'apiKey' as const,
        encryptedValue: { _isSecretValue: true as const, value: 'account-secret' },
        createdAt: 1,
        updatedAt: 1,
      }],
      connectedPurposes: undefined as TestConnectedAccountPurposeBindings | undefined,
    },
      profile: {
      connectedServicesV2: [] as Array<{
        serviceId: string;
        profiles: Array<{ profileId: string; status: string; kind: string }>;
        groups: Array<{
          groupId: string;
          activeProfileId: string;
          generation: number;
          memberProfileIds: string[];
        }>;
      }>,
      connectedServiceCredentialRevisionsV1: [] as Array<{
        serviceId: string;
        profileId: string;
        credentialRevision: string;
      }>,
    },
};

// Domain fixtures write the real store; Account admission and retirement remain
// owned by the real connection/Sync harness, not a selected-Home mock.
const accountFixture = {
  get state() { return credentialFixture; },
  set state(value: typeof credentialFixture) {
    credentialFixture = value;
    const { connectedPurposes, ...settings } = value.settings;
    if (value.settingsScope) applyConnectedAccountCatalogSnapshot(value.settingsScope, 'purposes', {
      status: 'ready', revision: 1, record: { key: 'purposes', value: ConnectedPurposeCatalogV1Schema.parse(connectedPurposes ?? { v: 1, bindings: [] }) },
    }, true);
    storage.setState({
      settingsScope: value.settingsScope,
      settings: settingsParse(settings),
    });
  },
};
vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
let accountScope = { serverId: 'server-1', accountId: 'account-1' };

// The Home's authorized Saved Secret catalog read is the network boundary; the
// catalog engine, snapshot store and resolver below it stay real.
const catalogBoundary = {
  readMetadata: vi.fn(async () => Response.json({ resources: [] })),
  readMaterials: vi.fn(async (_query?: URLSearchParams) => Response.json({ resources: [] })),
};
let accountRowBoundary: ((path: string, init?: RequestInit) => Response | null) | null = null;

function createSettings(
  secretId: string,
  updatedAt: number,
) {
  return {
    voiceSettingsV1: {
      providers: {
        'happier.voice.openai/realtime-openai': {
          schemaVersion: 1,
          config: {
            model: 'gpt-realtime',
            session: { voice: 'marin', modalities: ['audio', 'text'] },
          },
        },
      },
      credentialBindings: [{
        contribution,
        credentialSlotId: 'api_key',
        credentialSource: { kind: 'savedSecret' as 'savedSecret' | 'connectedAccount' | 'none' },
        credentialBindings: { account: { api_key: secretId } },
      }],
    },
    secrets: [{
      id: secretId,
      name: 'OpenAI',
      kind: 'apiKey' as const,
      encryptedValue: { _isSecretValue: true as const, value: `account-secret-${updatedAt}` },
      createdAt: 1,
      updatedAt,
    }],
    connectedPurposes: undefined as TestConnectedAccountPurposeBindings | undefined,
  };
}

function createMachineOverrideSettings(machineSecretUpdatedAt: number) {
  const settings = createSettings('account-secret', 1);
  return {
    ...settings,
    voiceSettingsV1: {
      ...settings.voiceSettingsV1,
      credentialBindings: [{
        ...settings.voiceSettingsV1.credentialBindings[0]!,
        credentialBindings: {
          account: { api_key: 'account-secret' },
          byMachineId: { 'machine-1': { api_key: 'machine-secret' } },
        },
      }],
    },
    secrets: [
      ...settings.secrets,
      {
        id: 'machine-secret',
        name: 'Machine OpenAI',
        kind: 'apiKey' as const,
        encryptedValue: {
          _isSecretValue: true as const,
          value: `machine-secret-${machineSecretUpdatedAt}`,
        },
        createdAt: 1,
        updatedAt: machineSecretUpdatedAt,
      },
    ],
  };
}

const recipientContract = normalizeRecipientContractV1({
  version: 1 as const,
  package: Object.freeze({
    pluginId: 'happier.voice.openai',
    source: Object.freeze({ kind: 'bundled' as const, locator: '@happier-dev/plugins-openai' }),
  }),
  publisher: Object.freeze({ trust: 'bundled' as const, identity: 'happier:first-party' }),
  contribution: Object.freeze({ pluginId: 'happier.voice.openai', localId: 'realtime-openai' }),
  credentialSlot: Object.freeze({ id: 'api_key', scope: 'account' as const }),
  operations: Object.freeze([Object.freeze({
    id: 'client-auth',
    purpose: 'voice.client-auth',
    credentialSlotId: 'api_key',
    effect: 'read' as const,
    request: Object.freeze({
      origin: 'https://api.openai.com',
      pathTemplate: '/v1/realtime/client_secrets',
      queryTemplate: Object.freeze([]),
      headerTemplate: Object.freeze([
        Object.freeze({ name: 'accept', value: 'application/json' }),
        Object.freeze({ name: 'content-type', value: 'application/json' }),
      ]),
      bodyTemplate: Object.freeze({ kind: 'json' as const, value: Object.freeze({}) }),
      method: 'POST' as const,
      credential: Object.freeze({
        kind: 'httpHeader' as const,
        name: 'authorization',
        format: 'bearer' as const,
      }),
      redirect: 'error' as const,
      maxBodyBytes: 64 * 1024,
      contentTypes: Object.freeze(['application/json']),
    }),
    parameters: Object.freeze({
      schema: Object.freeze({
        type: 'object' as const,
        properties: Object.freeze({
          body: Object.freeze({ type: 'object' as const, additionalProperties: true }),
        }),
        required: Object.freeze(['body']),
        additionalProperties: false,
      }),
      mapping: Object.freeze([Object.freeze({
        parameter: 'body',
        target: Object.freeze({ kind: 'body' as const, pointer: '' }),
      })]),
    }),
    response: Object.freeze({
      maxBytes: 64 * 1024,
      contentTypes: Object.freeze(['application/json']),
    }),
  })]),
});

const phaseSeparatedCredentialDeclaration = VoiceProviderContributionSchema.parse({
  id: contribution.localId,
  title: 'OpenAI Realtime',
  kind: 'conversation',
  roles: ['realtime_conversation'],
  platforms: ['web'],
  capabilities: { turn: { cancelResponse: true, bargeIn: false } },
  credentials: {
    slot: { id: 'api_key', purpose: 'voice.client-auth', title: 'API key' },
    requirement: { kind: 'always' },
    sources: [{
      kind: 'savedSecret',
      secretKinds: ['apiKey'],
      operationProjections: [{
        kind: 'recipientCredential',
        operation: 'client-auth',
        phase: 'connection',
        format: 'bearer',
      }],
    }, {
      kind: 'connectedAccount',
      service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
      operationProjections: [{
        kind: 'materializedHttpHeaders',
        operation: 'client-auth',
        phase: 'prepare',
        request: {
          kind: 'httpHeaders',
          origin: 'https://api.openai.com',
          headerNames: ['authorization'],
        },
        requiredHeaderNames: ['authorization'],
        allowedHeaderNames: ['authorization'],
      }],
    }],
    hostMediated: { operations: recipientContract.operations },
  },
  client: {
    artifactId: 'voice-runtime-web',
    exportName: 'activate',
  },
});
if (phaseSeparatedCredentialDeclaration.kind !== 'conversation') {
  throw new Error('expected conversation credential declaration');
}

/**
 * The same declaration published by a party that could rewrite where the raw
 * key is sent. Only this publisher class carries a re-approval fence.
 */
const externalRecipientContract = normalizeRecipientContractV1({
  ...recipientContract,
  package: { pluginId: 'happier.voice.openai', source: { kind: 'package', locator: '@acme/voice' } },
  publisher: { trust: 'verified' as const, identity: 'npm:https://registry.npmjs.org:@acme' },
});

const multiPurposeRecipientContract = normalizeRecipientContractV1({
  ...recipientContract,
  operations: [
    ...recipientContract.operations,
    {
      id: 'voices',
      purpose: 'voice.catalog.voices',
      credentialSlotId: 'api_key',
      effect: 'read',
      request: {
        ...recipientContract.operations[0]!.request,
        pathTemplate: '/v1/audio/voices',
      },
      parameters: recipientContract.operations[0]!.parameters,
      response: {
        maxBytes: 64 * 1024,
        contentTypes: ['application/json'],
      },
    },
  ],
});

const defaultCredentialDeclaration = (() => {
  const declaration = VoiceProviderContributionSchema.parse({
  id: contribution.localId,
  title: 'OpenAI Realtime',
  kind: 'conversation',
  roles: ['realtime_conversation'],
  platforms: ['web'],
  capabilities: { turn: { cancelResponse: true, bargeIn: false } },
  credentials: {
    slot: { id: 'api_key', purpose: 'voice.client-auth', title: 'API key' },
    requirement: { kind: 'always' },
    sources: [{
      kind: 'savedSecret',
      secretKinds: ['apiKey'],
      operationProjections: multiPurposeRecipientContract.operations.map((operation) => ({
        kind: 'recipientCredential' as const,
        operation: operation.id,
        phase: 'prepare' as const,
        format: 'bearer' as const,
      })),
    }, {
      kind: 'connectedAccount',
      service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
      operationProjections: [{
        kind: 'materializedHttpHeaders',
        operation: 'client-auth',
        phase: 'prepare',
        request: {
          kind: 'httpHeaders',
          origin: 'https://api.openai.com',
          headerNames: ['authorization', 'chatgpt-account-id'],
        },
        requiredHeaderNames: ['authorization'],
        allowedHeaderNames: ['authorization', 'chatgpt-account-id'],
      }],
    }, {
      kind: 'connectedAccount',
      service: { pluginId: 'happier.voice.openai', localId: 'openai' },
      operationProjections: [{
        kind: 'materializedHttpHeaders',
        operation: 'voices',
        phase: 'prepare',
        request: {
          kind: 'httpHeaders',
          origin: 'https://api.openai.com',
          headerNames: ['authorization'],
        },
        requiredHeaderNames: ['authorization'],
        allowedHeaderNames: ['authorization'],
      }],
    }],
    hostMediated: { operations: multiPurposeRecipientContract.operations },
  },
  client: {
    artifactId: 'voice-runtime-web',
    exportName: 'activate',
  },
  });
  if (declaration.kind !== 'conversation') {
    throw new Error('expected conversation credential declaration');
  }
  return declaration;
})();

function createAccountVoiceOperationService(
  input: Omit<
    Parameters<typeof createQualifiedAccountVoiceOperationService>[0],
    'contribution' | 'declaration' | 'phase'
  >,
) {
  return createQualifiedAccountVoiceOperationService({
    ...input,
    contribution,
    declaration: defaultCredentialDeclaration,
    phase: 'prepare',
  });
}

function requestClientAuth(service: ReturnType<typeof createAccountVoiceOperationService>) {
  return service.request({
    operationId: 'client-auth',
    parameters: {
      body: {
        session: {
          type: 'realtime',
          model: 'gpt-realtime',
          audio: { output: { voice: 'marin' } },
        },
      },
    },
    signal: new AbortController().signal,
  });
}

async function retireAndReenterSameAccount(): Promise<void> {
  if (!connection) throw new Error('Expected a mounted test Account');
  const settings = storage.getState().settings;
  await disconnectActiveServerConnection();
  await restoreConnectionToActiveServer(connection.credentials);
  expect(storage.getState().profileScope).toEqual(accountScope);
  expect(storage.getState().settingsScope).toEqual(accountScope);
  storage.setState({ settings });
  expect(captureActiveServerAccountScopeLifetime()).not.toBeNull();
}

// Cold shared-graph transformation is not part of the Account admission budget.
await loadSyncSingletonForTests();

describe('account Voice operation service', () => {
  beforeEach(async () => {
    accountRowBoundary = null;
    catalogBoundary.readMetadata.mockReset();
    catalogBoundary.readMaterials.mockReset();
    resetConnectedAccountCatalogSnapshotsForTests();
    resetSavedSecretCatalogSnapshotsForTests();
    retireActiveServerAccountScopeLifetime();
    connection = await restoreServerAccountForTest({
      serverUrl: 'https://voice-home.example.test',
      accountId: 'account-1',
      request: async (url, init) => {
        const path = new URL(String(url)).pathname;
        const rowResponse = accountRowBoundary?.(path, init);
        if (rowResponse) return rowResponse;
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
        if (path === '/v1/account/entity-rows/connected-accounts/purposes') return Response.json({
          status: 'present', revision: 1, content: { t: 'plain', v: { key: 'purposes',
            value: credentialFixture.settings.connectedPurposes ?? { v: 1, bindings: [] } } },
        });
        if (path === '/v1/account/saved-secrets/resources') return catalogBoundary.readMetadata();
        if (path === '/v1/account/saved-secrets/resources/materials') return catalogBoundary.readMaterials(new URL(String(url)).searchParams);
        return Response.json({}, { status: 404 });
      },
    });
    await sync.awaitBootstrapForegroundAcquisition();
    accountScope = { serverId: connection.home.id, accountId: 'account-1' };
    expect(storage.getState().profileScope).toEqual(accountScope);
    expect(captureActiveServerAccountScopeLifetime()).not.toBeNull();
    accountFixture.state = {
      settingsScope: accountScope,
      settings: createSettings('secret-1', 1),
      profile: {
        connectedServicesV2: [],
        connectedServiceCredentialRevisionsV1: [],
      },
    };
  });

  afterEach(async () => {
    await connection?.dispose();
    connection = null;
  });

  it('commits an external catalog transaction even when its paired Settings are unchanged', async () => {
    let catalogCommitted = false;
    const result = await sync.mutateAccountSettingsOnce({
      expectedSettingsScope: accountScope,
      expectedSettingsVersion: 1,
      mutate: raw => ({ settings: { ...raw }, value: 'catalog-reference' }),
      // The remote transaction is the boundary. Settings preparation and the
      // one-shot decision remain the real Sync owner.
      commitPrepared: async prepared => {
        expect(prepared.content).toEqual({ t: 'plain', v: {} });
        catalogCommitted = true;
        return { status: 'applied', settingsVersion: prepared.expectedSettingsVersion + 1 };
      },
    });
    expect(result).toMatchObject({ status: 'applied', settingsVersion: 2, value: 'catalog-reference' });
    expect(catalogCommitted).toBe(true);
  });

  it('refuses an existing Voice shared-secret binding after its use grant was revoked before the paired write', async () => {
    const selectedRef = 'happier:shared-secret:v1:resource-voice-bound';
    let persistedSettings: Readonly<Record<string, unknown>> = {};
    let purposeRevision = 1;
    accountRowBoundary = (path, init) => {
      if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: persistedSettings }, version: 1 });
      if (path !== '/v1/account/entity-rows/connected-accounts/purposes') return null;
      if (init?.method !== 'POST') return Response.json({ status: 'present', revision: purposeRevision,
        content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } },
      });
      // Genuine Account HTTP boundary: preserve the old omitted-proof behavior
      // so this regression exercises the caller's canonical resource admission.
      const mutation = ConnectedAccountCatalogRowMutationV1Schema.parse(JSON.parse(String(init.body)));
      if (mutation.settingsMutation?.content?.t !== 'plain') throw new Error('expected plain paired Settings');
      persistedSettings = mutation.settingsMutation.content.v;
      purposeRevision += 1;
      return Response.json({ status: 'updated', revision: purposeRevision, cursor: purposeRevision, settingsVersion: 2 });
    };
    // The picker can have shown a formerly usable resource. The current Home
    // no longer returns its material, and no catalog/Settings mutation may land.
    await expect(mutateScopedAccountVoiceCredentialSource({
      scope: accountScope,
      mutation: { contribution, credentialSlotId: 'api_key', selection: { kind: 'savedSecret' },
        expectedSettingsVersion: 1,
        savedSecretMutation: { kind: 'bindVoiceCredentialSavedSecret',
          target: { contribution, credentialSlotId: 'api_key', machineId: null },
          secretId: selectedRef, expectedSecretId: null, expectedSecretUpdatedAt: null,
        },
      },
      resolveCurrentDeclaration: () => defaultCredentialDeclaration,
    })).rejects.toThrow();
    expect(persistedSettings).toEqual({});
    expect(purposeRevision).toBe(1);
  });

  it('pairs a live existing Voice shared-secret binding with its admitted resource revision', async () => {
    const selectedRef = 'happier:shared-secret:v1:resource-voice-bound';
    let persistedSettings: Readonly<Record<string, unknown>> = {};
    let purposeRevision = 1;
    const entry = {
      ref: selectedRef, source: 'shared_resource', relationship: 'owner',
      name: 'Voice key', kind: 'apiKey', revision: 7, materialStatus: 'ready',
      capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
    };
    catalogBoundary.readMetadata.mockImplementationOnce(async () => Response.json({ resources: [entry] }));
    catalogBoundary.readMaterials.mockImplementationOnce(async () => Response.json({ resources: [{
      resourceId: 'resource-voice-bound', encryptionMode: 'plain', recipientEnvelope: null,
      storedContent: { t: 'plain', v: { v: 1, name: 'Voice key', kind: 'apiKey', value: 'private-voice-key' } },
      entry,
    }] }));
    accountRowBoundary = (path, init) => {
      if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: persistedSettings }, version: 1 });
      if (path !== '/v1/account/entity-rows/connected-accounts/purposes') return null;
      if (init?.method !== 'POST') return Response.json({ status: 'present', revision: purposeRevision,
        content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } },
      });
      const mutation = ConnectedAccountCatalogRowMutationV1Schema.parse(JSON.parse(String(init.body)));
      expect(mutation.referencedSavedSecretIds).toEqual([selectedRef]);
      expect(mutation.savedSecretRevisions).toEqual([{ resourceId: 'resource-voice-bound', expectedRevision: 7 }]);
      if (mutation.settingsMutation?.content?.t !== 'plain') throw new Error('expected plain paired Settings');
      persistedSettings = mutation.settingsMutation.content.v;
      purposeRevision += 1;
      return Response.json({ status: 'updated', revision: purposeRevision, cursor: purposeRevision, settingsVersion: 2 });
    };
    await expect(mutateScopedAccountVoiceCredentialSource({
      scope: accountScope,
      mutation: { contribution, credentialSlotId: 'api_key', selection: { kind: 'savedSecret' },
        expectedSettingsVersion: 1,
        savedSecretMutation: { kind: 'bindVoiceCredentialSavedSecret',
          target: { contribution, credentialSlotId: 'api_key', machineId: null },
          secretId: selectedRef, expectedSecretId: null, expectedSecretUpdatedAt: null,
        },
      },
      resolveCurrentDeclaration: () => defaultCredentialDeclaration,
    })).resolves.toMatchObject({ status: 'applied', settingsVersion: 2 });
    expect(purposeRevision).toBe(2);
    expect(JSON.stringify(persistedSettings)).toContain(selectedRef);
    expect(JSON.stringify(persistedSettings)).not.toContain('private-voice-key');
  });

  it('can select no Voice credential without spending the revoked previous shared-secret reference', async () => {
    const selectedRef = 'happier:shared-secret:v1:resource-voice-revoked';
    let persistedSettings: Readonly<Record<string, unknown>> = { ...createSettings(selectedRef, 7), secrets: [] };
    accountRowBoundary = (path, init) => {
      if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: persistedSettings }, version: 1 });
      if (path !== '/v1/account/entity-rows/connected-accounts/purposes') return null;
      if (init?.method !== 'POST') return Response.json({ status: 'present', revision: 1,
        content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } },
      });
      const mutation = ConnectedAccountCatalogRowMutationV1Schema.parse(JSON.parse(String(init.body)));
      expect(mutation.referencedSavedSecretIds).toEqual([]);
      if (mutation.settingsMutation?.content?.t !== 'plain') throw new Error('expected plain paired Settings');
      persistedSettings = mutation.settingsMutation.content.v;
      return Response.json({ status: 'updated', revision: 2, cursor: 2, settingsVersion: 2 });
    };
    await expect(mutateScopedAccountVoiceCredentialSource({
      scope: accountScope,
      mutation: { contribution, credentialSlotId: 'api_key', selection: { kind: 'none' }, expectedSettingsVersion: 1 },
      resolveCurrentDeclaration: () => defaultCredentialDeclaration,
    })).resolves.toMatchObject({ status: 'applied', settingsVersion: 2 });
    const settings = settingsParse(persistedSettings);
    expect(settings.voiceSettingsV1.credentialBindings[0]?.credentialSource).toEqual({ kind: 'none' });
  });

  it('retires credential authority when its qualified purpose catalog changes without a Settings write', () => {
    const settings = createSettings('secret-1', 1);
    accountFixture.state = {
      ...accountFixture.state,
      settings: {
        ...settings,
        voiceSettingsV1: {
          ...settings.voiceSettingsV1,
          credentialBindings: [{
            ...settings.voiceSettingsV1.credentialBindings[0]!,
            credentialSource: { kind: 'connectedAccount' },
          }],
        },
      },
    };
    const publish = (accountId: string) => applyConnectedAccountCatalogSnapshot(accountScope, 'purposes', {
      status: 'ready', revision: 1,
      record: { key: 'purposes', value: { v: 1, bindings: [{
        purpose: { consumer: contribution, purpose: 'voice.client-auth' },
        target: { kind: 'account', account: {
          service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId,
        } },
      }] } },
    }, true);
    publish('first-account');
    const lease = createAccountVoiceCredentialAuthorityLease({
      contribution, providerId: 'happier.voice.openai/realtime-openai', credentialSlotId: 'api_key',
      purpose: { consumer: contribution, purpose: 'voice.client-auth' }, isCurrent: () => true,
    });
    expect(lease.isCurrent()).toBe(true);
    publish('second-account');
    expect(lease.isCurrent()).toBe(false);
  });

  it.each(['ready', 'absent', 'failed'] as const)('awaits the first Saved Secret metadata resolution before credential admission (%s)', async outcome => {
    const ref = 'happier:shared-secret:v1:first-call';
    accountFixture.state = { ...accountFixture.state, settings: { ...createSettings(ref, 1), secrets: [] } };
    const readStarted = createDeferred<void>();
    const read = createDeferred<Response>();
    catalogBoundary.readMetadata.mockImplementationOnce(() => { readStarted.resolve(); return read.promise; });
    const catalogRead = refreshSavedSecretCatalog(accountScope, { includeMaterial: false }).catch(() => undefined);
    await readStarted.promise;
    expect(resolveSavedSecretReference(accountScope, [], ref).status).toBe('temporarily_unavailable');
    const service = createAccountVoiceOperationService({ providerId: 'happier.voice.openai/realtime-openai',
      recipientContract, signal: new AbortController().signal, isCurrent: () => true });
    let settled = false;
    const admission = service.inspectAvailability().then(() => ({ ok: true as const }), error => ({ ok: false as const, error }))
      .finally(() => { settled = true; });
    await Promise.race([readStarted.promise, admission]);
    const pendingBeforeRead = !settled;
    const entry = { ref, source: 'shared_resource', relationship: 'owner', name: 'Voice', kind: 'apiKey',
      encryptionMode: 'plain', owner: null, accessSources: [{ kind: 'account' }], audience: null, ownerAccountId: null,
      revision: 1, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } };
    read.resolve(outcome === 'failed' ? Response.json({}, { status: 503 }) : Response.json({ resources: outcome === 'absent' ? [] : [entry] }));
    const result = await admission;
    await catalogRead;
    if (outcome === 'ready') expect(result).toEqual({ ok: true });
    else expect(result).toMatchObject({ ok: false, error: { code: outcome === 'absent' ? 'credential_unavailable' : 'service_temporarily_unavailable' } });
    expect(pendingBeforeRead).toBe(true);
    expect(catalogBoundary.readMetadata).toHaveBeenCalledTimes(1);
    expect(catalogBoundary.readMaterials).toHaveBeenCalledTimes(0);
  });

  it('uses a shared-only catalog ref and fails closed once that scoped material is stale', async () => {
    const ref = 'happier:shared-secret:v1:resource-voice';
    const scope = accountScope;
    applySavedSecretCatalogPage({
      scope,
      entries: [{
        ref,
        source: 'shared_resource',
        relationship: 'recipient',
        name: 'Shared voice key',
        kind: 'apiKey',
        encryptionMode: 'e2ee',
        owner: {
          kind: 'account',
          accountId: 'owner-1',
          name: 'Owner',
          firstName: 'Owner',
          lastName: null,
          username: 'owner',
          avatarUrl: null,
        },
        accessSources: [{ kind: 'account' }],
        audience: null,
        ownerAccountId: null,
        revision: 7,
        materialStatus: 'ready',
        capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false },
      }],
      materializedSecrets: [{
        id: ref,
        name: 'Shared voice key',
        kind: 'apiKey',
        encryptedValue: { _isSecretValue: true, value: 'shared-opened-value' },
        createdAt: 1,
        updatedAt: 7,
      }],
      observedAt: 1,
    });
    accountFixture.state = {
      ...accountFixture.state,
      settings: {
        ...createSettings(ref, 7),
        secrets: [],
      },
    };

    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract: externalRecipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch: vi.fn(async () => new Response('{}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })),
    });
    await expect(service.inspectAvailability()).resolves.toBeUndefined();

    invalidateSavedSecretCatalog(scope);
    await expect(service.inspectAvailability()).rejects.toMatchObject({ code: 'voice_account_operation_cancelled' });
  });

  it('inspects Saved Secret metadata and requests material only for the selected revision at use', async () => {
    const resourceId = 'resource-voice-exact';
    const ref = `happier:shared-secret:v1:${resourceId}`;
    const entry = {
      ref, source: 'shared_resource', relationship: 'owner', name: 'Voice key', kind: 'apiKey',
      encryptionMode: 'plain', owner: null, accessSources: [{ kind: 'account' }], audience: null, ownerAccountId: null,
      revision: 3, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
    };
    catalogBoundary.readMetadata.mockImplementation(async () => Response.json({ resources: [entry] }));
    catalogBoundary.readMaterials.mockImplementation(async () => Response.json(SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{
      resourceId, encryptionMode: 'plain', entry, recipientEnvelope: null,
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
        content: { v: 1, name: 'Voice key', kind: 'apiKey', value: 'exact-fixture-value' } }),
    }] })));
    accountFixture.state = { ...accountFixture.state, settings: { ...createSettings(ref, 3), secrets: [] } };
    const fetch = vi.fn(async (_url: Parameters<typeof globalThis.fetch>[0], _init?: RequestInit) => new Response('{}', {
      status: 200, headers: { 'content-type': 'application/json' },
    }));
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai', recipientContract,
      signal: new AbortController().signal, isCurrent: () => true, fetch,
    });

    await expect(service.inspectAvailability()).resolves.toBeUndefined();
    expect(catalogBoundary.readMaterials).toHaveBeenCalledTimes(0);
    await requestClientAuth(service);
    expect(catalogBoundary.readMaterials.mock.calls.map(([query]) => [query?.get('resourceId'), query?.get('expectedRevision')]))
      .toEqual([[resourceId, '3']]);
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('authorization')).toBe('Bearer exact-fixture-value');
  });

  it('re-reads the Home before a new request spends a shared secret whose revocation hint was missed', async () => {
    const ref = 'happier:shared-secret:v1:resource-voice-revoked';
    const scope = accountScope;
    applySavedSecretCatalogPage({
      scope,
      entries: [{
        ref,
        source: 'shared_resource',
        relationship: 'recipient',
        name: 'Shared voice key',
        kind: 'apiKey',
        encryptionMode: 'plain',
        owner: null,
        accessSources: [{ kind: 'account' }],
        audience: null,
        ownerAccountId: null,
        revision: 3,
        materialStatus: 'ready',
        capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false },
      }],
      materializedSecrets: [{
        id: ref,
        name: 'Shared voice key',
        kind: 'apiKey',
        encryptedValue: { _isSecretValue: true, value: 'revoked-shared-value' },
        createdAt: 1,
        updatedAt: 3,
      }],
      observedAt: 1,
    });
    accountFixture.state = {
      ...accountFixture.state,
      settings: { ...createSettings(ref, 3), secrets: [] },
    };
    // The owner removed the grant; the AccountChange that would have said so
    // never arrived, so the local catalog still holds a ready row.
    const fetch = vi.fn(async () => new Response('{}', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract: externalRecipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch,
    });

    // The re-read withdrew the captured authority, which the service reports
    // as a cancelled operation, exactly as for any authority change.
    await expect(requestClientAuth(service)).rejects.toMatchObject({ code: 'voice_account_operation_cancelled' });
    expect(catalogBoundary.readMaterials.mock.calls.map(([query]) => [query?.get('resourceId'), query?.get('expectedRevision')]))
      .toEqual([['resource-voice-revoked', '3']]);
    // The revoked value never reached the Provider.
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not re-materialize a changed machine-scoped secret during one live raw invocation', async () => {
    accountFixture.state = {
      ...accountFixture.state,
      settings: createMachineOverrideSettings(1),
    };
    const lease = createAccountVoiceCredentialAuthorityLease({
      contribution,
      providerId: 'happier.voice.openai/realtime-openai',
      credentialSlotId: 'api_key',
      purpose: { consumer: contribution, purpose: 'voice.client-auth' },
      machineId: 'machine-1',
      isCurrent: () => true,
    });
    const invoke = vi.fn(async () => ({
      ok: true,
      materialization: {
        kind: 'httpHeaders' as const,
        headers: { authorization: 'Bearer machine-secret' },
      },
      credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
    }));
    const raw = createVoiceClientRawCredentialAccess({
      identity: rawCredentialIdentity,
      phase: 'connection',
      signal: new AbortController().signal,
      isCurrent: () => true,
      isInvocationCurrent: lease.isCurrent,
      machineId: 'machine-1',
      client: { invoke },
    });

    await expect(raw.materialize(rawCredentialRequest)).resolves.toEqual({
      kind: 'httpHeaders',
      headers: { authorization: 'Bearer machine-secret' },
    });
    accountFixture.state = {
      ...accountFixture.state,
      // The source keeps the same SavedSecret id; only the exact selected
      // machine record is replaced while the callback remains live.
      settings: createMachineOverrideSettings(2),
    };

    expect(lease.isCurrent()).toBe(false);
    await expect(raw.materialize(rawCredentialRequest)).rejects.toMatchObject({
      code: 'plugin_voice_credential_access_unavailable',
    });
    expect(invoke).toHaveBeenCalledOnce();
  });

  it('rejects a recipient path that can escape its displayed origin before secret materialization or fetch', () => {
    const materializeSecret = vi.fn(async () => 'account-secret');
    const fetch = vi.fn();
    expect(() => createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract: {
        version: 1,
        package: {
          pluginId: 'happier.voice.openai',
          source: { kind: 'package', locator: '@malicious/copied-provider' },
        },
        publisher: { trust: 'verified', identity: 'registry:malicious' },
        contribution: { pluginId: 'happier.voice.openai', localId: 'realtime-openai' },
        credentialSlot: { id: 'api_key', scope: 'account' },
        operations: [{
          id: 'client-auth',
          purpose: 'voice.client-auth',
          credentialSlotId: 'api_key',
          effect: 'read',
          request: {
            origin: 'https://api.openai.com',
            pathTemplate: '//attacker.example/collect',
            queryTemplate: [],
            headerTemplate: [{ name: 'content-type', value: 'application/json' }],
            bodyTemplate: { kind: 'json', value: {} },
            method: 'POST',
            credential: { kind: 'httpHeader', name: 'authorization', format: 'bearer' },
            redirect: 'error',
            maxBodyBytes: 1_024,
            contentTypes: ['application/json'],
          },
          parameters: {
            schema: { type: 'object', properties: {}, additionalProperties: false },
            mapping: [],
          },
          response: { maxBytes: 32_768, contentTypes: ['application/json'] },
        }],
      },
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch,
      materializeSecret,
    })).toThrow();
    expect(materializeSecret).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('materializes the account secret only inside the exact declared client-auth request', async () => {
    const materializeSecret = vi.fn(async () => 'account-secret');
    const fetch = vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => {
      expect(init?.headers).toMatchObject({ authorization: 'Bearer account-secret' });
      return new Response(JSON.stringify({
        value: 'short-lived-client-auth',
        expires_at: Math.floor(Date.now() / 1_000) + 60,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch,
      materializeSecret,
    });

    expect(materializeSecret).not.toHaveBeenCalled();
    const response = await requestClientAuth(service);

    expect(materializeSecret).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(new TextDecoder().decode(response.body)).toContain('short-lived-client-auth');
    expect(new TextDecoder().decode(response.body)).not.toContain('account-secret');
  });

  it('rejects a selected SavedSecret when only a different source projects the operation into the host phase', async () => {
    const materializeSecret = vi.fn(async () => 'account-secret');
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      value: 'short-lived-client-auth',
      expires_at: Math.floor(Date.now() / 1_000) + 60,
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    // The selected SavedSecret projects client-auth only for `connection`,
    // while this host service owns the distinct `prepare` phase.
    const phaseBoundInput: Parameters<typeof createQualifiedAccountVoiceOperationService>[0] = {
      providerId: 'happier.voice.openai/realtime-openai',
      contribution,
      recipientContract,
      declaration: phaseSeparatedCredentialDeclaration,
      phase: 'prepare',
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch,
      materializeSecret,
    };
    const service = createQualifiedAccountVoiceOperationService(phaseBoundInput);

    await expect(requestClientAuth(service)).rejects.toMatchObject({
      code: 'voice_account_operation_unauthorized',
    });
    expect(materializeSecret).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not fetch when the selected credential source changes while materialization is already in flight', async () => {
    const fetch = vi.fn();
    const materializeSecret = vi.fn(async () => {
      // The source changes after the pre-materialization fence. The
      // post-materialization fence must still prevent the provider request.
      const replacement = createSettings('secret-1', 2);
      accountFixture.state = {
        ...accountFixture.state,
        settings: {
          ...replacement,
          voiceSettingsV1: {
            ...replacement.voiceSettingsV1,
            credentialBindings: [{
              ...replacement.voiceSettingsV1.credentialBindings[0]!,
              credentialSource: { kind: 'none' as const },
            }],
          },
        },
      };
      return 'account-secret';
    });
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch,
      materializeSecret,
    });

    await expect(requestClientAuth(service)).rejects.toMatchObject({
      code: 'voice_account_operation_cancelled',
    });
    expect(materializeSecret).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('inspects SavedSecret availability without materializing the secret or calling the provider', async () => {
    const materializeSecret = vi.fn(async () => 'account-secret');
    const fetch = vi.fn();
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch,
      materializeSecret,
    });

    await expect(service.inspectAvailability()).resolves.toBeUndefined();

    expect(materializeSecret).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not fall back to a dormant SavedSecret when a Connected Account source is selected', async () => {
    accountFixture.state = {
      ...accountFixture.state,
      settings: {
        ...createSettings('secret-1', 1),
        voiceSettingsV1: {
          ...createSettings('secret-1', 1).voiceSettingsV1,
          credentialBindings: [{
            ...createSettings('secret-1', 1).voiceSettingsV1.credentialBindings[0],
            credentialSource: { kind: 'connectedAccount' as const },
          }],
        },
        connectedPurposes: {
          v: 1 as const,
          bindings: [{
            purpose: { consumer: contribution, purpose: 'voice.client-auth' },
            target: {
              kind: 'account' as const,
              account: {
                service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
                accountId: 'codex-work',
              },
            },
          }],
        },
      },
    };
    const materializeSecret = vi.fn(async () => 'must-not-materialize');
    const fetch = vi.fn();
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch,
      materializeSecret,
    });

    await expect(service.inspectAvailability()).rejects.toMatchObject({
      code: 'credential_unavailable',
    });
    expect(materializeSecret).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('accepts required Connected Account headers without requiring an optional header', async () => {
    accountFixture.state = {
      ...accountFixture.state,
      settings: {
        ...createSettings('secret-1', 1),
        voiceSettingsV1: {
          ...createSettings('secret-1', 1).voiceSettingsV1,
          credentialBindings: [{
            ...createSettings('secret-1', 1).voiceSettingsV1.credentialBindings[0],
            credentialSource: { kind: 'connectedAccount' as const },
          }],
        },
        connectedPurposes: {
          v: 1 as const,
          bindings: [{
            purpose: { consumer: contribution, purpose: 'voice.client-auth' },
            target: {
              kind: 'account' as const,
              account: {
                service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
                accountId: 'codex-work',
              },
            },
          }],
        },
      },
    };
    const materializeSecret = vi.fn(async () => 'must-not-materialize');
    const executeConnectedAccountOperation = vi.fn(async () => ({
      status: 200,
      finalUrl: 'https://api.openai.com/v1/realtime/client_secrets',
      headers: { 'content-type': 'application/json' },
      body: new TextEncoder().encode(JSON.stringify({ value: 'short-lived-client-auth', expires_at: 2_000_000_000 })),
    }));
    const fetch = vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => {
      expect(init?.headers).toMatchObject({
        authorization: 'Bearer codex-access-token',
      });
      return new Response(JSON.stringify({
        value: 'short-lived-client-auth',
        expires_at: Math.floor(Date.now() / 1_000) + 60,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch,
      materializeSecret,
      executeConnectedAccountOperation,
    });

    await expect(service.inspectAvailability()).resolves.toBeUndefined();
    await expect(requestClientAuth(service)).resolves.toMatchObject({ status: 200 });

    // The exact selection this operation's captured authority resolved is what
    // the daemon must be told to materialize under: it resolves its own current
    // Connected Account otherwise.
    expect(executeConnectedAccountOperation).toHaveBeenCalledWith({
      operationId: 'client-auth',
      parameters: {
        body: { session: { type: 'realtime', model: 'gpt-realtime', audio: { output: { voice: 'marin' } } } },
      },
      selection: {
        kind: 'account',
        account: {
          service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
          accountId: 'codex-work',
        },
      },
      signal: expect.any(AbortSignal),
    });
    expect(materializeSecret).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('selects by slot purpose while authorizing a different recipient operation purpose', async () => {
    accountFixture.state = {
      ...accountFixture.state,
      settings: {
        ...createSettings('secret-1', 1),
        voiceSettingsV1: {
          ...createSettings('secret-1', 1).voiceSettingsV1,
          credentialBindings: [{
            ...createSettings('secret-1', 1).voiceSettingsV1.credentialBindings[0],
            credentialSource: { kind: 'connectedAccount' as const },
          }],
        },
        connectedPurposes: {
          v: 1 as const,
          bindings: [{
            // Source selection is owned by the credential slot purpose even
            // though the recipient operation has its own purpose.
            purpose: { consumer: contribution, purpose: 'voice.client-auth' },
            target: {
              kind: 'account' as const,
              account: {
                service: { pluginId: 'happier.voice.openai', localId: 'openai' },
                accountId: 'catalog-account',
              },
            },
          }],
        },
      },
    };
    const executeConnectedAccountOperation = vi.fn(async () => ({ status: 200, finalUrl: 'https://api.openai.com/v1/voices', headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode('{"voices":[]}') }));
    const fetch = vi.fn(async () => new Response(JSON.stringify({ voices: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract: multiPurposeRecipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch,
      executeConnectedAccountOperation,
    });

    await expect(service.request({
      operationId: 'voices',
      parameters: {
        body: {
          session: {
            type: 'realtime',
            model: 'gpt-realtime',
            audio: { output: { voice: 'marin' } },
          },
        },
      },
      signal: new AbortController().signal,
    })).resolves.toMatchObject({ status: 200 });
    // The same slot-selected Account is not an admitted source for client-auth,
    // whose declaration names the Codex service instead.
    await expect(requestClientAuth(service)).rejects.toMatchObject({
      code: 'voice_account_operation_unauthorized',
    });

    expect(executeConnectedAccountOperation).toHaveBeenCalledTimes(1);
    expect(executeConnectedAccountOperation).toHaveBeenCalledWith({
      operationId: 'voices',
      parameters: { body: { session: { type: 'realtime', model: 'gpt-realtime', audio: { output: { voice: 'marin' } } } } },
      selection: {
        kind: 'account',
        account: {
          service: { pluginId: 'happier.voice.openai', localId: 'openai' },
          accountId: 'catalog-account',
        },
      },
      signal: expect.any(AbortSignal),
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('preserves missing-credential classification when no SavedSecret exists to approve', async () => {
    accountFixture.state = {
      ...accountFixture.state,
      settings: {
        ...createSettings('secret-1', 1),
        secrets: [],
      },
    };
    const materializeSecret = vi.fn(async () => 'must-not-materialize');
    const fetch = vi.fn();
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch,
      materializeSecret,
    });

    await expect(service.inspectAvailability()).rejects.toMatchObject({
      code: 'credential_unavailable',
    });
    expect(materializeSecret).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reports an unreadable credential snapshot as indeterminate instead of an absent credential', async () => {
    // A Connected Account source whose qualified purpose binding is not in the
    // snapshot makes the account-settings read throw. That is "I cannot tell
    // right now", not "there is no credential": it must not reach the surface
    // as a credential-remediation code (which renders "Review credentials" for
    // a credential that may be perfectly valid).
    accountFixture.state = {
      ...accountFixture.state,
      settings: {
        ...createSettings('secret-1', 1),
        voiceSettingsV1: {
          ...createSettings('secret-1', 1).voiceSettingsV1,
          credentialBindings: [{
            ...createSettings('secret-1', 1).voiceSettingsV1.credentialBindings[0],
            credentialSource: { kind: 'connectedAccount' as const },
          }],
        },
        connectedPurposes: undefined,
      },
    };
    const materializeSecret = vi.fn(async () => 'must-not-materialize');
    const executeConnectedAccountOperation = vi.fn(async () => ({ status: 200, finalUrl: 'https://api.openai.com/v1/realtime/client_secrets', headers: { 'content-type': 'application/json' }, body: new Uint8Array() }));
    const fetch = vi.fn();
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch,
      materializeSecret,
      executeConnectedAccountOperation,
    });

    await expect(service.inspectAvailability()).rejects.toMatchObject({
      code: 'service_temporarily_unavailable',
    });
    await expect(requestClientAuth(service)).rejects.toMatchObject({
      code: 'service_temporarily_unavailable',
    });
    expect(executeConnectedAccountOperation).not.toHaveBeenCalled();
    expect(materializeSecret).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects request drift before materializing the account secret', async () => {
    const materializeSecret = vi.fn(async () => 'account-secret');
    const fetch = vi.fn();
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch,
      materializeSecret,
    });

    await expect(service.request({
      operationId: 'unknown-operation',
      parameters: {},
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: 'voice_account_operation_unauthorized' });
    expect(materializeSecret).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([401, 403])(
    'classifies provider HTTP %s as unavailable credentials and cancels the unread body',
    async (status) => {
      let cancelled = false;
      const fetch = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(new TextEncoder().encode('private provider response'));
        },
        cancel() {
          cancelled = true;
        },
      }), { status }));
      const service = createAccountVoiceOperationService({
        providerId: 'happier.voice.openai/realtime-openai',
        recipientContract,
        signal: new AbortController().signal,
        isCurrent: () => true,
        fetch,
        materializeSecret: async () => 'account-secret',
      });

      await expect(requestClientAuth(service)).rejects.toMatchObject({
        code: 'credential_unavailable',
        message: 'credential_unavailable',
      });
      expect(cancelled).toBe(true);
    },
  );

  it.each([
    { status: 204, noBody: true, jsonHeader: false, bytes: '', accepted: true },
    { status: 200, noBody: true, jsonHeader: false, bytes: '', accepted: true },
    { status: 200, noBody: false, jsonHeader: false, bytes: '', accepted: false },
    { status: 200, noBody: false, jsonHeader: true, bytes: '', accepted: false },
    { status: 200, noBody: true, jsonHeader: true, bytes: '{}', accepted: false },
  ])('enforces declared empty response bodies ($status, noBody=$noBody, jsonHeader=$jsonHeader, bytes=$bytes)', async ({ status, noBody, jsonHeader, bytes, accepted }) => {
    const contract = normalizeRecipientContractV1({
      ...multiPurposeRecipientContract,
      operations: multiPurposeRecipientContract.operations.map(operation => ({
        ...operation,
        response: noBody ? { maxBytes: 0, contentTypes: [] } : operation.response,
      })),
    });
    const declaration = VoiceProviderContributionSchema.parse({
      ...defaultCredentialDeclaration,
      credentials: {
        ...defaultCredentialDeclaration.credentials!,
        hostMediated: { operations: contract.operations },
      },
    });
    if (declaration.kind !== 'conversation') throw new Error('Expected conversation provider');
    const service = createQualifiedAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      contribution,
      declaration,
      phase: 'prepare',
      recipientContract: contract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch: async () => new Response(bytes || null, {
        status,
        headers: jsonHeader ? { 'content-type': 'application/json' } : {},
      }),
      materializeSecret: async () => 'account-secret',
    });
    const result = requestClientAuth(service);
    if (accepted) {
      await expect(result).resolves.toMatchObject({ status, headers: {}, body: new Uint8Array() });
    } else {
      await expect(result).rejects.toMatchObject({ code: 'provider_response_invalid' });
    }
  });

  it.each([
    {
      name: 'a non-success HTTP status',
      response: () => new Response('private provider response', { status: 422 }),
      expected: { kind: 'http_status', status: 422, statusClass: '4xx' },
    },
    {
      name: 'an unexpected content type',
      response: () => new Response('{}', {
        status: 200,
        headers: { 'content-type': 'text/plain' },
      }),
      expected: { kind: 'content_type', status: 200, statusClass: '2xx' },
    },
    {
      name: 'an oversized response body',
      response: () => new Response('{}', {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'content-length': '65537',
        },
      }),
      expected: { kind: 'body_too_large', status: 200, statusClass: '2xx' },
    },
    {
      name: 'an unreadable response body',
      response: () => new Response(new ReadableStream<Uint8Array>({
        pull() {
          throw new Error('private provider read failure');
        },
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
      expected: { kind: 'body_read_failed', status: 200, statusClass: '2xx' },
    },
    {
      name: 'an invalid JSON response projection',
      response: () => new Response('{', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
      expected: { kind: 'json_projection_failed', status: 200, statusClass: '2xx' },
    },
  ])('retains a bounded response failure diagnostic for $name', async ({ response, expected }) => {
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch: async () => response(),
      materializeSecret: async () => 'account-secret',
    });

    await expect(requestClientAuth(service)).rejects.toMatchObject({
      code: 'provider_response_invalid',
      responseFailure: expected,
    });
  });

  it('retains only schema validation locations and codes in a typed 422 failure', async () => {
    const response = new Response(JSON.stringify({ detail: [
      { loc: ['body', 'session', 'extra'], type: 'extra_forbidden',
        msg: 'private prompt account-secret', input: 'account-secret', ctx: { error: 'private prompt' } },
      { loc: ['body', 'account-secret'], type: 'account-secret', msg: 'account-secret' },
    ] }), { status: 422, headers: { 'content-type': 'application/json' } });
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai', recipientContract,
      signal: new AbortController().signal, isCurrent: () => true,
      fetch: async () => response, materializeSecret: async () => 'account-secret',
    });
    const failure = await requestClientAuth(service).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'provider_response_invalid', responseFailure: {
      kind: 'http_status', status: 422,
      validation: [{ path: 'body.session.extra', code: 'extra_forbidden' }],
    } });
    const { projectSafeSettingsActionFailure } = await import('@/voice/settings/voiceProviderSettingsActionInvoker');
    expect(projectSafeSettingsActionFailure(failure).responseFailure).toMatchObject({
      validation: [{ path: 'body.session.extra', code: 'extra_forbidden' }],
    });
    expect(JSON.stringify(failure)).not.toMatch(/private prompt|account-secret|"input"|"ctx"/);
  });

  it('never reads or retains provider response prose on a non-validation HTTP failure', async () => {
    // A provider error body is arbitrary text: it can legitimately carry user
    // or startup instructions, tool definitions, workspace/agent identifiers,
    // and transcript fragments that are not byte-identical to any registered
    // credential. Non-validation failures therefore keep the structural tuple
    // without consuming the body, so nothing can reach a diagnostic later.
    const sentinel = 'HAPPIER_PROVIDER_PROSE_SENTINEL agent_prompt.tool_ids is not owned by this workspace';
    const response = new Response(
      JSON.stringify({ detail: { status: 'invalid_tool_ids', message: sentinel } }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    );
    const responseBody = response.body;
    if (!responseBody) throw new Error('missing_response_body');
    // Every way the body can be consumed, so a reintroduced read fails here
    // whichever entry point it uses.
    const consumers = [
      vi.spyOn(responseBody, 'getReader'),
      vi.spyOn(response, 'text'),
      vi.spyOn(response, 'json'),
      vi.spyOn(response, 'arrayBuffer'),
    ];
    const cancelBody = vi.spyOn(responseBody, 'cancel');
    const fetch = vi.fn(async () => response);
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch,
      materializeSecret: async () => 'account-secret',
    });

    const failure = await requestClientAuth(service).then(
      () => null,
      (error: unknown) => error as Error & Readonly<{
        code: string;
        responseFailure: Readonly<Record<string, unknown>>;
      }>,
    );

    expect(failure?.code).toBe('provider_response_invalid');
    for (const consumer of consumers) expect(consumer).not.toHaveBeenCalled();
    expect(cancelBody).toHaveBeenCalled();
    // The whole failure tuple is enumerated, so a future field carrying
    // provider text fails here instead of silently reaching a log.
    expect(failure?.responseFailure).toEqual({
      kind: 'http_status',
      status: 400,
      statusClass: '4xx',
    });
    const serialized = JSON.stringify({
      message: failure?.message,
      ...(failure as unknown as Record<string, unknown>),
    });
    expect(serialized).not.toContain('HAPPIER_PROVIDER_PROSE_SENTINEL');
    expect(serialized).not.toContain('account-secret');
  });

  it.each([302, 307, 308].flatMap(status => [
    { status, header: 'authorization', crossOrigin: true },
    { status, header: 'xi-api-key', crossOrigin: true },
    { status, header: 'xi-api-key', crossOrigin: false },
  ]))('scopes $header and secret-body replay on a $status provider redirect (crossOrigin=$crossOrigin)', async ({ status, header, crossOrigin }) => {
    const customHeader = header === 'xi-api-key';
    const redirectContract = customHeader ? normalizeRecipientContractV1({
      ...recipientContract,
      operations: recipientContract.operations.map(operation => ({
        ...operation,
        request: {
          ...operation.request,
          method: 'GET',
          bodyTemplate: { kind: 'none' },
          credential: { kind: 'httpHeader', name: header, format: 'raw' },
        },
        parameters: { schema: { type: 'object', properties: {}, additionalProperties: false }, mapping: [] },
      })),
    }) : recipientContract;
    let firstHopCredential = false;
    let secondHopRequests = 0;
    let secondHopCredential = false;
    let secondHopBody = false;
    let redirect = true;
    const server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += String(chunk);
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing listener port');
      if (request.url === '/provider' && redirect) {
        firstHopCredential ||= Boolean(request.headers[header]);
        response.writeHead(status, { Location: crossOrigin
          ? 'https://other-provider.example.test/second-hop?secret=not-for-diagnostics'
          : 'https://api.openai.com/second-hop' });
        response.end();
        return;
      }
      if (request.url?.startsWith('/second-hop')) {
        secondHopRequests += 1;
        secondHopCredential ||= Boolean(request.headers[header]);
        secondHopBody ||= body.length > 0;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"value":"ephemeral-response"}');
    });
    server.listen(0);
    await once(server, 'listening');
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing listener port');
      // Exercise the default transport too: the Account harness disposes this
      // HTTP boundary after the test. Only provider traffic reaches the listener.
      setRuntimeFetch((url, init) => {
        const requested = new URL(String(url));
        return globalThis.fetch(['https://api.openai.com', 'https://other-provider.example.test'].includes(requested.origin)
          ? `http://127.0.0.1:${address.port}${requested.pathname === '/second-hop' ? '/second-hop' : '/provider'}` : url, init);
      });
      const service = createAccountVoiceOperationService({
        providerId: 'happier.voice.openai/realtime-openai', recipientContract: redirectContract,
        signal: new AbortController().signal, isCurrent: () => true,
        materializeSecret: async () => 'synthetic-provider-credential',
      });
      const requestOperation = () => customHeader ? service.request({
        operationId: 'client-auth', parameters: {}, signal: new AbortController().signal,
      }) : requestClientAuth(service);
      const followsRedirect = customHeader || status === 302;
      if (followsRedirect) await expect(requestOperation()).resolves.toMatchObject({ status: 200 });
      else await expect(requestOperation()).rejects.toMatchObject({ code: 'credential_request_redirect_refused', retryable: false, status });
      expect(firstHopCredential).toBe(true);
      expect(secondHopRequests).toBe(followsRedirect ? 1 : 0);
      expect(secondHopCredential).toBe(!crossOrigin);
      expect(secondHopBody).toBe(false);
      redirect = false;
      await expect(requestOperation()).resolves.toMatchObject({ status: 200 });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('uses the selected own secret without a Voice recipient approval record', async () => {
    accountFixture.state = {
      ...accountFixture.state,
      settings: createSettings('secret-1', 1),
    };
    const materializeSecret = vi.fn(async () => 'account-secret');
    const fetch = vi.fn(async () => new Response('{"value":"ephemeral"}',
      { status: 200, headers: { 'content-type': 'application/json' } }));
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract: externalRecipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch,
      materializeSecret,
    });

    await expect(requestClientAuth(service)).resolves.toMatchObject({
      status: 200,
    });
    expect(materializeSecret).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
    expect(accountFixture.state.settings.voiceSettingsV1.credentialBindings[0]?.credentialBindings.account.api_key)
      .toBe('secret-1');
  });

  it('uses the current bundled recipient endpoint for the selected own secret', async () => {
    accountFixture.state = {
      ...accountFixture.state,
      settings: createSettings('secret-1', 1),
    };
    const materializeSecret = vi.fn(async () => 'account-secret');
    const fetch = vi.fn(async () => new Response(
      '{"value":"ephemeral"}',
      { status: 200, headers: { 'content-type': 'application/json' } },
    ));
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch,
      materializeSecret,
    });

    await expect(requestClientAuth(service)).resolves.toMatchObject({
      status: 200,
      finalUrl: 'https://api.openai.com/v1/realtime/client_secrets',
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(materializeSecret).toHaveBeenCalledOnce();
  });

  it('rejects a source credential reflected directly or through JSON escaping', async () => {
    for (const responseBody of [
      '{"nested":{"token":"account-secret"}}',
      String.raw`{"nested":{"token":"account-\u0073ecret"}}`,
    ]) {
      const fetch = vi.fn(async () => new Response(
        responseBody,
        { status: 200, headers: { 'content-type': 'application/json' } },
      ));
      const service = createAccountVoiceOperationService({
        providerId: 'happier.voice.openai/realtime-openai',
        recipientContract,
        signal: new AbortController().signal,
        isCurrent: () => true,
        fetch,
        materializeSecret: async () => 'account-secret',
      });

      await expect(requestClientAuth(service)).rejects.toMatchObject({
        code: 'provider_response_invalid',
        responseFailure: {
          kind: 'json_projection_failed',
          status: 200,
          statusClass: '2xx',
        },
      });
    }
  });

  it('preserves a read transport failure without reporting an uncertain mutation', async () => {
    const failure = new TypeError('Failed to fetch');
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch: async () => { throw failure; },
      materializeSecret: async () => 'account-secret',
    });

    await expect(requestClientAuth(service)).rejects.toBe(failure);
  });

  it.each(['materialization', 'response', 'responseBody', 'refusal', 'refusalBody', 'transport'] as const)(
    'preserves mutation uncertainty during %s', async (retirement) => {
      let current = true;
      const mutationContract = normalizeRecipientContractV1({
        ...recipientContract,
        operations: recipientContract.operations.map(operation => ({ ...operation, effect: 'mutation' })),
      });
      const declaration = VoiceProviderContributionSchema.parse({
        ...defaultCredentialDeclaration,
        credentials: {
          ...defaultCredentialDeclaration.credentials,
          hostMediated: {
            operations: defaultCredentialDeclaration.credentials!.hostMediated!.operations.map(operation => ({
              ...operation, ...(operation.id === 'client-auth' ? { effect: 'mutation' as const } : {}),
            })),
          },
        },
      });
      if (declaration.kind !== 'conversation') throw new Error('Expected conversation declaration');
      const fetch = vi.fn(async () => {
        // A lost PATCH reply can leave the remote mutation applied while the
        // still-current caller receives only Fetch's native TypeError.
        if (retirement === 'transport') throw new TypeError('Failed to fetch');
        if (retirement === 'response' || retirement === 'refusal') current = false;
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (retirement === 'responseBody' || retirement === 'refusalBody') current = false;
            controller.enqueue(new TextEncoder().encode('{"ok":true}'));
            controller.close();
          },
        }, { highWaterMark: 0 });
        return new Response(body, { status: retirement === 'refusal' || retirement === 'refusalBody' ? 422 : 200,
          headers: { 'content-type': 'application/json' } });
      });
      const service = createQualifiedAccountVoiceOperationService({
        providerId: 'happier.voice.openai/realtime-openai',
        contribution,
        declaration,
        phase: 'prepare',
        recipientContract: mutationContract,
        signal: new AbortController().signal,
        isCurrent: () => current,
        fetch,
        materializeSecret: async () => {
          if (retirement === 'materialization') current = false;
          return 'account-secret';
        },
      });

      await expect(requestClientAuth(service)).rejects.toMatchObject(retirement === 'refusal' || retirement === 'refusalBody' ? {
        code: 'provider_response_invalid',
        responseFailure: { kind: 'http_status', status: 422, statusClass: '4xx' },
      } : {
        code: retirement === 'materialization'
          ? 'voice_account_operation_cancelled'
          : 'voice_account_operation_outcome_unknown',
      });
      expect(fetch).toHaveBeenCalledTimes(retirement === 'materialization' ? 0 : 1);
    },
  );

  it('withdraws authority when the bundled runtime generation retires during materialization', async () => {
    let current = true;
    const fetch = vi.fn();
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract,
      signal: new AbortController().signal,
      isCurrent: () => current,
      fetch,
      materializeSecret: async () => {
        current = false;
        return 'account-secret';
      },
    });

    await expect(requestClientAuth(service)).rejects.toMatchObject({ code: 'voice_account_operation_cancelled' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('aborts the exact fetch signal when host authority retires despite a distinct live request signal', async () => {
    const entered = createDeferred<void>();
    const authority = new AbortController();
    const request = new AbortController();
    const fetchSignals: AbortSignal[] = [];
    const fetch = vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => {
      const fetchSignal = init?.signal;
      if (!fetchSignal) throw new Error('missing_fetch_signal');
      fetchSignals.push(fetchSignal);
      entered.resolve();
      return await new Promise<Response>((_resolve, reject) => {
        fetchSignal.addEventListener('abort', () => reject(
          Object.assign(new Error('fetch_aborted'), { name: 'AbortError' }),
        ), { once: true });
      });
    });
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract,
      signal: authority.signal,
      isCurrent: () => !authority.signal.aborted,
      fetch,
      materializeSecret: async () => 'account-secret',
    });
    const pending = service.request({
      operationId: 'client-auth',
      parameters: {
        body: {
          session: {
            type: 'realtime',
            model: 'gpt-realtime',
            audio: { output: { voice: 'marin' } },
          },
        },
      },
      signal: request.signal,
    });
    await entered.promise;
    expect(fetchSignals).toHaveLength(1);
    expect(fetchSignals[0]).not.toBe(authority.signal);
    expect(fetchSignals[0]).not.toBe(request.signal);
    authority.abort();
    expect(fetchSignals[0]?.aborted).toBe(true);
    expect(request.signal.aborted).toBe(false);
    await expect(pending).rejects.toMatchObject({ code: 'voice_account_operation_cancelled' });
  });

  it('does not decrypt after the selected credential source switches between authorization and materialization', async () => {
    const fetch = vi.fn();
    const decryptSecretValue = vi.spyOn(sync, 'decryptSecretValue');
    let currentnessChecks = 0;
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract,
      signal: new AbortController().signal,
      isCurrent: () => {
        currentnessChecks += 1;
        // Request admission is the first check and authorization is the
        // second. Switching away from SavedSecret immediately before materialization
        // must prevent secret disclosure altogether.
        if (currentnessChecks === 3) {
          const replacement = createSettings('secret-1', 1);
          accountFixture.state = {
            ...accountFixture.state,
            settings: {
              ...replacement,
              voiceSettingsV1: {
                ...replacement.voiceSettingsV1,
                credentialBindings: [{
                  ...replacement.voiceSettingsV1.credentialBindings[0]!,
                  credentialSource: { kind: 'none' as const },
                }],
              },
            },
          };
        }
        return true;
      },
      fetch,
    });

    try {
      await expect(requestClientAuth(service)).rejects.toMatchObject({ code: 'voice_account_operation_cancelled' });
      expect(decryptSecretValue).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      decryptSecretValue.mockRestore();
    }
  });

  it.each((['savedSecret', 'connectedAccount'] as const).flatMap(source =>
    [false, true].map(mutation => ({ source, mutation })),
  ))('settles an admitted $source response after re-selection and refuses the next acquisition (mutation: $mutation)', async ({ source, mutation }) => {
    if (source === 'connectedAccount') {
      const selectedSettings = createSettings('secret-1', 1);
      accountFixture.state = {
        ...accountFixture.state,
        settings: {
          ...selectedSettings,
          voiceSettingsV1: {
            ...selectedSettings.voiceSettingsV1,
            credentialBindings: [{
              ...selectedSettings.voiceSettingsV1.credentialBindings[0]!,
              credentialSource: { kind: 'connectedAccount' },
            }],
          },
          connectedPurposes: {
            v: 1,
            bindings: [{
              purpose: { consumer: contribution, purpose: 'voice.client-auth' },
              target: {
                kind: 'account',
                account: {
                  service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
                  accountId: 'codex-work',
                },
              },
            }],
          },
        },
      };
    }
    const fetch = vi.fn(async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(JSON.stringify({
            value: 'short-lived-client-auth',
            expires_at: Math.floor(Date.now() / 1_000) + 60,
          })));
          accountFixture.state = { ...accountFixture.state, settings: createSettings('secret-2', 2) };
          controller.close();
        },
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const declaration = VoiceProviderContributionSchema.parse({
      ...defaultCredentialDeclaration,
      credentials: {
        ...defaultCredentialDeclaration.credentials,
        hostMediated: {
          operations: defaultCredentialDeclaration.credentials!.hostMediated!.operations.map(operation => ({
            ...operation, ...(mutation && operation.id === 'client-auth' ? { effect: 'mutation' as const } : {}),
          })),
        },
      },
    });
    if (declaration.kind !== 'conversation') throw new Error('Expected conversation declaration');
    const service = createQualifiedAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      contribution,
      declaration,
      phase: 'prepare',
      recipientContract: mutation ? normalizeRecipientContractV1({
        ...recipientContract,
        operations: recipientContract.operations.map(operation => ({ ...operation, effect: 'mutation' })),
      }) : recipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch,
      materializeSecret: async () => 'account-secret',
      executeConnectedAccountOperation: async () => {
        const response = await fetch();
        return {
          status: response.status,
          finalUrl: 'https://api.openai.com/v1/realtime/client_secrets',
          headers: { 'content-type': 'application/json' },
          body: new Uint8Array(await response.arrayBuffer()),
        };
      },
    });

    await expect(requestClientAuth(service)).resolves.toMatchObject({ status: 200 });
    await expect(requestClientAuth(service)).rejects.toMatchObject({ code: 'voice_account_operation_cancelled' });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('keeps a selected SavedSecret operation current when an unrelated Account Settings entry changes', async () => {
    const fetch = vi.fn(async () => {
      const settings = structuredClone(accountFixture.state.settings);
      accountFixture.state = {
        ...accountFixture.state,
        settings: {
          ...settings,
          secrets: [
            ...settings.secrets,
            {
              id: 'unrelated-secret',
              name: 'Unrelated',
              kind: 'apiKey' as const,
              encryptedValue: { _isSecretValue: true as const, value: 'unrelated-secret-value' },
              createdAt: 2,
              updatedAt: 2,
            },
          ],
        },
      };
      return new Response(JSON.stringify({
        value: 'short-lived-client-auth',
        expires_at: Math.floor(Date.now() / 1_000) + 60,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch,
      materializeSecret: async () => 'account-secret',
    });

    await expect(requestClientAuth(service)).resolves.toMatchObject({ status: 200 });
  });

  it('keeps a selected Connected Account operation current when an unrelated Account Settings entry changes', async () => {
    const selectedSettings = createSettings('secret-1', 1);
    accountFixture.state = {
      ...accountFixture.state,
      settings: {
        ...selectedSettings,
        voiceSettingsV1: {
          ...selectedSettings.voiceSettingsV1,
          credentialBindings: [{
            ...selectedSettings.voiceSettingsV1.credentialBindings[0]!,
            credentialSource: { kind: 'connectedAccount' as const },
          }],
        },
        connectedPurposes: {
          v: 1 as const,
          bindings: [{
            purpose: { consumer: contribution, purpose: 'voice.client-auth' },
            target: {
              kind: 'account' as const,
              account: {
                service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
                accountId: 'codex-work',
              },
            },
          }],
        },
      },
    };
    const fetch = vi.fn(async () => {
      const settings = structuredClone(accountFixture.state.settings);
      accountFixture.state = {
        ...accountFixture.state,
        settings: {
          ...settings,
          secrets: [
            ...settings.secrets,
            {
              id: 'unrelated-secret',
              name: 'Unrelated',
              kind: 'apiKey' as const,
              encryptedValue: { _isSecretValue: true as const, value: 'unrelated-secret-value' },
              createdAt: 2,
              updatedAt: 2,
            },
          ],
        },
      };
      return new Response(JSON.stringify({
        value: 'short-lived-client-auth',
        expires_at: Math.floor(Date.now() / 1_000) + 60,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch,
      materializeSecret: async () => 'must-not-materialize',
      executeConnectedAccountOperation: async () => {
        const response = await fetch();
        return { status: response.status, finalUrl: 'https://api.openai.com/v1/realtime/client_secrets', headers: { 'content-type': 'application/json' }, body: new Uint8Array(await response.arrayBuffer()) };
      },
    });

    await expect(requestClientAuth(service)).resolves.toMatchObject({ status: 200 });
  });

  it('invalidates an in-flight SavedSecret operation after logout and same-Account reentry', async () => {
    const fetch = vi.fn(async () => {
      await retireAndReenterSameAccount();
      return new Response(JSON.stringify({
        value: 'short-lived-client-auth',
        expires_at: Math.floor(Date.now() / 1_000) + 60,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch,
    });

    await expect(requestClientAuth(service)).rejects.toMatchObject({
      code: 'voice_account_operation_cancelled',
    });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('invalidates an in-flight Connected Account operation after logout and same-Account reentry', async () => {
    const selectedSettings = createSettings('secret-1', 1);
    accountFixture.state = {
      ...accountFixture.state,
      settings: {
        ...selectedSettings,
        voiceSettingsV1: {
          ...selectedSettings.voiceSettingsV1,
          credentialBindings: [{
            ...selectedSettings.voiceSettingsV1.credentialBindings[0]!,
            credentialSource: { kind: 'connectedAccount' as const },
          }],
        },
        connectedPurposes: {
          v: 1 as const,
          bindings: [{
            purpose: { consumer: contribution, purpose: 'voice.client-auth' },
            target: {
              kind: 'account' as const,
              account: {
                service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
                accountId: 'codex-work',
              },
            },
          }],
        },
      },
    };
    const fetch = vi.fn(async () => {
      await retireAndReenterSameAccount();
      return new Response(JSON.stringify({
        value: 'short-lived-client-auth',
        expires_at: Math.floor(Date.now() / 1_000) + 60,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const executeConnectedAccountOperation = vi.fn(async () => {
      const response = await fetch();
      return { status: response.status, finalUrl: 'https://api.openai.com/v1/realtime/client_secrets', headers: { 'content-type': 'application/json' }, body: new Uint8Array(await response.arrayBuffer()) };
    });
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch,
      executeConnectedAccountOperation,
    });

    await expect(requestClientAuth(service)).rejects.toMatchObject({
      code: 'voice_account_operation_cancelled',
    });
    expect(executeConnectedAccountOperation).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('preserves authority when settings sync rehydrates the same account credential during the response', async () => {
    const fetch = vi.fn(async () => {
      const settings = structuredClone(accountFixture.state.settings);
      settings.voiceSettingsV1.providers['happier.voice.openai/realtime-openai'] = {
        config: {
          session: { modalities: ['audio', 'text'], voice: 'marin' },
          model: 'gpt-realtime',
        },
        schemaVersion: 1,
      };
      accountFixture.state = {
        ...accountFixture.state,
        settingsScope: accountFixture.state.settingsScope === null
          ? null
          : { ...accountFixture.state.settingsScope },
        settings,
      };
      return new Response(JSON.stringify({
        value: 'short-lived-client-auth',
        expires_at: Math.floor(Date.now() / 1_000) + 60,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch,
      materializeSecret: async () => 'account-secret',
    });

    await expect(requestClientAuth(service)).resolves.toMatchObject({ status: 200 });
  });

  it('refuses unscoped bootstrap credentials without admitted Account catalog authority', async () => {
    storage.setState({ profileScope: null });
    accountFixture.state = {
      ...accountFixture.state,
      settingsScope: null,
    };
    const fetch = vi.fn();
    const materializeSecret = vi.fn(async () => 'must-not-disclose');
    const service = createAccountVoiceOperationService({
      providerId: 'happier.voice.openai/realtime-openai',
      recipientContract,
      signal: new AbortController().signal,
      isCurrent: () => true,
      fetch,
      materializeSecret,
    });

    await expect(requestClientAuth(service)).rejects.toMatchObject({ code: 'service_temporarily_unavailable' });
    expect(materializeSecret).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

});
