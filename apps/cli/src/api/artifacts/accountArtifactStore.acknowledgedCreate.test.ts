import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createReviewRecordPortV1, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { artifactIdScopeMatchesAccountV1 } from '@happier-dev/protocol/artifacts/idScope';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { decodeStoredCredentials, encodeRequesterCredentials } from '@/persistence';
import { ArtifactEncryptionMaterialUnavailableError, createAccountArtifactStore, createAcknowledgedAccountArtifactTransport } from './accountArtifactStore';
import { createArtifactOwnerRecipientFixture, readArtifactMutationKind, readCarrierMutation } from './accountArtifactStore.testkit';

const { mockGet, mockPost } = vi.hoisted(() => ({ mockGet: vi.fn(), mockPost: vi.fn() }));
vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: Object.assign(actual.default.create(), actual.default, { get: mockGet, post: mockPost }) };
});

describe('acknowledged Account Artifact creation', () => {
  beforeEach(() => { mockGet.mockReset(); mockPost.mockReset(); });

  it.each([['ECONNRESET', 'outcome_unknown'], ['ECONNREFUSED', 'ECONNREFUSED']])(
    'classifies a %s create with an explicit receipt', async (transportCode, code) => {
      const store = createAccountArtifactStore({ accountContent: { accountId: 'owner', encryption: null },
        getAccountEncryptionMode: async () => 'plain' });
      mockPost.mockRejectedValue(Object.assign(new Error(transportCode), { code: transportCode }));
      await expect(store.create({ artifactId: '11111111-1111-4111-8111-111111111111',
        header: { title: 'Workflow' }, body: 'content', includeCreationReceipt: true,
        authorizationHeaders: async () => ({ Authorization: 'Bearer test' }) })).rejects.toMatchObject({ code });
    },
  );

  it('sends the explicit non-content Review start beside sealed Artifact content', async () => {
    const store = createAccountArtifactStore({ accountContent: { accountId: 'owner', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    mockPost.mockImplementation(async (_url: string, wire: unknown) => ({ status: 200, data: {
      ...readCarrierMutation(wire), id: '11111111-1111-4111-8111-111111111111', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
      publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    } }));
    const reviewMetadata = { projectSourceId: null, workflowId: null, subjectKind: 'comparison' as const,
      sourceKind: 'direct' as const, state: 'running' as const, currentRoundOrdinal: 1, startedAt: 1, finishedAt: null };
    await store.create({ artifactId: '11111111-1111-4111-8111-111111111111',
      header: { kind: 'review.v1', v: 1, reviewId: '11111111-1111-4111-8111-111111111111', title: 'Private title' },
      body: JSON.stringify({ v: 1, rounds: [] }), reviewMetadata,
      authorizationHeaders: async () => ({ Authorization: 'Bearer test' }) });
    expect(readCarrierMutation(mockPost.mock.calls[0]![1])).toMatchObject({ reviewMetadata });
  });

  it('creates an encrypted Review through admitted Account storage when optional query hints are unavailable', async () => {
    const homeId = 'srv_acknowledged_artifact';
    const accountId = 'owner';
    const reviewId = '11111111-1111-4111-8111-111111111111';
    const accountSecret = new Uint8Array(32).fill(5);
    const recipient = await createArtifactOwnerRecipientFixture({ homeId, accountId, accountSecret });
    const store = createAccountArtifactStore({ accountContent: { accountId, encryption: { type: 'legacy', secret: accountSecret } },
      serverIdentityId: homeId, getAccountEncryptionMode: async () => 'e2ee' });
    mockGet.mockImplementation(async (url: string) => {
      const target = new URL(url);
      if (`${target.pathname}${target.search}` === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1) {
        return { status: 200, data: { ...createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' }), ...recipient } };
      }
      expect(target.pathname).toBe(`/v1/artifacts/${reviewId}`);
      return { status: 404, data: {} };
    });
    let persisted: Readonly<Record<string, unknown>> | undefined;
    mockPost.mockImplementation(async (url: string, wire: unknown) => {
      expect(new URL(url).pathname).toBe('/v1/artifacts');
      const mutation = readCarrierMutation(wire);
      const kind = readArtifactMutationKind(wire, mutation);
      // Home needs the stored kind to admit Review metadata beside opaque content.
      if (kind.kindHint !== REVIEW_ARTIFACT_KIND_V1) return { status: 400, data: { error: 'Invalid parameters' } };
      expect(mutation).toMatchObject({ id: reviewId, reviewMetadata: { currentRoundOrdinal: 1, startedAt: 10 } });
      persisted = { ...mutation, kindHint: kind.kindHint, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee',
        publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
      return { status: 200, data: persisted };
    });
    const authorizationHeaders = async () => ({ Authorization: 'Bearer admitted-fixture' });
    const records = createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport({
      read: (id, options) => store.read(id, { ...options, authorizationHeaders }),
      create: input => store.create({ ...input, authorizationHeaders }),
      update: input => store.update({ ...input, authorizationHeaders }),
    }));

    await expect(records.start({ reviewId, title: 'Private review', subjectKind: 'comparison', sourceKind: 'direct',
      reviewerIds: ['person-owner'], startedAt: 10 })).resolves.toMatchObject({
      reviewRound: { reviewId, roundOrdinal: 1 },
      updateHandle: { artifactId: reviewId, ownerAccountId: accountId, header: { title: 'Private review' } },
    });
    expect(persisted).toMatchObject({ id: reviewId, encryptionMode: 'e2ee', kindHint: REVIEW_ARTIFACT_KIND_V1 });
  });

  it('returns acknowledged created content without reading its own write', async () => {
    const store = createAccountArtifactStore({ accountContent: { accountId: 'owner', encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    mockPost.mockImplementation(async (_url: string, wire: unknown) => ({ status: 200, data: {
      ...readCarrierMutation(wire), id: 'created', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain',
      publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    } }));
    const authorizationHeaders = async () => ({ Authorization: 'Bearer test' });
    const transport = createAcknowledgedAccountArtifactTransport({ ...store,
      create: input => store.create({ ...input, authorizationHeaders }) });
    expect(await transport.create({ artifactId: 'created', header: { title: 'Created' }, body: 'reviewed bytes' }))
      .toMatchObject({ artifactId: 'created', ownerAccountId: 'owner', access: 'owner',
        body: 'reviewed bytes', header: { title: 'Created' }, revision: { headerVersion: 1, bodyVersion: 1 } });
    expect(mockGet).not.toHaveBeenCalled();
    mockPost.mockResolvedValue({ status: 200, data: {
      id: 'created', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
      header: encodePlainArtifactStoredContent({ title: 'Incumbent' }),
      body: encodePlainArtifactStoredContent({ body: 'incumbent bytes' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      headerVersion: 3, bodyVersion: 4, seq: 4, createdAt: 1, updatedAt: 4,
    } });
    expect(await transport.create({ artifactId: 'created', header: { title: 'Replacement' }, body: 'replacement bytes' }))
      .toMatchObject({ header: { title: 'Incumbent' }, body: 'incumbent bytes', revision: { headerVersion: 3, bodyVersion: 4 } });
    expect(mockGet).not.toHaveBeenCalled();
  });

  it.each(['plain', 'e2ee'] as const)('rejoins an Account-scoped %s creation from its acknowledgement', async mode => {
    const encryption = mode === 'plain' ? null : { type: 'legacy' as const, secret: new Uint8Array(32).fill(5) };
    const homeId = 'srv_acknowledged_artifact';
    const recipients = new Map(encryption ? await Promise.all(['owner', 'another-owner'].map(async accountId => [accountId,
      await createArtifactOwnerRecipientFixture({ homeId, accountId, accountSecret: encryption.secret }),
    ] as const)) : []);
    const storeFor = (accountId: string) => createAccountArtifactStore({ accountContent: { accountId, encryption },
      serverIdentityId: homeId, getAccountEncryptionMode: async () => mode });
    const store = storeFor('owner');
    let actorAccountId = 'owner';
    mockGet.mockImplementation(async (url: string) => {
      const target = new URL(url);
      // Sealing needs the Home's recipient proof; an Artifact re-read remains forbidden.
      expect(`${target.pathname}${target.search}`).toBe(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1);
      return { status: 200, data: { ...createAccountEncryptionCurrentnessFixture({ mode }), ...recipients.get(actorAccountId) } };
    });
    const committed = new Map<string, Record<string, unknown>>();
    mockPost.mockImplementation(async (_url: string, wire: unknown) => {
      const write = readCarrierMutation(wire);
      const artifactId = String(write.id);
      expect(artifactIdScopeMatchesAccountV1({ artifactId, accountId: actorAccountId, idScope: write.idScope })).toBe(true);
      expect(artifactIdScopeMatchesAccountV1({ artifactId, accountId: 'foreign', idScope: write.idScope })).toBe(false);
      const created = !committed.has(artifactId);
      if (created) committed.set(artifactId, {
        ...write, ownerAccountId: actorAccountId, access: 'owner', encryptionMode: mode, publicAudience: 'none',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
      });
      return { status: 200, data: { ...committed.get(artifactId), created } };
    });
    const input = { creationSource: 'request-identity', includeAcknowledgedContent: true, includeCreationReceipt: true as const,
      header: { title: 'Notes' }, body: 'committed bytes', authorizationHeaders: async () => ({ Authorization: 'Bearer test' }) };
    const first = await store.create(input);
    const retry = await store.create({ ...input, body: 'attempted bytes' });
    expect(first).toHaveProperty('created', true);
    expect(retry).toMatchObject({ artifactId: first.artifactId, created: false, acknowledged: { body: 'committed bytes' } });
    expect(committed.size).toBe(1);
    if (mode === 'plain') expect(mockGet).not.toHaveBeenCalled();

    actorAccountId = 'another-owner';
    const { includeCreationReceipt: _includeCreationReceipt, ...ordinaryInput } = input;
    const other = await storeFor(actorAccountId).create(ordinaryInput);
    expect(other.artifactId).not.toBe(first.artifactId);
    expect(other).not.toHaveProperty('created');
    expect(committed.size).toBe(2);
  });

  it('returns a projected requester\'s e2ee creation from the key it sealed, without the Account content root', async () => {
    const homeId = 'srv_acknowledged_artifact';
    const accountId = 'requester';
    const accountSecret = new Uint8Array(32).fill(5);
    const recipient = await createArtifactOwnerRecipientFixture({ homeId, accountId, accountSecret });
    // Another person's Machine receives the requester's public X-Wing key and none of their private keys.
    const projected = decodeStoredCredentials(await encodeRequesterCredentials({ token: 'requester-token',
      encryption: { type: 'legacy', secret: accountSecret } }));
    if (!projected?.accountXWingPublicKey) throw new Error('Missing projected requester credentials');
    const store = createAccountArtifactStore({ accountContent: { accountId, encryption: null,
      accountXWingPublicKey: projected.accountXWingPublicKey },
      serverIdentityId: homeId, getAccountEncryptionMode: async () => 'e2ee' });
    mockGet.mockImplementation(async (url: string) => {
      const target = new URL(url);
      expect(`${target.pathname}${target.search}`).toBe(ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1);
      return { status: 200, data: { ...createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' }), ...recipient } };
    });
    let committed: Readonly<Record<string, unknown>> | undefined;
    mockPost.mockImplementation(async (_url: string, wire: unknown) => {
      committed ??= { ...readCarrierMutation(wire), ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee',
        publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
      return { status: 200, data: committed };
    });
    const input = { artifactId: '22222222-2222-4222-8222-222222222222', includeAcknowledgedContent: true,
      header: { title: 'Ask' }, body: 'asked bytes', authorizationHeaders: async () => ({ Authorization: 'Bearer test' }) };

    await expect(store.create(input)).resolves.toMatchObject({ acknowledged: { body: 'asked bytes' } });
    // A same-id incumbent sealed under another key still opens only through Account custody, which is not here.
    await expect(store.create({ ...input, body: 'retried bytes' })).rejects.toBeInstanceOf(ArtifactEncryptionMaterialUnavailableError);
  });

  it('honors explicit absent attribution instead of falling back to the account actor', async () => {
    const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null },
      getAccountEncryptionMode: async () => 'plain', savedBy: { kind: 'person', accountId: 'owner' } });
    mockPost.mockResolvedValue({ status: 200, data: { id: 'released', headerVersion: 1, bodyVersion: 1 } });
    await store.create({ artifactId: 'released', header: { title: 'Released' }, body: 'portable bytes', savedBy: null });
    expect(readCarrierMutation(mockPost.mock.calls[0]![1])).not.toHaveProperty('provenance');
  });
});
