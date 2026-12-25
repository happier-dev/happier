import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountSettingsSchema, FeaturesResponseSchema } from '@happier-dev/protocol';
import { readCapturedField } from '@/testkit/http/capturedRequest';
import { openSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { SavedSecretCatalogEntryV1Schema, type SavedSecretResourceMaterialV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from './savedSecretOperationContext';
import { prepareOwnedSavedSecretCredentialRotationsForOperation } from './personalSavedSecretActionHost';

const callSpies = vi.hoisted(() => ({
  readSavedSecretCatalogForOperation: vi.fn(),
  resolveCliAccountContentStorageContext: vi.fn(),
}));

// HTTP is the process boundary; catalog read, storage context resolution, and sealing stay real.
vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return {
    ...actual,
    default: Object.assign(actual.default.create(), { get: vi.fn(), post: vi.fn(), request: vi.fn() }),
  };
});

vi.mock('@/settings/secrets/savedSecretCatalogRead', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/settings/secrets/savedSecretCatalogRead')>();
  return {
    ...actual,
    readSavedSecretCatalogForOperation: (...args: Parameters<typeof actual.readSavedSecretCatalogForOperation>) => {
      callSpies.readSavedSecretCatalogForOperation(...args);
      return actual.readSavedSecretCatalogForOperation(...args);
    },
  };
});

vi.mock('@/api/client/accountKvJsonTransport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client/accountKvJsonTransport')>();
  return {
    ...actual,
    resolveCliAccountContentStorageContext: (...args: Parameters<typeof actual.resolveCliAccountContentStorageContext>) => {
      callSpies.resolveCliAccountContentStorageContext(...args);
      return actual.resolveCliAccountContentStorageContext(...args);
    },
  };
});

afterEach(() => {
  vi.mocked(axios.get).mockReset();
  vi.mocked(axios.post).mockReset();
  vi.mocked(axios.request).mockReset();
  callSpies.readSavedSecretCatalogForOperation.mockReset();
  callSpies.resolveCliAccountContentStorageContext.mockReset();
  vi.unstubAllGlobals();
});

function createRotationFixture() {
  const accountId = 'secret-owner-w23';
  const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
  const credentials = { token, encryption: null };
  const operationContext = createInvocationSavedSecretOperationContextV1({
    credentials,
    serverHttpBaseUrl: 'https://w23-rotation.example.test',
    isCurrent: async () => true,
    snapshot: {
      source: 'network',
      settings: AccountSettingsSchema.parse({}),
      rawSettings: {},
      settingsVersion: 0,
      loadedAtMs: 1,
      scopeKey: resolveAccountSettingsScopeKeyForToken(token),
      settingsSecretsReadKeys: [],
    },
  });

  const resources: SavedSecretResourceMaterialV1[] = Array.from({ length: 6 }, (_, index) => ({
    resourceId: `item-${index}`,
    encryptionMode: 'plain',
    recipientEnvelope: null,
    storedContent: { t: 'plain', v: { v: 1, name: `Secret ${index}`, kind: 'apiKey', value: `initial-${index}` } },
    entry: SavedSecretCatalogEntryV1Schema.parse({
      ref: formatSharedSavedSecretRefV1(`item-${index}`),
      source: 'shared_resource',
      relationship: 'owner',
      ownerAccountId: accountId,
      name: `Secret ${index}`,
      kind: 'apiKey',
      revision: 7 + index,
      materialStatus: 'ready',
      deploymentReferenceState: 'unreferenced',
      capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
    }),
  }));

  const materialReads: (readonly string[] | undefined)[] = [];
  let currentnessReads = 0;

  vi.stubGlobal('fetch', async () => Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: {} })));
  vi.mocked(axios.get).mockImplementation(async (url, config) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/resources/materials')) {
      const selected = readCapturedField(config?.params, 'resourceIds') as string[] | undefined;
      materialReads.push(selected);
      return {
        status: 200,
        data: {
          resources: resources.filter((row) => 'resourceId' in row && (!selected || selected.includes(row.resourceId))),
        },
      };
    }
    if (path === '/v1/account/encryption') {
      return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    }
    if (path.endsWith('/currentness')) {
      currentnessReads += 1;
      return {
        status: 200,
        data: {
          mode: 'plain',
          version: 1,
          settingsVersion: 0,
          signingKeyFingerprint: null,
          contentKeyFingerprint: null,
          updatedAt: 1,
          recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
        },
      };
    }
    throw new Error(`Unexpected fixture HTTP GET: ${path}`);
  });

  return {
    accountId,
    credentials,
    operationContext,
    resources,
    materialReads,
    getCurrentnessReads: () => currentnessReads,
  };
}

