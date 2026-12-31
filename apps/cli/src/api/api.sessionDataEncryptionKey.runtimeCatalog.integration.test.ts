import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import nacl from 'tweetnacl';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol';
import { decodeEncryptedDataKeyEnvelopeV1Base64, openEncryptedDataKeyEnvelopeV1, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { SESSION_CREATION_AUTHORIZATION_HEADER_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { ACCOUNT_MODE_DOWNGRADE_UNVERIFIED } from '@happier-dev/protocol/account/encryptionMode';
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
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { getOrCreateSessionByTag } from '@/session/transport/http/sessionCreation';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { ACCOUNT_SCOPED_BLOB_V2_PREFIX } from '@happier-dev/protocol/crypto/accountScopedCipherEnvelope';
import { SessionOwnerMetadataEnvelopeV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { deriveBoxPublicKeyFromSeed, sealBoxBundle } from '@happier-dev/protocol/crypto/boxBundle';
import { ApiClient } from './api';
import * as sessionKeyOpener from './client/openSessionDataEncryptionKey';
import {
  encodeBase64,
  encrypt,
  getRandomBytes,
} from './encryption';

const SESSION_BIRTH_HOME_ID = 'srv_session_birth';

/** A terminal sign-in: the CLI refuses to load an Account-kind bearer from its credential file. */
function terminalToken(accountId: string): string {
  const claims = { sub: accountId, provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } };
  return `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
}

const { mockPost, mockGet, testHome } = vi.hoisted(() => ({ mockPost: vi.fn(), mockGet: vi.fn(),
  testHome: { directory: '', serverId: 'native-home' },
}));


vi.mock('axios', () => ({
  default: {
    defaults: {},
    interceptors: { request: { use: vi.fn() } },
    post: mockPost,
    get: mockGet,
    getUri: (config?: { url?: string }) => config?.url ?? '',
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
    readHomeClientCertificateForUrl: () => undefined,
    organizationPolicy: { status: 'absent' },
    get happyHomeDir() { return testHome.directory; },
    get serversDir() { return testHome.directory; },
    get settingsFile() { return `${testHome.directory}/settings.json`; },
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
    vi.unstubAllEnvs();
  });

  it.each([
    { credentialKind: 'dataKey', created: false },
    { credentialKind: 'dataKey', created: true },
    { credentialKind: 'legacy', created: false },
  ] as const)('opens the returned key with $credentialKind credentials when the submitted envelope differs (created: $created)', async ({ credentialKind, created }) => {
    const machineSeed = new Uint8Array(32).fill(11);
    const publicKey = credentialKind === 'legacy'
      ? nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(machineSeed)).publicKey
      : deriveBoxPublicKeyFromSeed(machineSeed);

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
    const boxed = sealBoxBundle({ plaintext: sessionDataKey, recipientPublicKey: publicKey, randomBytes: getRandomBytes });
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

  it.each(['recovery', 'paired', 'rotated requester', 'non-rotated requester', 'non-rotated requester with current metadata', 'initially enrolled owner with an admitted start', 'rotated owner with an admitted start'] as const)('creates a pre-ID SELF envelope for an installed %s Machine when Home enables it', async kind => {
    const secret = new Uint8Array(32).fill(17);
    const contentRoot = deriveAccountContentRootV2(secret);
    const initiallyEnrolledOwner = kind === 'initially enrolled owner with an admitted start';
    const installedPredecessorKey = deriveAccountMachineKeyFromRecoverySecret(secret);
    const publicKey = kind === 'non-rotated requester'
      ? nacl.box.keyPair.fromSecretKey(secret).publicKey
      : deriveBoxPublicKeyFromSeed(kind === 'recovery' || initiallyEnrolledOwner ? installedPredecessorKey : secret);
    const usesPredecessorMetadata = kind === 'non-rotated requester' || initiallyEnrolledOwner;
    const unrotatedRequester = kind === 'non-rotated requester' || kind === 'non-rotated requester with current metadata';
    const requester = kind === 'rotated requester' || unrotatedRequester;
    const rotatedOwner = kind === 'rotated owner with an admitted start';
    const staleClassicalKey = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(42));
    const accountId = 'synthetic-requester';
    // An unrotated Account's fresh birth needs the enrollment proof its Home returns.
    const hasSignedEnrollment = kind !== 'rotated requester' && !rotatedOwner;
    const token = hasSignedEnrollment ? terminalToken(accountId) : 'token-test';
    const enrollment = hasSignedEnrollment ? await createFirstAccountPqEnrollmentFromRecoverySecretV1({
      homeId: SESSION_BIRTH_HOME_ID, accountId, recoverySecret: secret, randomBytes: nacl.randomBytes,
    }) : undefined;
    testHome.directory = await mkdtemp(join(tmpdir(), 'happier-session-self-birth-'));
    try {
      let api: ApiClient;
      if (initiallyEnrolledOwner) {
        await writeStoredCredentialsForServerId(testHome.serverId, { token, encryption: {
          type: 'dataKey', publicKey, machineKey: installedPredecessorKey, contentRoot,
        } });
        const installed = await readStoredCredentialsForServerId(testHome.serverId);
        if (!installed) throw new Error('Expected installed Account credentials');
        api = await ApiClient.create(installed);
      } else if (kind === 'paired') {
        await writeStoredCredentialsForServerId(testHome.serverId, { token, encryption: { type: 'dataKey', publicKey, machineKey: secret } });
        const predecessor = await readStoredCredentialsForServerId(testHome.serverId);
        if (!predecessor) throw new Error('Expected installed predecessor credentials');
        expect(await commitMachineContentRootToCredentials(testHome.serverId, predecessor, contentRoot)).toBe(true);
        // The computer that received the key only saves it. A fresh daemon starts with it.
        const upgraded = await readStoredCredentialsForServerId(testHome.serverId);
        if (!upgraded) throw new Error('Expected upgraded Machine credentials');
        api = await ApiClient.create(upgraded);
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
      if (kind === 'non-rotated requester') {
        const mismatched = await ApiClient.create({ token, encryption: { type: 'dataKey', contentRoot,
          publicKey: staleClassicalKey.publicKey, machineKey: staleClassicalKey.secretKey } });
        await expect(mismatched.getOrCreateSession({ tag: 'mismatched-classical-key', metadata, state: null,
          localBirthMachineId: 'installed-machine', creationAuthorization: { token: 'admitted-birth' } }))
          .rejects.toMatchObject({ code: 'account_storage_currentness_unavailable' });
      }
      const creationAuthorization = requester || rotatedOwner || initiallyEnrolledOwner ? { token: 'admitted-birth' } : undefined;
      mockPost.mockImplementationOnce(async (_path: string, body: {
        dataEncryptionKey: string;
        ownerMetadata: unknown;
        displayProjectionV1?: { owner: unknown };
      }, config: { headers: Record<string, string> }) => {
        const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(body.dataEncryptionKey);
        if (!envelope) throw new Error('Expected canonical Session key envelope');
        expect(readEncryptedDataKeyEnvelopeV1Tag(envelope), 'fresh Session should offer a SELF envelope').toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
        const material = usesPredecessorMetadata
          ? { type: 'dataKey' as const, machineKey: initiallyEnrolledOwner ? installedPredecessorKey : secret }
          : { type: 'contentRoot' as const, contentRoot };
        expect(openSessionOwnerMetadataEnvelopeV1({ accountMode: 'e2ee', envelope: body.ownerMetadata, material })).toMatchObject({ ok: true });
        expect(openSessionOwnerDisplayEnvelopeV1({ accountMode: 'e2ee', envelope: body.displayProjectionV1?.owner, material })).toMatchObject({ ok: true });
        expect(config.headers[SESSION_CREATION_AUTHORIZATION_HEADER_V1]).toBe(creationAuthorization?.token);
        expect(config.headers[SESSION_LAUNCH_HEADER_V1]).toBe(JSON.stringify({ machineId: 'installed-machine', installationId: 'exact-installation' }));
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
        ...(requester || rotatedOwner ? { localBirthMachineId: 'installed-machine' } : {}),
        ...(creationAuthorization ? { creationAuthorization } : {}),
      }))
        .resolves.toMatchObject({ id: 'allocated-by-home', metadata, encryptionVariant: 'dataKey' });
      expect(sessionKeyOpener.openServedSessionDataEncryptionKey).toHaveBeenCalledTimes(0);
    } finally {
      await rm(testHome.directory, { recursive: true, force: true });
      testHome.directory = '';
    }
  });

  it.each(['stored sign-in', 'scoped credential'] as const)('never uses the installed Account root for another Account\'s signed start (%s)', async kind => {
    const readAccount = async (accountId: string, fill: number) => {
      const secret = new Uint8Array(32).fill(fill);
      const machineKey = deriveAccountMachineKeyFromRecoverySecret(secret);
      const contentRoot = deriveAccountContentRootV2(secret);
      return { contentRoot, machineKey, publicKey: deriveBoxPublicKeyFromSeed(machineKey),
        token: terminalToken(accountId),
        enrollment: await createFirstAccountPqEnrollmentFromRecoverySecretV1({
          homeId: SESSION_BIRTH_HOME_ID, accountId, recoverySecret: secret, randomBytes: nacl.randomBytes,
        }) };
    };
    vi.stubEnv('HAPPIER_API_CREATE_SESSION_RETRY_MAX_ATTEMPTS', '1');
    const installed = await readAccount('installed-account', 17);
    const requester = await readAccount('foreign-requester', 23);
    testHome.directory = await mkdtemp(join(tmpdir(), 'happier-session-foreign-birth-'));
    try {
      // The requester signed in here first, without a root. The installed Account then replaced it and holds one.
      await writeStoredCredentialsForServerId(testHome.serverId, { token: requester.token, encryption: {
        type: 'dataKey', publicKey: requester.publicKey, machineKey: requester.machineKey,
      } });
      const captured = await readStoredCredentialsForServerId(testHome.serverId);
      if (!captured) throw new Error('Expected the requester credentials');
      await writeStoredCredentialsForServerId(testHome.serverId, { token: installed.token, encryption: {
        type: 'dataKey', publicKey: installed.publicKey, machineKey: installed.machineKey, contentRoot: installed.contentRoot,
      } });
      const api = await ApiClient.create(kind === 'stored sign-in' ? captured : { ...captured,
        requesterSessionCredentialScope: { serverId: testHome.serverId, serverHttpBaseUrl: 'https://api.example.com' } });
      api.setLocalMachineId('installed-machine');
      mockGet.mockResolvedValue({ status: 200, data: {
        mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing',
        contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(requester.publicKey), updatedAt: 1,
        recipientEnvelopeReadiness: { status: 'available' }, pqEnrollmentAvailable: true, accountScopedWriteV2At: null,
        signedXWingRecipient: requester.enrollment, recipientEd25519Pk: requester.enrollment.binding.ed25519Pk,
      } });
      const offered: string[] = [];
      mockPost.mockImplementation(async (_path: string, body: { dataEncryptionKey: string }) => {
        offered.push(body.dataEncryptionKey);
        throw new Error('Home refused the birth');
      });
      const birth = api.getOrCreateSession({ tag: 'foreign-start', state: null, creationAuthorization: { token: 'admitted-birth' },
        metadata: { path: '/tmp', host: 'localhost', homeDir: '/home/user', happyHomeDir: '/home/user/.happy',
          happyLibDir: '/home/user/.happy/lib', happyToolsDir: '/home/user/.happy/tools' } });
      if (kind === 'stored sign-in') {
        await expect(birth).rejects.toMatchObject({ code: 'recipient_key_unavailable' });
        expect(offered, 'a refused start must not offer a Session key').toEqual([]);
        return;
      }
      await expect(birth).rejects.toThrow();
      expect(offered).toHaveLength(1);
      const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(offered[0]!);
      if (!envelope) throw new Error('Expected a canonical Session key envelope');
      expect(openEncryptedDataKeyEnvelopeV1({ envelope, contentRoot: installed.contentRoot, purpose: 'session' })).toBeNull();
      expect(readEncryptedDataKeyEnvelopeV1Tag(envelope)).toBe(ENCRYPTED_DATA_KEY_LEGACY_TAG);
    } finally {
      await rm(testHome.directory, { recursive: true, force: true });
      testHome.directory = '';
    }
  });

  it.each([{}, { later: true }])('attaches from the exact opened birth even when the daemon still holds its predecessor credential (a newer Home adds %j)', async (later) => {
    const currentSecret = new Uint8Array(32).fill(17);
    const current = { token: 'token-test', encryption: { type: 'legacy' as const, secret: currentSecret } };
    const incumbent = { ...current, encryption: { ...current.encryption, secret: new Uint8Array(32).fill(10) } };
    const api = await ApiClient.create(current);
    mockPost.mockImplementationOnce(async (_path: string, body: {
      sharedMetadata: { ciphertext: string }; ownerMetadata: unknown; agentState: string; dataEncryptionKey: string;
    }) => ({ data: {
      created: true,
      ...later,
      organizationPlacement: { folderId: null, tagIds: [], ...later },
      launchWitness: { v: 1, accountEncryptionMode: 'e2ee', acceptedTeamCredentialBinding: null,
        projectKey: 'admitted-project', pendingExecutionRunIds: [], ...later },
      session: {
        ...later, manager: { sessionId: 'lead', ...later },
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

  describe('when the Account moves to the current key format while a start prepares its Session', () => {
    const refusal = { error: 'Session metadata privacy upgrade required', code: 'metadata_privacy_upgrade_required' };
    const accountId = 'first-start-account';
    const metadata = {
      path: '/tmp', host: 'localhost', homeDir: '/home/user', happyHomeDir: '/home/user/.happy',
      happyLibDir: '/home/user/.happy/lib', happyToolsDir: '/home/user/.happy/tools',
    };
    type Birth = { tag: string; encryptionMode?: string; dataEncryptionKey: string | null;
      sharedMetadata: { ciphertext: string }; ownerMetadata: Parameters<typeof createSessionRecordFixture>[0]['ownerMetadata'] };

    /** A Home that enrolls the Account after the first preparation read it and before the first create arrives. */
    async function startEnrollingHome(afterEnrollment: 'current' | 'older' | 'plain', acceptCurrent = true, metadataMove?: 'finishes' | 'never finishes') {
      const secret = new Uint8Array(32).fill(17);
      const token = terminalToken(accountId);
      const enrollment = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
        homeId: SESSION_BIRTH_HOME_ID, accountId, recoverySecret: secret, randomBytes: nacl.randomBytes,
      });
      const publicKey = deriveBoxPublicKeyFromSeed(deriveAccountMachineKeyFromRecoverySecret(secret));
      const older = { mode: 'e2ee' as const, version: 1, signingKeyFingerprint: 'signing',
        contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey), updatedAt: 1, settingsVersion: 0,
        accountScopedWriteV2At: null,
        recipientEnvelopeReadiness: { status: 'unavailable' as const, reason: 'encryption_setup_required' as const } };
      const answers = {
        older,
        current: { ...older, version: 2, recipientEnvelopeReadiness: { status: 'available' as const }, pqEnrollmentAvailable: true,
          signedXWingRecipient: enrollment, recipientEd25519Pk: enrollment.binding.ed25519Pk },
        plain: { mode: 'plain' as const, version: 2, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 2,
          recipientEnvelopeReadiness: { status: 'unavailable' as const, reason: 'plain_account' as const } },
      };
      const births: Birth[] = [];
      mockGet.mockImplementation(async () => ({ status: 200, data: births.length === 0 ? older
        : births.length > 1 && metadataMove === 'finishes' ? { ...answers.current, version: 3, accountScopedWriteV2At: 3 } : answers[afterEnrollment] }));
      mockPost.mockImplementation(async (_url: string, body: Birth) => {
        births.push(body);
        if (readKeyFormat(body) !== ENCRYPTED_DATA_KEY_SELF_TAG) return { status: 409, data: refusal };
        if (!acceptCurrent) return { status: 409, data: { error: SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE } };
        if (metadataMove && !hasCurrentMetadata(body)) return { status: 409, data: refusal };
        return { status: 200, data: { created: true, machineAccessBindingCommittedFor: 'installed-machine',
          session: createSessionRecordFixture({ id: 'first-session', share: null, encryptionMode: 'e2ee',
            metadata: body.sharedMetadata.ciphertext, ownerMetadata: body.ownerMetadata,
            metadataLayoutVersion: 1, dataEncryptionKey: body.dataEncryptionKey }) } };
      });
      return { births, older, credentials: { token, encryption: { type: 'legacy' as const, secret } } };
    }
    function hasCurrentMetadata(birth: Birth) {
      const metadata = SessionOwnerMetadataEnvelopeV1Schema.parse(birth.ownerMetadata);
      return metadata.t === 'encrypted' && metadata.c.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX);
    }
    function readKeyFormat(birth: Birth) {
      const envelope = birth.dataEncryptionKey === null ? null : decodeEncryptedDataKeyEnvelopeV1Base64(birth.dataEncryptionKey);
      return envelope && readEncryptedDataKeyEnvelopeV1Tag(envelope);
    }

    beforeEach(async () => {
      resetServerFeaturesClientForTests();
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ features: {}, capabilities: {
        serverIdentity: { serverIdentityId: SESSION_BIRTH_HOME_ID },
        encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'e2ee' },
      } }), { status: 200, headers: { 'content-type': 'application/json' } })));
      testHome.directory = await mkdtemp(join(tmpdir(), 'happier-first-start-'));
      await updateMachineRegistration(current => ({ ...current,
        machineIdByAccountId: { [accountId]: 'installed-machine' } }), testHome.serverId);
    });
    afterEach(async () => {
      resetServerFeaturesClientForTests();
      await rm(testHome.directory, { recursive: true, force: true });
      testHome.directory = '';
    });

    const creators = {
      daemon: async (home: Awaited<ReturnType<typeof startEnrollingHome>>) => {
        const api = await ApiClient.create(home.credentials);
        api.setLocalMachineId('installed-machine');
        return (await api.getOrCreateSession({ tag: 'first-start', metadata, state: null }))?.id;
      },
      tagged: async (home: Awaited<ReturnType<typeof startEnrollingHome>>) => (await getOrCreateSessionByTag({
        credentials: home.credentials, tag: 'first-start', metadata, agentState: null,
        launchMachineId: 'installed-machine', accountEncryptionCurrentness: home.older,
      })).session.id,
    };

    it.each(['daemon', 'tagged'] as const)('starts the Session with the current format under the same tag (%s)', async creator => {
      const home = await startEnrollingHome('current');
      await expect(creators[creator](home)).resolves.toBe('first-session');
      expect(home.births.map(birth => [birth.tag, readKeyFormat(birth)])).toEqual([
        ['first-start', ENCRYPTED_DATA_KEY_LEGACY_TAG], ['first-start', ENCRYPTED_DATA_KEY_SELF_TAG],
      ]);
    });

    it.each([
      { creator: 'daemon', move: 'finishes' }, { creator: 'tagged', move: 'finishes' },
      { creator: 'daemon', move: 'never finishes' }, { creator: 'tagged', move: 'never finishes' },
    ] as const)('prepares its metadata once more when that format changes after the key ($creator, $move)', async ({ creator, move }) => {
      const home = await startEnrollingHome('current', true, move);
      const start = creators[creator](home);
      if (move === 'finishes') await expect(start).resolves.toBe('first-session');
      else await expect(start).rejects.toMatchObject({ code: refusal.code });
      expect(home.births.map(birth => [birth.tag, readKeyFormat(birth), hasCurrentMetadata(birth)])).toEqual([
        ['first-start', ENCRYPTED_DATA_KEY_LEGACY_TAG, false], ['first-start', ENCRYPTED_DATA_KEY_SELF_TAG, false],
        ['first-start', ENCRYPTED_DATA_KEY_SELF_TAG, move === 'finishes'],
      ]);
    });

    it.each(['daemon', 'tagged'] as const)('reports the second refusal unchanged (%s)', async creator => {
      const home = await startEnrollingHome('current', false);
      await expect(creators[creator](home)).rejects.toMatchObject({ code: SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE });
      expect(home.births).toHaveLength(2);
    });

    it.each([
      { creator: 'daemon', answer: 'older' }, { creator: 'tagged', answer: 'older' },
      { creator: 'daemon', answer: 'plain' }, { creator: 'tagged', answer: 'plain' },
    ] as const)('sends nothing more when the Home then names no newer format ($creator, $answer)', async ({ creator, answer }) => {
      const home = await startEnrollingHome(answer);
      const code = answer === 'plain' ? ACCOUNT_MODE_DOWNGRADE_UNVERIFIED : refusal.code;
      await expect(creators[creator](home)).rejects.toMatchObject({ code });
      expect(home.births.map(readKeyFormat)).toEqual([ENCRYPTED_DATA_KEY_LEGACY_TAG]);
    });
  });

  it.each(['AAECAw==', '', 123])('throws when a present server envelope is unusable (%j), even when Account fallback could decrypt the metadata', async (invalidEnvelope) => {
    const machineSeed = new Uint8Array(32).fill(11);
    const publicKey = deriveBoxPublicKeyFromSeed(machineSeed);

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
