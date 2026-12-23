import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import {
  buildLaunchProfileArtifactHeaderV1,
  LaunchProfileArtifactV1Schema,
} from '@happier-dev/protocol/launchProfiles/launchProfileArtifactV1';
import {
  ProfileTransferMutationV1Schema,
  type ProfileTransferRowReadResponseV1,
} from '@happier-dev/protocol/profiles/profileTransferV1';
import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER,
  encodePlainArtifactStoredContent,
} from '@happier-dev/protocol/storage/artifactStoredContent';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { refreshActiveProfileCatalog } from './hydrateProfileCatalog';

const artifactStoreSpies = vi.hoisted(() => ({
  read: vi.fn(),
  readMany: vi.fn(),
}));

vi.mock('@/api/artifacts/accountArtifactStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/artifacts/accountArtifactStore')>();
  return {
    ...actual,
    createCredentialedAccountArtifactStore: (
      ...args: Parameters<typeof actual.createCredentialedAccountArtifactStore>
    ) => {
      const store = actual.createCredentialedAccountArtifactStore(...args);
      return {
        ...store,
        read: (...readArgs: Parameters<typeof store.read>) => {
          artifactStoreSpies.read(...readArgs);
          return store.read(...readArgs);
        },
        readMany: (...readManyArgs: Parameters<typeof store.readMany>) => {
          artifactStoreSpies.readMany(...readManyArgs);
          return store.readMany(...readManyArgs);
        },
      };
    },
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  artifactStoreSpies.read.mockReset();
  artifactStoreSpies.readMany.mockReset();
  resetActiveAccountSettingsSnapshotForTests();
});

function createFiveProfileArtifactsFixture(options: Readonly<{
  deleteArtifactAfterInitialLoad?: string;
}> = {}) {
  const accountId = 'profile-artifacts-owner-w24';
  const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
  const credentials = { token, encryption: null };
  const scopeKey = resolveAccountSettingsScopeKey(credentials);
  const artifactIds = [
    'prof-art-0',
    'prof-art-1',
    'prof-art-2',
    'prof-art-3',
    'prof-art-4',
  ] as const;

  const artifacts = new Map<string, Readonly<{ id: string }> & Readonly<Record<string, unknown>>>();
  for (let index = 0; index < artifactIds.length; index += 1) {
    const artifactId = artifactIds[index]!;
    const content = LaunchProfileArtifactV1Schema.parse({
      kind: 'launch-profile.v1',
      profile: {
        v: SESSION_PRESET_BODY_VERSION,
        id: `profile-${index}`,
        name: `Profile ${index}`,
        createdAt: 1,
        updatedAt: 1,
      },
      secretBindings: {},
    });
    artifacts.set(artifactId, {
      id: artifactId,
      header: encodePlainArtifactStoredContent(buildLaunchProfileArtifactHeaderV1(content)),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(content) }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      headerVersion: 2 + index,
      bodyVersion: 5 + index,
      ownerAccountId: accountId,
      access: 'owner',
      encryptionMode: 'plain',
      publicAudience: 'none',
      seq: 1,
      createdAt: 1,
      updatedAt: 1,
    });
  }

  let raw: Record<string, unknown> = {
    profiles: artifactIds.map((artifactId) => ({ artifactId })),
  };
  let settingsVersion = 7;
  let control: ProfileTransferRowReadResponseV1 = { status: 'absent' };
  let rows: ReadonlyArray<{ id: string; revision: number; content: unknown }> = [];
  const mutations: ReturnType<typeof ProfileTransferMutationV1Schema.parse>[] = [];
  const singleArtifactGets: string[] = [];
  const batchArtifactReads: (readonly string[])[] = [];

  const operationContext = createInvocationSavedSecretOperationContextV1({
    credentials,
    serverHttpBaseUrl: 'https://w24-profiles.example.test',
    snapshot: {
      source: 'network',
      settings: accountSettingsParse({}),
      rawSettings: raw,
      settingsVersion,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey,
    },
    isCurrent: async () => true,
  });

  vi.spyOn(axios, 'get').mockImplementation(async (input) => {
    const url = new URL(String(input));
    const path = url.pathname;
    if (path === '/v1/account/encryption/currentness') {
      return {
        status: 200,
        data: {
          mode: 'plain',
          version: 1,
          settingsVersion,
          signingKeyFingerprint: null,
          contentKeyFingerprint: null,
          updatedAt: 1,
        },
      };
    }
    if (path === '/v1/account/encryption') {
      return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    }
    if (path === '/v1/account/entity-rows/profiles') {
      return {
        status: 200,
        data: {
          status: 'listed',
          rows,
          nextCursor: null,
          complete: true,
          diagnostics: [],
          referenceGuardRevision: rows.length ? 0 : 'absent',
          transferControl: control,
        },
      };
    }
    if (path === '/v1/account/entity-rows/profiles/reference-guard') {
      return { status: 200, data: { status: 'ready', revision: rows.length ? 0 : 'absent' } };
    }
    if (path === '/v1/account/entity-rows/profiles/transfer') {
      return { status: 200, data: control };
    }
    if (path.startsWith('/v1/account/entity-rows/') && path !== '/v1/account/entity-rows/profiles') {
      return { status: 404, data: {} };
    }
    if (path === '/v2/account/settings') {
      return { status: 200, data: { content: { t: 'plain', v: raw }, version: settingsVersion } };
    }
    if (path === '/v2/account/settings/history') {
      return { status: 200, data: { snapshots: [] } };
    }
    if (path === '/v1/artifacts') {
      return { status: 200, data: artifactListResponse(String(input), []) };
    }
    if (path.startsWith('/v1/artifacts/')) {
      const artifactId = decodeURIComponent(path.slice('/v1/artifacts/'.length));
      singleArtifactGets.push(artifactId);
      const row = artifacts.get(artifactId);
      if (!row) return { status: 404, data: { error: 'artifact_not_found' } };
      return { status: 200, data: { publicAudience: 'none', ...row } };
    }
    throw new Error(`Unexpected fixture HTTP GET: ${path}`);
  });

  vi.spyOn(axios, 'post').mockImplementation(async (input, body) => {
    const path = new URL(String(input)).pathname;
    if (path === '/v1/artifacts/read') {
      const ids = (body as { artifactIds?: readonly string[] }).artifactIds ?? [];
      batchArtifactReads.push([...ids]);
      const response = artifactReadResponse(body, (id) => artifacts.get(id) ?? null);
      if (batchArtifactReads.length === 1 && options.deleteArtifactAfterInitialLoad) {
        artifacts.delete(options.deleteArtifactAfterInitialLoad);
      }
      return response;
    }
    if (path === '/v1/account/entity-rows/profiles/transfer') {
      const mutation = ProfileTransferMutationV1Schema.parse(body);
      mutations.push(mutation);
      if (mutation.operation === 'prepare') {
        rows = mutation.imports.map((row) => ({ id: row.id, revision: 0, content: row.content }));
      }
      control = {
        status: 'present',
        revision: mutation.operation === 'prepare' ? 1 : 2,
        content: mutation.content,
      };
      return { status: 200, data: { status: 'updated', revision: control.revision, cursor: control.revision } };
    }
    if (path === '/v2/account/settings') {
      const request = AccountSettingsV2UpdateRequestSchema.parse(body);
      if (request.content?.t !== 'plain') throw new Error('Expected plain settings cleanup envelope');
      raw = request.content.v;
      settingsVersion += 1;
      return { status: 200, data: { success: true, version: settingsVersion } };
    }
    throw new Error(`Unexpected fixture HTTP POST: ${path}`);
  });

  return {
    credentials,
    operationContext,
    artifactIds,
    mutations,
    singleArtifactGets,
    batchArtifactReads,
  };
}

