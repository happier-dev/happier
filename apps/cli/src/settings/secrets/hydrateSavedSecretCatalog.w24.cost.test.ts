import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountSettingsSchema, FeaturesResponseSchema } from '@happier-dev/protocol';
import { readSavedSecretTransferSourceV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { SavedSecretCatalogEntryV1Schema, type SavedSecretResourceMaterialV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from './savedSecretOperationContext';
import { createSavedSecretMaterializerFromSnapshotV1 } from './savedSecretCatalog';
import { refreshSavedSecretCatalogForOperation } from './hydrateSavedSecretCatalog';

const callSpies = vi.hoisted(() => ({
  readSavedSecretCatalogAdmissionForOperation: vi.fn(),
}));

// HTTP is the process boundary; legacy receipt verification, catalog admission, and source checks remain real.
vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return {
    ...actual,
    default: Object.assign(actual.default.create(), { get: vi.fn(), post: vi.fn() }),
  };
});

vi.mock('./savedSecretCatalogRead', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./savedSecretCatalogRead')>();
  return {
    ...actual,
    readSavedSecretCatalogAdmissionForOperation: (
      ...args: Parameters<typeof actual.readSavedSecretCatalogAdmissionForOperation>
    ) => {
      callSpies.readSavedSecretCatalogAdmissionForOperation(...args);
      return actual.readSavedSecretCatalogAdmissionForOperation(...args);
    },
  };
});

beforeEach(() => {
  resetActiveAccountSettingsSnapshotForTests();
  vi.mocked(axios.get).mockReset();
  vi.mocked(axios.post).mockReset();
  callSpies.readSavedSecretCatalogAdmissionForOperation.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  resetActiveAccountSettingsSnapshotForTests();
  vi.unstubAllGlobals();
});

function buildFiveReadOnlyVoiceReceiptsRaw(secretValues: readonly [string, string, string, string, string]) {
  const resourceIds = ['voice-ref-0', 'voice-ref-1', 'voice-ref-2', 'voice-ref-3', 'voice-ref-4'] as const;
  const refs = resourceIds.map((id) => formatSharedSavedSecretRefV1(id));
  const plainSecret = (value: string) => ({ _isSecretValue: true as const, value });

  const raw = {
    preferredLanguage: 'fr',
    voice: {
      credentialBindings: [
        { providerId: 'openai_compat', credentialBindings: { account: { chat_api_key: refs[0] } } },
        { providerId: 'realtime_elevenlabs', credentialBindings: { account: { api_key: refs[1] } } },
        { providerId: 'google_gemini', credentialBindings: { account: { api_key: refs[2] } } },
        { providerId: 'google_cloud', credentialBindings: { account: { api_key: refs[3] } } },
        { providerId: 'happier.voice.openai-compat/stt', credentialBindings: { account: { api_key: refs[4] } } },
      ],
      adapters: {
        realtime_elevenlabs: {
          byo: { apiKey: plainSecret(secretValues[1]), agentId: 'kept-agent' },
        },
        local_direct: {
          stt: {
            googleGemini: { apiKey: plainSecret(secretValues[2]) },
            openaiCompat: { apiKey: plainSecret(secretValues[4]) },
          },
          tts: {
            googleCloud: { apiKey: plainSecret(secretValues[3]) },
          },
        },
        local_conversation: {
          agent: {
            openaiCompat: { chatApiKey: plainSecret(secretValues[0]) },
          },
        },
      },
    },
  };

  return { raw, resourceIds, refs };
}