describe('Saved Secret credential rotation W23-2 batched read and storage-context cost contract', () => {
  it('rotates 5 secrets with 1 catalog read (all 5 refs), 1 storage context resolution, and exact output order', async () => {
    const fixture = createRotationFixture();
    const secrets = [
      { resourceId: 'item-4', value: 'rotated-4' },
      { resourceId: 'item-1', value: 'rotated-1' },
      { resourceId: 'item-3', value: 'rotated-3' },
      { resourceId: 'item-0', value: 'rotated-0' },
      { resourceId: 'item-2', value: 'rotated-2' },
    ] as const;

    const result = await prepareOwnedSavedSecretCredentialRotationsForOperation({
      credentials: fixture.credentials,
      operationContext: fixture.operationContext,
      secrets,
    });

    expect(callSpies.readSavedSecretCatalogForOperation).toHaveBeenCalledTimes(1);
    expect(callSpies.readSavedSecretCatalogForOperation.mock.calls[0]?.[0]).toMatchObject({
      predecessor: 'exclude',
      references: secrets.map((secret) => ({
        ref: formatSharedSavedSecretRefV1(secret.resourceId),
        required: false,
      })),
    });
    expect(callSpies.resolveCliAccountContentStorageContext).toHaveBeenCalledTimes(1);
    expect(fixture.materialReads).toEqual([['item-4', 'item-1', 'item-3', 'item-0', 'item-2']]);
    expect(fixture.getCurrentnessReads()).toBe(1);

    expect(result.status).toBe('prepared');
    expect(result.updates.map((update) => update.resourceId)).toEqual(['item-4', 'item-1', 'item-3', 'item-0', 'item-2']);
    expect(result.updates.map((update) => update.expectedRevision)).toEqual([11, 8, 10, 7, 9]);

    for (let index = 0; index < secrets.length; index += 1) {
      const secret = secrets[index]!;
      const update = result.updates[index]!;
      expect(
        openSavedSecretResourceStoredContentV1({
          resourceId: update.resourceId,
          mode: 'plain',
          storedContent: update.storedContent,
        }),
      ).toMatchObject({ value: secret.value });
    }
  });

  it('returns an empty updates list immediately when secrets is empty without catalog or storage reads', async () => {
    const fixture = createRotationFixture();

    const result = await prepareOwnedSavedSecretCredentialRotationsForOperation({
      credentials: fixture.credentials,
      operationContext: fixture.operationContext,
      secrets: [],
    });

    expect(result).toEqual({ status: 'prepared', updates: [] });
    expect(callSpies.readSavedSecretCatalogForOperation).toHaveBeenCalledTimes(0);
    expect(callSpies.resolveCliAccountContentStorageContext).toHaveBeenCalledTimes(0);
    expect(fixture.materialReads).toEqual([]);
    expect(fixture.getCurrentnessReads()).toBe(0);
  });

  it('rejects missing resources with not_found before resolving storage context', async () => {
    const fixture = createRotationFixture();

    await expect(
      prepareOwnedSavedSecretCredentialRotationsForOperation({
        credentials: fixture.credentials,
        operationContext: fixture.operationContext,
        secrets: [
          { resourceId: 'item-0', value: 'rotated-0' },
          { resourceId: 'missing-item', value: 'rotated-missing' },
        ],
      }),
    ).rejects.toMatchObject({ ok: false, errorCode: 'not_found', code: 'not_found' });

    expect(callSpies.readSavedSecretCatalogForOperation).toHaveBeenCalledTimes(1);
    expect(callSpies.resolveCliAccountContentStorageContext).toHaveBeenCalledTimes(0);
  });

  it('rejects recipient-only resources with not_found before resolving storage context', async () => {
    const fixture = createRotationFixture();
    const recipientRow = fixture.resources[2]!;
    if (!('resourceId' in recipientRow)) throw new Error('Expected a saved secret');
    fixture.resources[2] = {
      ...recipientRow,
      entry: {
        ...recipientRow.entry,
        ownerAccountId: 'other-account',
        relationship: 'recipient',
      },
    };

    await expect(
      prepareOwnedSavedSecretCredentialRotationsForOperation({
        credentials: fixture.credentials,
        operationContext: fixture.operationContext,
        secrets: [
          { resourceId: 'item-0', value: 'rotated-0' },
          { resourceId: 'item-2', value: 'rotated-2' },
        ],
      }),
    ).rejects.toMatchObject({ ok: false, errorCode: 'not_found', code: 'not_found' });

    expect(callSpies.readSavedSecretCatalogForOperation).toHaveBeenCalledTimes(1);
    expect(callSpies.resolveCliAccountContentStorageContext).toHaveBeenCalledTimes(0);
  });
});
