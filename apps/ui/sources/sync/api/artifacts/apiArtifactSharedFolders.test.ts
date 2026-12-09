import { afterEach, describe, expect, it, vi } from 'vitest';
import nacl from 'tweetnacl';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import {
  openEncryptedDataKeyEnvelopeV1,
  sealEncryptedDataKeyEnvelopeV1,
} from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createSignedAccountContentBinding } from '../../../../../server/sources/testkit/accountEncryption';

import { serveActionHomes, type ServedHomeRequest } from '@/dev/testkit/harness/actionHomesHttpHarness';
import {
  createArtifactSharedFolder,
  listArtifactSharedFolders,
  placeArtifactInSharedFolder,
  previewArtifactSharedFolderPlacement,
  reparentArtifactSharedFolder,
  setArtifactSharedFolderGrant,
} from './apiArtifactSharedFolders';

const ownerAccountId = 'account-owner';
let served: Awaited<ReturnType<typeof serveActionHomes>> | null = null;

afterEach(async () => {
  await served?.dispose();
  served = null;
});

describe('apiArtifactSharedFolders', () => {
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
        if (request.path === '/v1/artifacts/art-1/folder/preview' && request.method === 'POST') {
          return Response.json({
            currentFolderId: 'folder-1',
            accessLost: [{ accountId: 'acct-bob', displayName: 'Bob Rivera' }],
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
    expect(cycle).toEqual({ ok: false, code: 'artifact_folder_cycle' });

    const preview = await previewArtifactSharedFolderPlacement(scope, 'art-1', null);
    expect(preview).toEqual({
      ok: true,
      value: {
        currentFolderId: 'folder-1',
        accessLost: [{ accountId: 'acct-bob', displayName: 'Bob Rivera' }],
      },
    });
  });

  it('seals and commits E2EE key envelopes ONLY for the changed pairs returned by server prepare', async () => {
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

    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId: ownerAccountId, currentAccount: true }],
      route: (request) => {
        if (request.path === '/v1/artifact-folders/folder-1/access/grants' && request.method === 'PUT') {
          return Response.json({
            folder: {
              id: 'folder-1',
              name: 'Design Specs',
              parentId: null,
              projectKey: null,
              ownerAccountId,
              access: 'owner',
            },
            grants: [],
            prepare: [{ artifactId: 'art-e2ee', recipientAccountIds: ['acct-bob'] }],
          });
        }
        if (request.path === '/v1/artifacts/art-e2ee/access/recipients' && request.method === 'GET') {
          censusReads.push(request.path);
          const bobBinding = createSignedAccountContentBinding(bobKeys.publicKey);
          const carolBinding = createSignedAccountContentBinding(carolKeys.publicKey);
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
                contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(bobBinding.contentPublicKey),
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

    const granted = await setArtifactSharedFolderGrant(
      scope,
      'folder-1',
      { principal: { kind: 'account', accountId: 'acct-bob' }, accessLevel: 'view' },
      { openDataKey: vi.fn(async () => dataKey) },
    );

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
    const opened = openEncryptedDataKeyEnvelopeV1({
      envelope: decodeBase64(body.recipientKeyEnvelopes[0]!.encryptedDataKey, 'base64'),
      recipientSecretKeyOrSeed: bobKeys.secretKey,
    });
    expect(opened).toEqual(dataKey);

    // Moving an artifact with empty prepare issues zero extra census or commit requests.
    const moved = await placeArtifactInSharedFolder(scope, 'art-plain', null);
    expect(moved.ok).toBe(true);
    expect(committed).toHaveLength(1);
  });
});