function createFiveReceiptsFixture(options: Readonly<{
  driftSourceOnSecondMaterialRead?: boolean;
  withdrawIndexOnSecondMaterialRead?: number;
  overrideResourceValueAtIndex?: Readonly<{ index: number; value: string }>;
}> = {}) {
  const accountId = 'voice-receipts-owner-w24';
  const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
  const credentials = { token, encryption: null };
  const scopeKey = resolveAccountSettingsScopeKeyForToken(token);

  const values = [
    'voice-secret-0',
    'voice-secret-1',
    'voice-secret-2',
    'voice-secret-3',
    'voice-secret-4',
  ] as const;
  const { raw: originalRaw, resourceIds, refs } = buildFiveReadOnlyVoiceReceiptsRaw(values);

  const transferSource = readSavedSecretTransferSourceV1(originalRaw);
  expect(transferSource.complete).toBe(true);
  expect(transferSource.secrets).toEqual([]);
  expect(transferSource.legacyChatCredential?.source).toEqual({
    kind: 'existing-resource-reference',
    resourceRef: refs[0],
  });
  expect(transferSource.legacyVoiceCredentials).toHaveLength(4);
  for (const credential of transferSource.legacyVoiceCredentials ?? []) {
    expect(credential.source.kind).toBe('existing-resource-reference');
  }

  let currentRaw: Readonly<Record<string, unknown>> = originalRaw;
  let currentVersion = 4;

  const baseResources: SavedSecretResourceMaterialV1[] = resourceIds.map((resourceId, index) => ({
    resourceId,
    encryptionMode: 'plain',
    recipientEnvelope: null,
    storedContent: {
      t: 'plain',
      v: {
        v: 1,
        name: `Voice resource ${index}`,
        kind: 'apiKey',
        value: options.overrideResourceValueAtIndex?.index === index
          ? options.overrideResourceValueAtIndex.value
          : values[index]!,
      },
    },
    entry: SavedSecretCatalogEntryV1Schema.parse({
      ref: refs[index]!,
      source: 'shared_resource',
      relationship: 'owner',
      ownerAccountId: accountId,
      name: `Voice resource ${index}`,
      kind: 'apiKey',
      revision: 7 + index,
      materialStatus: 'ready',
      capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
    }),
  }));

  const context = createInvocationSavedSecretOperationContextV1({
    credentials,
    serverHttpBaseUrl: 'https://w24-receipts.example.test',
    snapshot: {
      source: 'network',
      settings: AccountSettingsSchema.parse(originalRaw),
      rawSettings: originalRaw,
      settingsVersion: 4,
      loadedAtMs: 1,
      scopeKey,
      settingsSecretsReadKeys: [],
    },
    isCurrent: async () => true,
  });

  let materialReads = 0;
  let settingsReads = 0;
  let currentnessReads = 0;
  let withdrawn = false;

  vi.stubGlobal('fetch', async () => Response.json(FeaturesResponseSchema.parse({
    features: { teams: { enabled: true } },
    capabilities: {},
  })));

  vi.mocked(axios.get).mockImplementation(async (url) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') {
      currentnessReads += 1;
      return {
        status: 200,
        data: {
          mode: 'plain',
          version: 1,
          settingsVersion: currentVersion,
          signingKeyFingerprint: null,
          contentKeyFingerprint: null,
          updatedAt: 1,
          recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
        },
      };
    }
    if (path === '/v1/account/encryption') {
      return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    }
    if (path === '/v2/account/settings') {
      settingsReads += 1;
      return { status: 200, data: { version: currentVersion, content: { t: 'plain', v: currentRaw } } };
    }
    if (path === '/v1/account/saved-secrets/resources/materials') {
      materialReads += 1;
      if (materialReads === 2 && options.driftSourceOnSecondMaterialRead) {
        currentRaw = buildFiveReadOnlyVoiceReceiptsRaw([
          'voice-secret-0',
          'voice-secret-1',
          'drifted-secret-2',
          'voice-secret-3',
          'voice-secret-4',
        ]).raw;
        currentVersion = 5;
      }
      if (materialReads === 2 && options.withdrawIndexOnSecondMaterialRead !== undefined) {
        withdrawn = true;
      }
      const resources = withdrawn && options.withdrawIndexOnSecondMaterialRead !== undefined
        ? baseResources.filter((_, index) => index !== options.withdrawIndexOnSecondMaterialRead)
        : baseResources;
      return { status: 200, data: { resources } };
    }
    throw new Error(`Unexpected fixture HTTP GET: ${path}`);
  });

  vi.mocked(axios.post).mockImplementation(async (url) => {
    throw new Error(`Unexpected fixture HTTP POST: ${new URL(String(url)).pathname}`);
  });

  return {
    scopeKey,
    refs,
    values,
    context,
    getCounts: () => ({ materialReads, settingsReads, currentnessReads }),
  };
}