describe('CLI Profile catalog transfer artifact revision batching W24-7 cost contract', () => {
  it('batches N=5 profile artifact revision reads via readMany once instead of 5 serial read calls', async () => {
    const fixture = createFiveProfileArtifactsFixture();

    const catalog = await refreshActiveProfileCatalog({
      credentials: fixture.credentials,
      operationContext: fixture.operationContext,
    });

    expect(catalog).toMatchObject({
      status: 'ready',
      source: 'destination',
      authority: 'active',
    });
    expect(catalog.status === 'ready' ? catalog.records : []).toHaveLength(5);
    expect(fixture.mutations.map((mutation) => mutation.operation)).toEqual(['prepare', 'activate']);
    expect(fixture.singleArtifactGets).toEqual([]);
    expect(fixture.batchArtifactReads).toEqual([
      [...fixture.artifactIds],
      [...fixture.artifactIds],
    ]);
    expect(artifactStoreSpies.read).toHaveBeenCalledTimes(0);
    expect(artifactStoreSpies.readMany).toHaveBeenCalledTimes(2);

    const prepareContent = fixture.mutations[0]?.content;
    expect(prepareContent?.t).toBe('plain');
    if (prepareContent?.t === 'plain') {
      const inventory = (prepareContent.v as {
        inventory: readonly Readonly<{ kind: string; id: string; revision: unknown }>[];
      }).inventory;
      const artifactInventory = inventory.filter((entry) => entry.kind === 'artifact');
      expect(artifactInventory).toEqual(
        fixture.artifactIds.map((id, index) => ({
          kind: 'artifact',
          id,
          revision: { headerVersion: 2 + index, bodyVersion: 5 + index },
        })),
      );
    }
  });

  it('returns partial and withholds transfer when an artifact is missing during batched readMany revision check', async () => {
    const fixture = createFiveProfileArtifactsFixture({
      deleteArtifactAfterInitialLoad: 'prof-art-2',
    });

    const catalog = await refreshActiveProfileCatalog({
      credentials: fixture.credentials,
      operationContext: fixture.operationContext,
    });

    expect(catalog).toMatchObject({
      status: 'ready',
      source: 'legacy',
      authority: 'inactive',
    });
    expect(fixture.mutations).toEqual([]);
    expect(fixture.singleArtifactGets).toEqual([]);
    expect(fixture.batchArtifactReads).toEqual([
      [...fixture.artifactIds],
      [...fixture.artifactIds],
    ]);
    expect(artifactStoreSpies.read).toHaveBeenCalledTimes(0);
    expect(artifactStoreSpies.readMany).toHaveBeenCalledTimes(2);
  });
});
