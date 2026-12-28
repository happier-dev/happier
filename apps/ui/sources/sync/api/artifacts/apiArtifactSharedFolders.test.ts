import { afterEach, describe, expect, it, vi } from 'vitest';
import nacl from 'tweetnacl';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { makeClassicalAccountResourceRecipient, makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import {
  openEncryptedDataKeyEnvelopeV1,
  sealEncryptedDataKeyEnvelopeV1,
} from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';

import { standardCleanup } from '@/dev/testkit';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { namedArtifactHeadersResponse } from '@/dev/testkit/harness/artifactShareHome';
import { createServedHomeAccountToken, serveActionHomes, type ServedHomeRequest } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
const {
  createArtifactSharedFolder,
  listArtifactSharedFolders,
  placeArtifactInSharedFolder,
  previewArtifactSharedFolderPlacement,
  reparentArtifactSharedFolder,
  setArtifactSharedFolderGrant,
} = await import('./apiArtifactSharedFolders');

const ownerAccountId = 'account-owner';
let served: Awaited<ReturnType<typeof serveActionHomes>> | null = null;

afterEach(async () => {
  await served?.dispose();
  served = null;
  standardCleanup();
});

describe('apiArtifactSharedFolders', () => {
  it('settles a folder read with the Account change refusal and can retry on the original Account', async () => {
    const folderReadAccounts: (string | null)[] = [];
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId: ownerAccountId, currentAccount: true }],
      route(request) {
        if (request.path !== '/v1/artifact-folders' || request.method !== 'GET') return undefined;
        folderReadAccounts.push(request.accountId);
        return Response.json({ folders: [] });
      },
    });
    const scope = { serverId: served.homes.home!.id, accountId: ownerAccountId };
    await expect(listArtifactSharedFolders(scope)).resolves.toEqual({ ok: true, value: [] });

    await served.switchAccount('home', 'account-other');
    await expect(listArtifactSharedFolders(scope)).resolves.toEqual({ ok: false, code: 'action_account_scope_changed' });
    expect(folderReadAccounts).toEqual([ownerAccountId]);

    await served.switchAccount('home', ownerAccountId);
    await expect(listArtifactSharedFolders(scope)).resolves.toEqual({ ok: true, value: [] });
    expect(folderReadAccounts).toEqual([ownerAccountId, ownerAccountId]);
  });

  it('lists, creates, previews, and passes through typed server refusals unchanged', async () => {
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId: ownerAccountId, currentAccount: true }],
      route: (request) => {
        if (request.path === '/v1/artifact-folders' && request.method === 'GET') {
          return Response.json({
            folders: [
              {
                id: 'folder-1',
                name: 'Design Specs',
                parentId: null,
                projectKey: 'proj-alpha',
                ownerAccountId,
                access: 'owner',
              },
            ],
          });
        }
        if (request.path === '/v1/artifact-folders' && request.method === 'POST') {
          return Response.json({
            id: 'folder-2',
            name: 'Q4 Specs',
            parentId: 'folder-1',
            projectKey: 'proj-alpha',
            ownerAccountId,
            access: 'owner',
          });
        }
        if (request.path === '/v1/artifact-folders/folder-1/parent' && request.method === 'PUT') {
          return Response.json({ error: 'artifact_folder_cycle' }, { status: 409 });
        }
        if (request.path.startsWith('/v1/artifacts/art-1/folder/preview') && request.method === 'POST') {
          return Response.json({
            currentFolderId: 'folder-1',
            accessLost: [{ accountId: 'acct-bob', displayName: 'Bob Rivera' }],
            accessGained: [{ accountId: 'acct-carol', displayName: 'Carol Diaz' }],
            accessDowngraded: [],
          });
        }
        return undefined;
      },
    });
    const scope = { serverId: served.homes.home!.id, accountId: ownerAccountId };

    const listed = await listArtifactSharedFolders(scope, { projectKey: 'proj-alpha' });
    expect(listed).toEqual({
      ok: true,
      value: [
        expect.objectContaining({ id: 'folder-1', name: 'Design Specs', projectKey: 'proj-alpha' }),
      ],
    });

    const created = await createArtifactSharedFolder(scope, {
      name: 'Q4 Specs',
      parentId: 'folder-1',
      projectKey: 'proj-alpha',
    });
    expect(created.ok).toBe(true);
    if (created.ok) expect(created.value.id).toBe('folder-2');

    const cycle = await reparentArtifactSharedFolder(scope, 'folder-1', 'folder-2');
    expect(cycle).toMatchObject({ ok: false, code: 'artifact_folder_cycle' });

    const preview = await previewArtifactSharedFolderPlacement(scope, 'art-1', null);
    expect(preview).toEqual({
      ok: true,
      value: {
        currentFolderId: 'folder-1',
        accessLost: [{ accountId: 'acct-bob', displayName: 'Bob Rivera' }],
        accessGained: [{ accountId: 'acct-carol', displayName: 'Carol Diaz' }],
        accessDowngraded: [],
      },
    });
  });

  it('accepts the legacy placement preview from a server without the access downgrade projection', async () => {
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId: ownerAccountId, currentAccount: true }],
      route: (request) => {
        if (request.path.startsWith('/v1/artifacts/art-1/folder/preview') && request.method === 'POST') {
          expect(request.url.searchParams.get('includeAccessDowngrade')).toBe('1');
          return Response.json({ currentFolderId: 'folder-1', accessLost: [] });
        }
        return undefined;
      },
    });
    const scope = { serverId: served.homes.home!.id, accountId: ownerAccountId };

    await expect(previewArtifactSharedFolderPlacement(scope, 'art-1', null)).resolves.toEqual({
      ok: true,
      value: { currentFolderId: 'folder-1', accessLost: [] },
    });
  });

  it('seals and commits E2EE key envelopes ONLY for the changed pairs returned by server prepare', async () => {
    const homeId = 'srv_artifact_shared_folder';
    const bob = await makeSignedAccountResourceRecipient({
      homeId, accountId: 'acct-bob', recoverySecret: new Uint8Array(32).fill(63),
    });
    const bobKeys = nacl.box.keyPair();
    const carolKeys = nacl.box.keyPair();
    const ownerKeys = nacl.box.keyPair();
    const dataKey = new Uint8Array(32).fill(42);
    const ownerEnvelope = encodeBase64(
      sealEncryptedDataKeyEnvelopeV1({
        suite: 'legacy',
        purpose: 'artifact',
        dataKey,
        recipientPublicKey: ownerKeys.publicKey,
        randomBytes: (length) => new Uint8Array(length).fill(7),
      }),
      'base64',
    );
    const committed: ServedHomeRequest[] = [];
    const censusReads: string[] = [];
    const progress: Array<{ completed: number; total: number }> = [];
    const kv = createAccountKvHttpFixture();
    const secret = new Uint8Array(32).fill(19);
    const currentness = await createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId: ownerAccountId, homeId, secret });

    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId: ownerAccountId, currentAccount: true, serverIdentityId: homeId,
        accountMode: 'e2ee', encryptionCurrentness: () => currentness,
        credentials: { token: createServedHomeAccountToken(ownerAccountId, true), secret: encodeBase64(secret, 'base64url') } }],
      route: async (request) => {
        const recorded = await kv.handleFetch(request.url, { method: request.method, ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) });
        if (recorded) return recorded;
        const folder = { id: 'folder-1', name: 'Design Specs', parentId: null, projectKey: null, ownerAccountId, access: 'owner' };
        if (request.path === '/v1/artifacts/read') return await namedArtifactHeadersResponse({ body: request.body, dataKey, dataEncryptionKey: ownerEnvelope, ownerAccountId });
        if (request.path === '/v1/artifacts/art-e2ee/folder' && request.method === 'PUT') return Response.json({ folder, prepare: [] });
        if (request.path === '/v1/artifact-folders/folder-1/access/grants' && request.method === 'PUT') {
          return Response.json({
            folder,
            grants: [],
            prepare: [{ artifactId: 'art-e2ee', recipientAccountIds: ['acct-bob'] }],
          });
        }
        if (request.path === '/v1/artifacts/art-e2ee/access/recipients' && request.method === 'GET') {
          censusReads.push(request.path);
          const bobBinding = makeClassicalAccountResourceRecipient(bobKeys.publicKey);
          const carolBinding = makeClassicalAccountResourceRecipient(carolKeys.publicKey);
          return Response.json({
            artifactId: 'art-e2ee',
            ownerAccountId,
            encryptionMode: 'e2ee',
            access: 'owner',
            dataEncryptionKey: ownerEnvelope,
            callerDataEncryptionKey: ownerEnvelope,
            provenanceDataEncryptionKey: null,
            recipients: [
              {
                recipientAccountId: 'acct-bob',
                contentKey: {
                  status: 'available',
                  accountSigningPublicKey: bobBinding.publicKey,
                  contentPublicKey: encodeBase64(bobBinding.contentPublicKey, 'base64'),
                  contentPublicKeySignature: encodeBase64(bobBinding.contentPublicKeySig, 'base64'),
                },
                ...bob?.projection,
                contentPublicKeyFingerprint: bob?.verified.bindingFingerprint ?? computeContentPublicKeyFingerprint(bobBinding.contentPublicKey),
                encryptedDataKey: null,
                recipientContentPublicKeyFingerprint: null,
              },
              {
                recipientAccountId: 'acct-carol',
                contentKey: {
                  status: 'available',
                  accountSigningPublicKey: carolBinding.publicKey,
                  contentPublicKey: encodeBase64(carolBinding.contentPublicKey, 'base64'),
                  contentPublicKeySignature: encodeBase64(carolBinding.contentPublicKeySig, 'base64'),
                },
                contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(carolBinding.contentPublicKey),
                encryptedDataKey: null,
                recipientContentPublicKeyFingerprint: null,
              },
            ],
          });
        }
        if (request.path === '/v1/artifacts/art-e2ee/access/key-envelopes' && request.method === 'POST') {
          expect(progress).toEqual([{ completed: 0, total: 1 }]);
          committed.push(request);
          return Response.json({ appliedRecipientAccountIds: ['acct-bob'], skippedRecipientAccountIds: [] });
        }
        if (request.path === '/v1/artifacts/art-plain/folder' && request.method === 'PUT') {
          return Response.json({
            folder: null,
            prepare: [],
          });
        }
        return undefined;
      },
    });
    const scope = { serverId: served.homes.home!.id, accountId: ownerAccountId };

    await expect(placeArtifactInSharedFolder(scope, 'art-e2ee', 'folder-1')).resolves.toMatchObject({ ok: true });
    const granted = await setArtifactSharedFolderGrant(
      scope,
      'folder-1',
      { principal: { kind: 'account', accountId: 'acct-bob' }, accessLevel: 'view' },
      { openDataKey: vi.fn(async () => dataKey), onProgress: (next: { completed: number; total: number }) => progress.push(next) },
    );

    expect(progress).toEqual([{ completed: 0, total: 1 }, { completed: 1, total: 1 }]);
    expect(granted.ok).toBe(true);
    if (!granted.ok) return;
    expect(granted.value.keyPreparation).toEqual({
      preparedPairs: 1,
      skippedPlain: 0,
      failedArtifactIds: [],
    });
    expect(censusReads).toEqual(['/v1/artifacts/art-e2ee/access/recipients']);
    expect(committed).toHaveLength(1);
    const body = committed[0]!.body as {
      artifactId: string;
      expectedDataEncryptionKey: string;
      recipientKeyEnvelopes: Array<{ recipientAccountId: string; encryptedDataKey: string }>;
    };
    expect(body.artifactId).toBe('art-e2ee');
    expect(body.expectedDataEncryptionKey).toBe(ownerEnvelope);
    // Only acct-bob (returned by server prepare) was sealed — acct-carol was untouched.
    expect(body.recipientKeyEnvelopes.map((r) => r.recipientAccountId)).toEqual(['acct-bob']);
    const envelope = decodeBase64(body.recipientKeyEnvelopes[0]!.encryptedDataKey, 'base64');
    const opened = bob ? openEncryptedDataKeyEnvelopeV1({ envelope, purpose: 'artifact',
      recipient: await createXWingDraft11Recipient(bob.xWingSeed), kem: await loadXWingDraft11() })
      : openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: bobKeys.secretKey });
    expect(opened).toEqual(dataKey);

    // Moving an artifact with empty prepare issues zero extra census or commit requests.
    const moved = await placeArtifactInSharedFolder(scope, 'art-plain', null);
    expect(moved.ok).toBe(true);
    expect(committed).toHaveLength(1);
  });

  it('asks the Home for no placement while the person\'s own record of shares can\'t be read', async () => {
    let placementCalls = 0;
    let encryptionCalls = 0;
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId: ownerAccountId, accountMode: 'e2ee', currentAccount: true }],
      route: (request) => {
        if (request.path === '/v1/artifacts/art-e2ee/folder' && request.method === 'PUT') {
          placementCalls += 1;
          return Response.json({
            folder: {
              id: 'folder-1',
              name: 'Design Specs',
              parentId: null,
              projectKey: null,
              ownerAccountId,
              access: 'owner',
            },
            prepare: [{ artifactId: 'art-e2ee', recipientAccountIds: ['acct-bob'] }],
          });
        }
        if (request.path === '/v1/account/encryption/currentness' && request.method === 'GET') {
          encryptionCalls += 1;
          return Response.json({ error: 'encryption_unavailable' }, { status: 503 });
        }
        return undefined;
      },
    });
    const scope = { serverId: served.homes.home!.id, accountId: ownerAccountId };
    invalidateAccountEncryptionModeCache({ serverId: served.homes.home!.id });

    const placed = await placeArtifactInSharedFolder(scope, 'art-e2ee', 'folder-1');
    expect(encryptionCalls).toBeGreaterThanOrEqual(1);
    expect(placementCalls).toBe(0);
    expect(placed).toMatchObject({ ok: false, code: 'share_record_unavailable' });
  });

  it('refuses to open keys under a mismatched Account scope and records failedArtifactIds instead of opening wrong Account keys', async () => {
    const censusReads: string[] = [];
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId: ownerAccountId, currentAccount: true }],
      route: (request) => {
        if (request.path === '/v1/artifacts/art-e2ee/access/recipients' && request.method === 'GET') {
          censusReads.push(request.path);
          return Response.json({ error: 'unexpected_wrong_account_read' }, { status: 500 });
        }
        return undefined;
      },
    });
    const wrongAccountScope = { serverId: served.homes.home!.id, accountId: 'account-other' };
    const { prepareSharedFolderArtifactKeys } = await import('./apiArtifactSharedFolders');
    const outcome = await prepareSharedFolderArtifactKeys(wrongAccountScope, [
      { artifactId: 'art-e2ee', recipientAccountIds: ['acct-bob'] },
    ], () => () => true);
    expect(censusReads).toEqual([]);
    expect(outcome).toEqual({
      preparedPairs: 0,
      skippedPlain: 0,
      failedArtifactIds: ['art-e2ee'],
      retry: expect.any(Function),
    });
  });

  it('prepares E2EE recipient key envelopes across multiple artifacts concurrently', async () => {
    const homeId = 'srv_artifact_shared_folder_concurrent';
    const bob = await makeSignedAccountResourceRecipient({
      homeId, accountId: 'acct-bob', recoverySecret: new Uint8Array(32).fill(71),
    });
    const bobKeys = nacl.box.keyPair();
    const ownerKeys = nacl.box.keyPair();
    const dataKey = new Uint8Array(32).fill(51);
    const ownerEnvelope = encodeBase64(
      sealEncryptedDataKeyEnvelopeV1({
        suite: 'legacy',
        purpose: 'artifact',
        dataKey,
        recipientPublicKey: ownerKeys.publicKey,
        randomBytes: (length) => new Uint8Array(length).fill(5),
      }),
      'base64',
    );
    const bobBinding = makeClassicalAccountResourceRecipient(bobKeys.publicKey);
    const artifactIds = ['art-1', 'art-2', 'art-3', 'art-4'];
    let inFlightCensus = 0;
    let maxConcurrentCensus = 0;
    const committedArtifacts: string[] = [];

    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId: ownerAccountId, currentAccount: true, serverIdentityId: homeId }],
      route: async (request) => {
        if (request.path === '/v1/artifacts/read') return await namedArtifactHeadersResponse({ body: request.body, dataKey, dataEncryptionKey: ownerEnvelope, ownerAccountId });
        const censusMatch = /^\/v1\/artifacts\/(art-\d+)\/access\/recipients$/u.exec(request.path);
        if (censusMatch && request.method === 'GET') {
          inFlightCensus += 1;
          maxConcurrentCensus = Math.max(maxConcurrentCensus, inFlightCensus);
          await new Promise<void>((resolve) => setTimeout(resolve, 15));
          inFlightCensus -= 1;
          return Response.json({
            artifactId: censusMatch[1],
            ownerAccountId,
            encryptionMode: 'e2ee',
            access: 'owner',
            dataEncryptionKey: ownerEnvelope,
            callerDataEncryptionKey: ownerEnvelope,
            provenanceDataEncryptionKey: null,
            recipients: [
              {
                recipientAccountId: 'acct-bob',
                contentKey: {
                  status: 'available',
                  accountSigningPublicKey: bobBinding.publicKey,
                  contentPublicKey: encodeBase64(bobBinding.contentPublicKey, 'base64'),
                  contentPublicKeySignature: encodeBase64(bobBinding.contentPublicKeySig, 'base64'),
                },
                ...bob?.projection,
                contentPublicKeyFingerprint: bob?.verified.bindingFingerprint ?? computeContentPublicKeyFingerprint(bobBinding.contentPublicKey),
                encryptedDataKey: null,
                recipientContentPublicKeyFingerprint: null,
              },
            ],
          });
        }
        const commitMatch = /^\/v1\/artifacts\/(art-\d+)\/access\/key-envelopes$/u.exec(request.path);
        if (commitMatch && request.method === 'POST') {
          committedArtifacts.push(commitMatch[1]!);
          return Response.json({ appliedRecipientAccountIds: ['acct-bob'], skippedRecipientAccountIds: [] });
        }
        return undefined;
      },
    });
    const scope = { serverId: served.homes.home!.id, accountId: ownerAccountId };
    const { prepareSharedFolderArtifactKeys } = await import('./apiArtifactSharedFolders');
    const outcome = await prepareSharedFolderArtifactKeys(
      scope,
      artifactIds.map((artifactId) => ({ artifactId, recipientAccountIds: ['acct-bob'] })),
      () => () => true,
      { openDataKey: async () => dataKey },
    );
    expect(outcome).toEqual({
      preparedPairs: 4,
      skippedPlain: 0,
      failedArtifactIds: [],
    });
    expect(committedArtifacts.sort()).toEqual(artifactIds);
    expect(maxConcurrentCensus).toBeGreaterThanOrEqual(4);
  });
});