describe('SavedSecret read-only receipt hydration W24-7 batched cost contract', () => {
  it('verifies R=5 read-only receipts in O(1) catalog and source reads (2 + 2) instead of 5*R', async () => {
    const fixture = createFiveReceiptsFixture();

    const snapshot = await runWithServerHttpBaseUrl('https://unrelated-home.example.test', () =>
      refreshSavedSecretCatalogForOperation({
        expectedScopeKey: fixture.scopeKey,
        operationContext: fixture.context,
        refreshCatalog: true,
      }),
    );

    expect(snapshot.savedSecretLegacyImport).toEqual({ status: 'complete' });
    expect(fixture.getCounts()).toEqual({
      materialReads: 2,
      settingsReads: 2,
      currentnessReads: 2,
    });
    expect(callSpies.readSavedSecretCatalogAdmissionForOperation).toHaveBeenCalledTimes(2);
    expect(callSpies.readSavedSecretCatalogAdmissionForOperation.mock.calls[0]?.[0]).toMatchObject({
      refreshCatalog: true,
      references: fixture.refs.map((ref) => ({ ref })),
    });
    expect(callSpies.readSavedSecretCatalogAdmissionForOperation.mock.calls[1]?.[0]).toMatchObject({
      refreshCatalog: true,
      references: fixture.refs.map((ref) => ({ ref })),
    });
    expect(axios.post).not.toHaveBeenCalled();

    const materializer = createSavedSecretMaterializerFromSnapshotV1(snapshot, {
      isCurrent: () => fixture.context.readSnapshot() === snapshot,
    });
    for (let index = 0; index < fixture.refs.length; index += 1) {
      expect(materializer.resolve(fixture.refs[index]!)).toMatchObject({
        status: 'ready',
        source: 'shared_resource',
        value: fixture.values[index],
      });
    }
  });

  it('fails closed with conflict when source settings drift before final verification', async () => {
    const fixture = createFiveReceiptsFixture({ driftSourceOnSecondMaterialRead: true });

    const snapshot = await runWithServerHttpBaseUrl('https://unrelated-home.example.test', () =>
      refreshSavedSecretCatalogForOperation({
        expectedScopeKey: fixture.scopeKey,
        operationContext: fixture.context,
        refreshCatalog: true,
      }),
    );

    expect(snapshot.savedSecretLegacyImport).toEqual({ status: 'pending', reason: 'conflict' });
    expect(fixture.getCounts()).toEqual({
      materialReads: 2,
      settingsReads: 2,
      currentnessReads: 2,
    });
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('fails closed with source-uncharacterized when any receipt value disagrees with its owned resource', async () => {
    const fixture = createFiveReceiptsFixture({
      overrideResourceValueAtIndex: { index: 4, value: 'different-owned-value' },
    });

    const snapshot = await runWithServerHttpBaseUrl('https://unrelated-home.example.test', () =>
      refreshSavedSecretCatalogForOperation({
        expectedScopeKey: fixture.scopeKey,
        operationContext: fixture.context,
        refreshCatalog: true,
      }),
    );

    expect(snapshot.savedSecretLegacyImport).toEqual({
      status: 'pending',
      reason: 'source-uncharacterized',
    });
    expect(fixture.getCounts()).toEqual({
      materialReads: 1,
      settingsReads: 1,
      currentnessReads: 1,
    });
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('fails closed when an admitted resource is withdrawn before final verification', async () => {
    const fixture = createFiveReceiptsFixture({ withdrawIndexOnSecondMaterialRead: 3 });

    const snapshot = await runWithServerHttpBaseUrl('https://unrelated-home.example.test', () =>
      refreshSavedSecretCatalogForOperation({
        expectedScopeKey: fixture.scopeKey,
        operationContext: fixture.context,
        refreshCatalog: true,
      }),
    );

    expect(snapshot.savedSecretLegacyImport).toEqual({
      status: 'pending',
      reason: 'source-unavailable',
    });
    const counts = fixture.getCounts();
    expect(counts.settingsReads).toBe(1);
    expect(counts.currentnessReads).toBe(1);
    expect(counts.materialReads).toBe(3);
    expect(axios.post).not.toHaveBeenCalled();
  });
});
