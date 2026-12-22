import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import nacl from 'tweetnacl';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol';
import { decodeEncryptedDataKeyEnvelopeV1Base64, openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { openSessionOwnerDisplayEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplayEnvelopesV1';
import { openSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';

import { SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE, SESSION_LAUNCH_HEADER_V1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { commitMachineContentRootToCredentials, readStoredCredentialsForServerId,
  writeStoredCredentialsForServerId } from '@/persistence';
import { commitDaemonLaunchSession } from '@/daemon/spawn/commitDaemonLaunchSession';
import { ApiClient } from './api';
import * as sessionKeyOpener from './client/openSessionDataEncryptionKey';
import {
  encodeBase64,
  encrypt,
  libsodiumEncryptForPublicKey,
  libsodiumPublicKeyFromSecretKey,
} from './encryption';

const SESSION_BIRTH_HOME_ID = 'srv_session_birth';

const { mockPost, mockGet, testHome } = vi.hoisted(() => ({ mockPost: vi.fn(), mockGet: vi.fn(),
  testHome: { directory: '', serverId: 'native-home' },
}));


vi.mock('axios', () => ({
  default: {
    defaults: {},
    interceptors: { request: { use: vi.fn() } },
    post: mockPost,
    get: mockGet,
    isAxiosError: () => false,
  },
  isAxiosError: () => false,
}));

vi.mock('@/daemon/identity/store', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/identity/store')>(),
  readInstallationIdentityIfExistsSync: () => ({ version: 1, createdAt: 1, installationId: 'exact-installation' }),
}));

vi.mock('@/configuration', () => ({
  configuration: {
    serverUrl: 'https://api.example.com',
    apiServerUrl: 'https://api.example.com',
    get happyHomeDir() { return testHome.directory; },
    get serversDir() { return testHome.directory; },
    get activeServerId() { return testHome.serverId; },
  },
}));

vi.mock('@/ui/logger', () => ({
  logger: {
    debug: vi.fn(),
  },
}));

describe('ApiClient.getOrCreateSession (dataEncryptionKey)', () => {
  beforeEach(() => {
    vi.spyOn(sessionKeyOpener, 'openServedSessionDataEncryptionKey');
    mockPost.mockReset();
    mockGet.mockReset();
    mockGet.mockResolvedValue({ status: 200, data: {
      mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing', contentKeyFingerprint: 'content', updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'available' },
    } });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      features: {},
      capabilities: {
        serverIdentity: { serverIdentityId: SESSION_BIRTH_HOME_ID },
        accountStoredContentCompatibility: {
          v: 1, minimumProtocolVersion: 2,
          currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
          declarationTransport: 'http-header-and-socket-auth-v1',
        },
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
  });
  afterEach(() => {
    vi.mocked(sessionKeyOpener.openServedSessionDataEncryptionKey).mockRestore();
    vi.unstubAllGlobals();
  });

  it.each([
    { credentialKind: 'dataKey', created: false },
    { credentialKind: 'dataKey', created: true },
    { credentialKind: 'legacy', created: false },
  ] as const)('opens the returned key with $credentialKind credentials when the submitted envelope differs (created: $created)', async ({ credentialKind, created }) => {
    const machineSeed = new Uint8Array(32).fill(11);
    const publicKey = credentialKind === 'legacy'
      ? nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(machineSeed)).publicKey
      : libsodiumPublicKeyFromSecretKey(machineSeed);

    const credential = {
      token: 'token-test',
      encryption: credentialKind === 'legacy' ? { type: 'legacy' as const, secret: machineSeed } : {
        type: 'dataKey' as const,
        publicKey,
        machineKey: machineSeed,
      },
    };

    const api = await ApiClient.create(credential);

    const sessionDataKey = new Uint8Array(32).fill(9);
    const metadata = {
      path: '/tmp',
      host: 'localhost',
      homeDir: '/home/user',
      happyHomeDir: '/home/user/.happy',
      happyLibDir: '/home/user/.happy/lib',
      happyToolsDir: '/home/user/.happy/tools',
    };

    const encryptedMetadata = encodeBase64(encrypt(sessionDataKey, 'dataKey', metadata));
    const boxed = libsodiumEncryptForPublicKey(sessionDataKey, publicKey);
    const dataEncryptionKeyBundle = new Uint8Array(boxed.length + 1);
    dataEncryptionKeyBundle[0] = 0;
    dataEncryptionKeyBundle.set(boxed, 1);

    mockPost.mockResolvedValue({
      data: {
        created,
        session: {
          id: 'session-1',
          projectKey: 'accepted-project',
          seq: 1,
          metadata: encryptedMetadata,
          metadataVersion: 1,
          agentState: null,
          agentStateVersion: 0,
          dataEncryptionKey: encodeBase64(dataEncryptionKeyBundle),
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      },
    });

    const session = await api.getOrCreateSession({
      tag: 'tag-1',
      metadata,
      state: null,
    });

    expect(session).not.toBeNull();
    if (!session || session.encryptionMode !== 'e2ee') {
      throw new Error('Expected an encrypted session response');
    }
    expect(session.encryptionVariant).toBe('dataKey');
    expect(Array.from(session.encryptionKey)).toEqual(Array.from(sessionDataKey));
    expect(session.metadata).toEqual(metadata);
    expect(sessionKeyOpener.openServedSessionDataEncryptionKey).toHaveBeenCalledTimes(1);
    expect(session).toMatchObject({ projectKey: 'accepted-project' });
  });

  it.each(['recovery', 'paired', 'rotated requester', 'non-rotated requester', 'non-rotated requester with current metadata', 'rotated owner with an admitted start'] as const)('creates a pre-ID SELF envelope for an installed %s Machine when Home enables it', async kind => {
    const secret = new Uint8Array(32).fill(17);
    const contentRoot = deriveAccountContentRootV2(secret);
    const publicKey = kind === 'non-rotated requester'
      ? nacl.box.keyPair.fromSecretKey(secret).publicKey
      : kind === 'recovery'
        ? libsodiumPublicKeyFromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret))
        : libsodiumPublicKeyFromSecretKey(secret);
    const usesPredecessorMetadata = kind === 'non-rotated requester';
    const unrotatedRequester = usesPredecessorMetadata || kind === 'non-rotated requester with current metadata';
    const requester = kind === 'rotated requester' || unrotatedRequester;
    const rotatedOwner = kind === 'rotated owner with an admitted start';
    const staleClassicalKey = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(42));
    const accountId = 'synthetic-requester';
    const token = unrotatedRequester ? `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature` : 'token-test';
    const enrollment = unrotatedRequester ? await createFirstAccountPqEnrollmentFromRecoverySecretV1({
      homeId: SESSION_BIRTH_HOME_ID, accountId, recoverySecret: secret, randomBytes: nacl.randomBytes,
    }) : undefined;
    testHome.directory = await mkdtemp(join(tmpdir(), 'happier-session-self-birth-'));
    try {
      let api: ApiClient;
      if (kind === 'paired') {
        await writeStoredCredentialsForServerId(testHome.serverId, { token, encryption: { type: 'dataKey', publicKey, machineKey: secret } });
        const predecessor = await readStoredCredentialsForServerId(testHome.serverId);
        if (!predecessor) throw new Error('Expected installed predecessor credentials');
        api = await ApiClient.create(predecessor);
        expect(await commitMachineContentRootToCredentials(testHome.serverId, predecessor, contentRoot)).toBe(true);
      } else if (kind === 'rotated requester') {
        api = await ApiClient.create({ token, encryption: { type: 'rotatedContent', contentRoot, recoveryLocator: new Uint8Array(32) } });
      } else if (unrotatedRequester) {
        api = await ApiClient.create({ token, encryption: { type: 'dataKey', contentRoot,
          publicKey: usesPredecessorMetadata ? publicKey : staleClassicalKey.publicKey,
          machineKey: usesPredecessorMetadata ? secret : staleClassicalKey.secretKey } });
      } else {
        api = await ApiClient.create({ token, encryption: { type: 'legacy', secret,
          ...(rotatedOwner ? { recoveryLocator: new Uint8Array(32) } : {}) } });
      }
      if (!requester) api.setLocalMachineId('installed-machine');
      mockGet.mockResolvedValue({ status: 200, data: {
        mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing',
        contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey), updatedAt: 1,
        recipientEnvelopeReadiness: { status: 'available' }, pqEnrollmentAvailable: true,
        accountScopedWriteV2At: usesPredecessorMetadata ? null : 1,
        ...(enrollment ? { signedXWingRecipient: enrollment, recipientEd25519Pk: enrollment.binding.ed25519Pk } : {}),
        ...(kind === 'rotated requester' || rotatedOwner ? { rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(
          await deriveAccountXWingDraft11PublicKey(contentRoot)) } : {}),
      } });
      const metadata = {
        path: '/tmp', host: 'localhost', homeDir: '/home/user', happyHomeDir: '/home/user/.happy',
        happyLibDir: '/home/user/.happy/lib', happyToolsDir: '/home/user/.happy/tools',
      };
      if (usesPredecessorMetadata) {
        const mismatched = await ApiClient.create({ token, encryption: { type: 'dataKey', contentRoot,
          publicKey: staleClassicalKey.publicKey, machineKey: staleClassicalKey.secretKey } });
        await expect(mismatched.getOrCreateSession({ tag: 'mismatched-classical-key', metadata, state: null,
          localBirthMachineId: 'installed-machine', creationAuthorization: { token: 'admitted-birth' } }))
          .rejects.toMatchObject({ code: 'account_storage_currentness_unavailable' });
      }
      mockPost.mockImplementationOnce(async (_path: string, body: {
        dataEncryptionKey: string;
        ownerMetadata: unknown;
        displayProjectionV1?: { owner: unknown };
      }, config: { headers: Record<string, string> }) => {
        const material = usesPredecessorMetadata
          ? { type: 'dataKey' as const, machineKey: secret }
          : { type: 'contentRoot' as const, contentRoot };
        expect(openSessionOwnerMetadataEnvelopeV1({ accountMode: 'e2ee', envelope: body.ownerMetadata, material })).toMatchObject({ ok: true });
        expect(openSessionOwnerDisplayEnvelopeV1({ accountMode: 'e2ee', envelope: body.displayProjectionV1?.owner, material })).toMatchObject({ ok: true });
        expect(config.headers[SESSION_LAUNCH_HEADER_V1]).toBe(JSON.stringify({ machineId: 'installed-machine', installationId: 'exact-installation' }));
        const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(body.dataEncryptionKey);
        if (!envelope) throw new Error('Expected canonical Session key envelope');
        expect(envelope[0]).toBe(1);
        const dataKey = openEncryptedDataKeyEnvelopeV1({ envelope, contentRoot, purpose: 'session' });
        if (!dataKey) throw new Error('Expected a Session DEK for the selected writer');
        return { data: { created: true, machineAccessBindingCommittedFor: 'installed-machine', session: {
          id: 'allocated-by-home', seq: 1, metadata: encodeBase64(encrypt(dataKey, 'dataKey', metadata)),
          metadataVersion: 1, agentState: null, agentStateVersion: 0, dataEncryptionKey: body.dataEncryptionKey,
          createdAt: Date.now(), updatedAt: Date.now(),
        } } };
      });
      await expect(api.getOrCreateSession({
        tag: 'self-without-id', metadata, state: null,
        ...(requester || rotatedOwner ? { localBirthMachineId: 'installed-machine', creationAuthorization: { token: 'admitted-birth' } } : {}),
      }))
        .resolves.toMatchObject({ id: 'allocated-by-home', metadata, encryptionVariant: 'dataKey' });
      expect(sessionKeyOpener.openServedSessionDataEncryptionKey).toHaveBeenCalledTimes(0);
    } finally {
      await rm(testHome.directory, { recursive: true, force: true });
      testHome.directory = '';
    }
  });

  it('attaches from the exact opened birth even when the daemon still holds its predecessor credential', async () => {
    const currentSecret = new Uint8Array(32).fill(17);
    const current = { token: 'token-test', encryption: { type: 'legacy' as const, secret: currentSecret } };
    const incumbent = { ...current, encryption: { ...current.encryption, secret: new Uint8Array(32).fill(10) } };
    const api = await ApiClient.create(current);
    mockPost.mockImplementationOnce(async (_path: string, body: {
      sharedMetadata: { ciphertext: string }; ownerMetadata: unknown; agentState: string; dataEncryptionKey: string;
    }) => ({ data: {
      created: true,
      organizationPlacement: { folderId: null, tagIds: [] },
      launchWitness: { v: 1, accountEncryptionMode: 'e2ee', acceptedTeamCredentialBinding: null,
        projectKey: 'admitted-project', pendingExecutionRunIds: [] },
      session: {
        id: 'allocated-by-home', seq: 1, active: false, activeAt: 0, metadata: body.sharedMetadata.ciphertext,
        share: null,
        ownerMetadata: body.ownerMetadata, metadataLayoutVersion: 1, metadataVersion: 1,
        agentState: body.agentState, agentStateVersion: 1, dataEncryptionKey: body.dataEncryptionKey,
        encryptionMode: 'e2ee', createdAt: 1, updatedAt: 1,
      },
    } }));

    await expect(commitDaemonLaunchSession({
      api, credentials: incumbent, accountSettings: {}, directory: '/exact-birth',
      options: { directory: '/exact-birth' },
    })).resolves.toMatchObject({
      ok: true, session: { sessionId: 'allocated-by-home', created: true, attachPayload: {
        encryptionMode: 'e2ee', snapshot: { metadataLayoutVersion: 1, metadataVersion: 1,
          agentState: { controlledByUser: false }, agentStateVersion: 1, projectKey: 'admitted-project' },
      } },
    });
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('preserves birth outcome when the exact Machine is pending (earlier response loss: %s)', async (lostResponse) => {
    const api = await ApiClient.create({ token: 'token-test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(17) } });
    const metadata = {
      path: '/tmp', host: 'localhost', homeDir: '/home/user', happyHomeDir: '/home/user/.happy',
      happyLibDir: '/home/user/.happy/lib', happyToolsDir: '/home/user/.happy/tools',
    };
    if (lostResponse) mockPost.mockRejectedValueOnce(Object.assign(new Error('Response lost'), { code: 'ECONNRESET' }));
    mockPost.mockResolvedValueOnce({ status: 409, data: { error: SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE } });

    await expect(api.getOrCreateSession({ tag: 'pending-installation', metadata, state: null }))
      .rejects.toMatchObject({ code: lostResponse ? 'outcome_unknown' : SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE });
  });

  it.each(['AAECAw==', '', 123])('throws when a present server envelope is unusable (%j), even when Account fallback could decrypt the metadata', async (invalidEnvelope) => {
    const machineSeed = new Uint8Array(32).fill(11);
    const publicKey = libsodiumPublicKeyFromSecretKey(machineSeed);

    const credential = {
      token: 'token-test',
      encryption: {
        type: 'dataKey' as const,
        publicKey,
        machineKey: machineSeed,
      },
    };

    const api = await ApiClient.create(credential);

    const metadata = {
      path: '/tmp',
      host: 'localhost',
      homeDir: '/home/user',
      happyHomeDir: '/home/user/.happy',
      happyLibDir: '/home/user/.happy/lib',
      happyToolsDir: '/home/user/.happy/tools',
    };

    // Response includes a dataEncryptionKey, but it's not a valid box bundle.
    mockPost.mockResolvedValue({
      data: {
        session: {
          id: 'session-1',
          seq: 1,
          metadata: encodeBase64(encrypt(machineSeed, 'dataKey', metadata)),
          metadataVersion: 1,
          agentState: null,
          agentStateVersion: 0,
          dataEncryptionKey: invalidEnvelope,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      },
    });

    await expect(
      api.getOrCreateSession({
        tag: 'tag-1',
        metadata,
        state: null,
      }),
    ).rejects.toThrow(/dataEncryptionKey/i);
  });
});
