import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import tweetnacl from 'tweetnacl';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { sealAccountEncryptionOffStatementV1 } from '@happier-dev/protocol/account/encryptionOffStatementV1';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createRequesterAccountKeyProofV1 } from '@happier-dev/protocol/crypto/accountKeyProofV1';
import {
  createAccountEncryptionMigrationContinuationV1, createAccountEncryptionMigrateRequestBindingDigestV1,
  type AccountEncryptionMigrateUnsignedRequest,
} from '@happier-dev/protocol/account/encryptionMigrate';
import {
  ACCOUNT_RECOVERY_ROTATION_PATH_V1, AccountRecoveryRotationResponseV1Schema, computeAccountRecoveryHistoryDigestV1,
  createAccountRecoveryRotationContinuationV1, createAccountRecoveryRotationPossessionSigningInputV1, type AccountRecoveryRotationFactsV1,
} from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { createKeyChallengeProofSigningInputV3 } from '@happier-dev/protocol/auth/keyChallenge';
import { sealAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import type { AccountPqCurrentBindingProof } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { issueKeyChallengeV2 } from '../../../../server/sources/app/auth/keyChallengeV2';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '../../../../server/sources/testkit/accountEncryption';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { featuresRoutes } from '../../../../server/sources/app/api/routes/features/featuresRoutes';
import { registerAccountEncryptionRoutes } from '../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountEncryptionMigrateRoutes } from '../../../../server/sources/app/api/routes/account/registerAccountEncryptionMigrateRoutes';
import { registerProjectAccountRowRoutes } from '../../../../server/sources/app/api/routes/projects/registerProjectAccountRowRoutes';
import { applyAccountEncryptionTransitionInTx, deriveAccountEncryptionMigrationKeyFingerprints } from '../../../../server/sources/app/encryption/accountEncryptionTransition';
import { auth } from '../../../../server/sources/app/auth/auth';
import { machinesRoutes } from '../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { applyMachineReplacement } from '../../../../server/sources/app/machines/applyMachineReplacement';
import { getOrCreateServerIdentityId } from '../../../../server/sources/app/serverIdentity/serverIdentity';
import { db } from '../../../../server/sources/storage/db';
import { inTx } from '../../../../server/sources/storage/inTx';

// The Home is real: HTTP, sign-in, conversion and SQLite. The computer's stored sign-in and its readers are real too.
// Only the App's request is written here, with the statement function the App itself uses.
const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_API_TOKEN', 'HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE', 'NO_PROXY']);
const REFUSED = { code: 'account_mode_downgrade_unverified', canTryAgain: false };
const empty = { action: 'assert_empty' as const };

describe('turning encryption off reaches the person\'s own computers', () => {
  let database: LightSqliteHarness;
  let app: ReturnType<typeof createAuthenticatedTestApp>;
  let serverUrl: string;
  let homeId: string;
  beforeAll(async () => {
    database = await createLightSqliteHarness({ tempDirPrefix: 'encryption-off-', initAuth: true, initEncrypt: true,
      env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1',
        HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1', HAPPIER_PUBLIC_SERVER_URL: 'https://switch-key.example.test' } });
    app = createAuthenticatedTestApp({ authentication: 'real' });
    featuresRoutes(app);
    machinesRoutes(app);
    registerAccountEncryptionRoutes(app);
    registerAccountEncryptionMigrateRoutes(app);
    registerProjectAccountRowRoutes(app);
    await app.listen({ host: '127.0.0.1', port: 0 });
    serverUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    homeId = await getOrCreateServerIdentityId();
  }, 120_000);
  afterAll(async () => { await app?.close(); await database?.close(); });
  afterEach(() => { env.restore(); vi.resetModules(); });

  /** `paired02`: 0.2 connected this computer, so it holds the content key and never the Account secret. */
  async function withComputer(run: (computer: Awaited<ReturnType<typeof open>>) => Promise<void>, paired02 = false): Promise<void> {
    await withTempDir('encryption-off-', async home => {
      env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: serverUrl, HAPPIER_API_TOKEN: undefined, HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: undefined });
      vi.resetModules();
      await run(await open(paired02));
    });
  }

  async function open(paired02: boolean) {
    const secret = new Uint8Array(randomBytes(32));
    const content = tweetnacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret));
    const signing = deriveEd25519KeyPair(secret);
    const account = await db.account.create({ data: { ...createSignedAccountContentBinding(content.publicKey, signing),
      publicKey: Buffer.from(signing.publicKey).toString('hex').toUpperCase(), encryptionMode: 'e2ee' } });
    const extras = { session: `computer-${account.id}` };
    const token = await auth.createToken(account.id, extras, { signIn: 'new', kind: 'terminal', authority: 'account_automation' });
    const appToken = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
    const persistence = await import('@/persistence');
    const { configuration } = await import('@/configuration');
    const { fetchAccountEncryptionCurrentnessFromServer } = await import('./accountEncryptionCurrentness');
    const { readAccountEncryptionModeOnce } = await import('./accountEncryptionMode');
    const { readOwnSignInForEncryptedRequest } = await import('./accountModeAdmission');
    const { attachOwnMachineAccountKeys } = await import('@/daemon/sessionEncryption/ownMachineAccountKeys');
    const { resolveAccountProofKeys } = await import('@/auth/accountProofKeys');
    const serverId = configuration.activeServerId;
    await (paired02 ? persistence.writeCredentialsDataKey({ token, publicKey: content.publicKey, machineKey: content.secretKey })
      : persistence.writeCredentialsLegacy({ token, secret }));
    await persistence.saveHttpHomeIdentityId({ serverId, serverUrl, homeServerIdentityId: homeId });
    const pairedAtMs = Date.now();
    // What a running daemon holds: the sign-in it started with.
    let started = (await persistence.readStoredCredentialsForServerId(serverId))!;
    const restart = async () => { started = (await persistence.readStoredCredentialsForServerId(serverId))!; };
    const custody = async () => persistence.readAccountE2eeCustody((await persistence.readStoredCredentialCustodyForServerId(serverId))!);
    const readHome = async () => (await fetchAccountEncryptionCurrentnessFromServer({ token: started.token, credentials: started, serverBaseUrl: serverUrl })).mode;
    /** The person's App turned encryption off so many milliseconds after this computer was paired. */
    const statement = (afterPairingMs: number, changed: Partial<{ accountId: string; homeId: string; secret: Uint8Array }> = {}) =>
      sealAccountEncryptionOffStatementV1({
        accountId: changed.accountId ?? account.id, homeId: changed.homeId ?? homeId, offAtMs: pairedAtMs + afterPairingMs,
        material: { type: 'legacy', secret: changed.secret ?? secret }, randomBytes: length => new Uint8Array(randomBytes(length)),
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      });
    const request = async (path: string, method: 'GET' | 'POST', payload: object | undefined, credential = appToken) => {
      const response = await fetch(new URL(path, serverUrl), {
        method, headers: { 'content-type': 'application/json', Authorization: `Bearer ${credential}` },
        ...(payload ? { body: JSON.stringify(payload) } : {}),
      });
      const body: unknown = await response.json();
      expect(response.status, JSON.stringify(body)).toBe(200);
      return body;
    };
    const connect = async (machineId: string) => {
      const { ApiClient } = await import('@/api/api');
      const api = await ApiClient.create(started);
      const machine = await api.getMachine(machineId);
      if (!machine) throw new Error('Registered computer is missing');
      const client = await api.machineSyncClient(machine);
      return {
        check: async (host: string) => {
          await client['lifecycleDependencies'].loadMachine?.();
          expect(await client['refreshMachineFromServer']()).toBeUndefined();
          expect(client.getMachineMetadataSnapshot()).toMatchObject({ status: 'ready', metadata: { host } });
        },
        close: () => client.shutdown(),
      };
    };
    let currentSecret = secret;
    let appCredential = appToken;
    let recipient: AccountPqCurrentBindingProof;
    let lastOffAtMs = 0;
    const currentStatement = async () => {
      const { accountScopedWriteV2At } = await db.account.findUniqueOrThrow({ where: { id: account.id } });
      const contentRoot = deriveAccountContentRootV2(currentSecret);
      const material = currentSecret === secret ? { type: 'legacy' as const, secret, contentRoot }
        : { type: 'contentRoot' as const, contentRoot };
      lastOffAtMs = Math.max(Date.now() + 1_000, lastOffAtMs + 2);
      return sealAccountEncryptionOffStatementV1({
        accountId: account.id, homeId, offAtMs: lastOffAtMs, material, randomBytes,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null }),
      });
    };
    const enroll = async () => { recipient = await enrollE2eeFixtureAccount(account.id, secret); };
    const rotate = async (machineId: string) => {
      const ready = AccountRecoveryRotationResponseV1Schema.parse(await request(ACCOUNT_RECOVERY_ROTATION_PATH_V1, 'POST', { operation: 'read' }));
      if (ready.status !== 'ready') throw new Error(`Recovery rotation preparation: ${ready.status}`);
      currentSecret = randomBytes(32);
      const seed = deriveAccountSigningSeedV2(currentSecret);
      const wire = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
      const history = sealAccountRecoveryHistoryV1({
        scope: { homeId, accountId: account.id, locator: signing.publicKey },
        recoverySecret: currentSecret, legacyContentKey: content.secretKey, legacySecretboxKey: secret,
        predecessorContentRoots: [deriveAccountContentRootV2(secret)], randomBytes,
      });
      const binding: AccountRecoveryRotationFactsV1 = {
        v: 2, homeId, accountId: account.id, ed25519Pk: ready.locator,
        mlDsa65Pk: wire(await deriveAccountMlDsa65PublicKey(seed)),
        xWingDraft11Pk: wire(await deriveAccountXWingDraft11PublicKey(deriveAccountContentRootV2(currentSecret))),
        previousBindingDigest: ready.bindingDigest, historyDigest: computeAccountRecoveryHistoryDigestV1(history),
        expectedPasswordRevision: null, passwordEnvelopeDigest: null,
      };
      const issued = AccountRecoveryRotationResponseV1Schema.parse(await request(
        ACCOUNT_RECOVERY_ROTATION_PATH_V1, 'POST', { operation: 'challenge', facts: binding },
      ));
      if (issued.status !== 'challenge') throw new Error(`Recovery rotation challenge: ${issued.status}`);
      const operation = createAccountRecoveryRotationContinuationV1(binding);
      const proof = createKeyChallengeProofSigningInputV3({
        proofSuite: 'ml-dsa-65', purpose: operation.kind, credentialKind: 'account', locator: signing.publicKey,
        challenge: { ...issued.challenge, expectedAccountId: account.id }, continuation: operation.digest,
      });
      const possessionSignature = wire(await signAccountMlDsa65(createAccountRecoveryRotationPossessionSigningInputV1(binding), seed, randomBytes));
      // The CLI's fresh module graph also serves Home's lazy rotation imports.
      const storage = await import('../../../../server/sources/storage/prisma');
      await storage.initDbSqlite();
      try {
        expect(await request(ACCOUNT_RECOVERY_ROTATION_PATH_V1, 'POST', {
          operation: 'commit', binding, possessionSignature, challengeId: issued.challenge.challengeId,
          historyCapsule: wire(history), passwordEnvelope: null,
          signature: wire(await signAccountMlDsa65(proof, deriveAccountSigningSeedV2(secret), randomBytes)),
        })).toMatchObject({ status: 'rotated' });
      } finally {
        await storage.shutdownDbClient();
      }
      recipient = { binding, possessionSignature };

      // Rotation revokes every sign-in. The incident already had a new terminal sign-in
      // before enabling encryption. Preserve the installation and model that sign-in here.
      appCredential = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
      const terminal = await auth.createToken(account.id, extras, { signIn: 'new', kind: 'terminal', authority: 'account_automation' });
      const { readCurrentMachineInstallation } = await import('@/daemon/identity/currentMachineInstallation');
      const { signOwnInstallationBinding } = await import('@/daemon/machineIdentity/pairedInstallationBinding');
      const { registerMachineWithAuthenticatedHomeRuntime } = await import('@/ui/auth');
      const { upgradeOwnMachineContentRoot } = await import('@/daemon/identity/upgradeMachineContentRoot');
      const installation = await readCurrentMachineInstallation();
      if (!installation || installation.machineId !== machineId) throw new Error('Registered computer is missing');
      const encryption = {
        type: 'rotatedContent' as const, contentRoot: deriveAccountContentRootV2(currentSecret), recoveryLocator: signing.publicKey,
        legacyContentKey: content.secretKey,
      };
      expect(await signOwnInstallationBinding({ installation: installation.identity, machineId, token: terminal,
        homeServerIdentityId: homeId, recoverySecret: currentSecret })).toBe(true);
      await expect(registerMachineWithAuthenticatedHomeRuntime({
        credentials: { token: terminal, encryption }, runtimeOrigin: serverUrl,
        rePair: { serverId, accountId: account.id, machineId, installation: installation.identity },
      })).resolves.toMatchObject({ machineId });
      await persistence.writeRotatedTerminalCredentials(terminal, encryption);
      await restart();
      expect(await upgradeOwnMachineContentRoot({ installation, credentials: started, homeId, serverId,
        serverHttpBaseUrl: serverUrl, signal: new AbortController().signal,
        recovery: { secret: currentSecret, locator: signing.publicKey },
      })).toBe(true);
    };
    const enableForComputer = async (machineId: string) => {
      const { createMachineContentCodec } = await import('@/api/machine/machineStoredContent');
      const source = await db.account.findUniqueOrThrow({ where: { id: account.id } });
      const machine = await db.machine.findUniqueOrThrow({ where: { id: machineId } });
      const keys = deriveAccountEncryptionMigrationKeyFingerprints(source);
      const dataKey = randomBytes(32);
      const projected = projectVerifiedOtherResourceRecipientV1(recipient.binding);
      const sealed = await sealAccountRecipientDataKey({ purpose: 'machine', dataKey, randomBytes, recipient: { kind: 'other', recipient: projected } });
      const codec = createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: dataKey, encryptionVariant: 'dataKey' });
      const { initialMachineMetadata } = await import('@/daemon/machine/metadata');
      const unsigned: AccountEncryptionMigrateUnsignedRequest = {
        toMode: 'e2ee', expectedAccountVersion: source.seq, expectedSigningKeyFingerprint: keys.signingKeyFingerprint,
        expectedContentKeyFingerprint: keys.contentKeyFingerprint, expectedSettingsVersion: source.settingsVersion,
        settingsContent: null, connectedServices: empty, automations: empty, todos: empty, artifacts: empty, sessions: empty,
        reviewComments: empty, sessionOrganization: empty, pets: empty,
        machines: { action: 'migrate', items: [{
          machineId, expectedMetadataVersion: machine.metadataVersion, expectedDaemonStateVersion: machine.daemonStateVersion,
          expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
          metadata: codec.encodeStored({ ...initialMachineMetadata, host: 'converted' }), daemonState: null,
          dataEncryptionKey: sealed.encryptedDataKey, contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(projected.publicKey),
        }] },
        targetAccountRecipient: recipient,
        keyProof: {
          v: 1, publicKey: Buffer.from(signing.publicKey).toString('base64'),
          contentPublicKey: Buffer.from(source.contentPublicKey!).toString('base64'),
          contentPublicKeySig: Buffer.from(source.contentPublicKeySig!).toString('base64'),
        },
      };
      const continuation = createAccountEncryptionMigrationContinuationV1(createAccountEncryptionMigrateRequestBindingDigestV1({
        request: unsigned, accountId: account.id, sourceMode: 'plain',
      }));
      const challenge = await issueKeyChallengeV2({ purpose: 'account', expectedAccountId: account.id, continuation, env: process.env });
      if (!challenge || !unsigned.keyProof) throw new Error('Missing conversion challenge');
      const input = createKeyChallengeProofSigningInputV3({
        proofSuite: 'ml-dsa-65', purpose: continuation.kind, credentialKind: 'account', locator: signing.publicKey,
        challenge: { ...challenge, expectedAccountId: account.id }, continuation: continuation.digest,
      });
      await request('/v1/account/encryption/migrate', 'POST', {
        ...unsigned, keyProof: { ...unsigned.keyProof, proofSuite: 'ml-dsa-65', challengeId: challenge.challengeId,
          signature: Buffer.from(await signAccountMlDsa65(input, deriveAccountSigningSeedV2(currentSecret), randomBytes)).toString('base64') },
      }, appCredential);
      return async () => {
        const updated = await db.machine.findUniqueOrThrow({ where: { id: machineId } });
        expect(Buffer.from(updated.dataEncryptionKey!).toString('base64')).not.toBe(sealed.encryptedDataKey);
        expect((await persistence.readStoredCredentialsForServerId(serverId))?.token === started.token).toBe(true);
      };
    };
    return {
      enroll, rotate, connect, enableForComputer, currentStatement,
      /** A second saved entry whose Home names itself the same. */
      saveSecondEntry: async () => {
        const { setServerProfileEndpointsById } = await import('@/server/serverProfiles');
        const other = 'https://second-entry.example.test';
        await setServerProfileEndpointsById({ id: serverId, serverUrl, webappUrl: serverUrl, use: true });
        await setServerProfileEndpointsById({ id: 'second-entry', serverUrl: other, webappUrl: other });
        await persistence.saveHttpHomeIdentityId({ serverId, serverUrl, homeServerIdentityId: homeId });
        await persistence.saveHttpHomeIdentityId({ serverId: 'second-entry', serverUrl: other, homeServerIdentityId: homeId });
      },
      accountId: account.id, custody, readHome, restart, statement,
      register: async (pairedMode?: 'plain' | 'e2ee', approvedPairing?: true) => {
        const { registerMachineWithAuthenticatedHomeRuntime } = await import('@/ui/auth');
        const credentials = pairedMode ? {
          token: await auth.createToken(account.id, extras, { signIn: 'new', kind: 'terminal', authority: 'account_automation' }),
          encryption: pairedMode === 'e2ee' ? { type: 'legacy' as const, secret } : null,
        } : started;
        return await registerMachineWithAuthenticatedHomeRuntime({ credentials, approvedPairing, runtimeOrigin: serverUrl });
      },
      bootForNewSession: async () => {
        const { prepareDaemonBootstrapContext } = await import('@/daemon/startup/prepareDaemonBootstrapContext');
        const { createSessionBirthProjectLookup } = await import('@/workspaces/resolveSessionProjectKey');
        const lock = await persistence.acquireDaemonLock();
        if (!lock) throw new Error('The previous daemon still has the lock');
        try {
          const home = configuration.happyHomeDir;
          const bootstrap = await prepareDaemonBootstrapContext({
            daemonLockHandle: lock,
            initialMachineMetadata: { host: 'fixture', platform: 'linux', happyCliVersion: '0.0.0',
              homeDir: home, happyHomeDir: home, happyLibDir: home },
          });
          await bootstrap.approvalRecovery;
          const initialCustody = persistence.readAccountE2eeCustody(bootstrap.credentials);
          const birth = createSessionBirthProjectLookup({ credentials: bootstrap.credentials, machineId: bootstrap.machineId });
          return { initialCustody, association: await birth.readAssociation(home) };
        } finally {
          await persistence.releaseDaemonLock(lock);
        }
      },
      confirmByHand: async () => persistence.writeAccountE2eeCustodyForServerId(serverId, token, 'historical'),
      saved: async () => (await persistence.readStoredCredentialCustodyForServerId(serverId))!.encryption,
      /** The person's App asks this computer for something, as a message to an open Session does. */
      answerOwnRequest: async () => {
        const request = { requestId: 'message', input: { text: 'next' } };
        const proof = createRequesterAccountKeyProofV1(request, resolveAccountProofKeys({ token: appToken, encryption: { type: 'legacy', secret } }));
        const installed = await readOwnSignInForEncryptedRequest(started, serverUrl);
        return (await attachOwnMachineAccountKeys({ requester: { token: appToken, encryption: null }, requesterAccountId: account.id,
          installed, evidence: { kind: 'request', proven: { request, proof } } })).encryption;
      },
      /** The other reader of the mode: its route carries no statement. */
      readMode: async () => await readAccountEncryptionModeOnce({
        credentials: started, scope: { token, serverBaseUrl: serverUrl },
        request: async () => {
          const response = await fetch(`${serverUrl}/v1/account/encryption`, { headers: { Authorization: `Bearer ${token}` } });
          return { status: response.status, data: await response.json() };
        },
      }),
      turnOff: async (encryptionOffStatement?: string) => {
        const source = await db.account.findUniqueOrThrow({ where: { id: account.id } });
        const keys = deriveAccountEncryptionMigrationKeyFingerprints(source);
        const { initialMachineMetadata } = await import('@/daemon/machine/metadata');
        const liveMachines = await db.machine.findMany({ where: { accountId: account.id, revokedAt: null, replacedByMachineId: null } });
        const machines = liveMachines.length === 0 ? empty : { action: 'migrate', items: liveMachines.map(machine => ({
          machineId: machine.id,
          expectedMetadataVersion: machine.metadataVersion,
          expectedDaemonStateVersion: machine.daemonStateVersion,
          expectedDataEncryptionKey: machine.dataEncryptionKey ? Buffer.from(machine.dataEncryptionKey).toString('base64') : null,
          metadata: encodePlainMachineStoredContent({ ...initialMachineMetadata, host: machine.id }),
          daemonState: null,
          dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
          contentPublicKeyFingerprint: null,
        })) };
        const response = await fetch(`${serverUrl}/v1/account/encryption/migrate`, {
          method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${appCredential}` },
          body: JSON.stringify({
            toMode: 'plain', expectedAccountVersion: source.seq, expectedSigningKeyFingerprint: keys.signingKeyFingerprint,
            expectedContentKeyFingerprint: keys.contentKeyFingerprint, expectedSettingsVersion: source.settingsVersion,
            settingsContent: source.settings === null ? null : { t: 'plain', v: {} },
            connectedServices: empty, automations: empty, machines, todos: empty, artifacts: empty, sessions: empty,
            reviewComments: empty, sessionOrganization: empty, pets: empty,
            ...(encryptionOffStatement === undefined ? {} : { encryptionOffStatement }),
          }),
        });
        expect(response.status, await response.text()).toBe(200);
      },
      turnOn: async () => {
        const { seq } = await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } });
        await inTx(tx => applyAccountEncryptionTransitionInTx(tx, { accountId: account.id, expectedVersion: seq, toMode: 'e2ee', contentKey: { kind: 'preserve' } }));
      },
      /** A dishonest Home: it says Plain by itself and shows whatever statement it still has. */
      claimPlain: async (encryptionOffStatement: string | null) => {
        await db.account.update({ where: { id: account.id }, data: { encryptionMode: 'plain', seq: { increment: 1 }, encryptionOffStatement } });
      },
    };
  }

  it.each(['ordinary enable', 'enable again after recovery rotation'] as const)(
    'opens converted Machine content using its existing sign-in (%s)',
    async (journey) => await withComputer(async computer => {
      await computer.enroll();
      const { machineId } = await computer.register();
      if (journey !== 'ordinary enable') {
        // Home only allows recovery rotation while encryption is on.
        await computer.rotate(machineId);
        await computer.turnOff(await computer.currentStatement());
        expect(await computer.readHome()).toBe('plain');
        await computer.restart();
      }
      const running = await computer.connect(machineId);
      try {
        if (journey === 'ordinary enable') await computer.turnOff(await computer.currentStatement());
        await running.check(machineId);
        const verifyReplacement = await computer.enableForComputer(machineId);
        await running.check('converted');
        await verifyReplacement();
        if (journey === 'ordinary enable') {
          await computer.turnOff(await computer.currentStatement());
          await running.check(machineId);
          const verifySecondReplacement = await computer.enableForComputer(machineId);
          await running.check('converted');
          await verifySecondReplacement();
        }
      } finally {
        await running.close();
      }
    }),
  );

  it('keeps the same Machine when an offline computer signs in after the App turned encryption off', async () => {
    await withComputer(async computer => {
      const previous = await computer.register();
      await computer.turnOff(computer.statement(1_000));
      await expect(computer.register('plain', true)).resolves.toEqual(previous);
    });
  });

  it.each(['same mode', 'turned off', 'turned on'] as const)(
    'registers a replaced computer afresh after approved sign-in (%s)',
    async change => await withComputer(async computer => {
      if (change === 'turned on') await computer.turnOff(computer.statement(1_000));
      const { machineId } = await computer.register(change === 'turned on' ? 'plain' : undefined);
      const original = await db.machine.findUniqueOrThrow({ where: { id: machineId } });
      const successor = await db.machine.create({ data: {
        id: `successor-${machineId}`, accountId: computer.accountId, metadata: original.metadata,
        dataEncryptionKey: original.dataEncryptionKey, contentPublicKeyFingerprint: original.contentPublicKeyFingerprint,
      } });
      await inTx(tx => applyMachineReplacement({
        tx, accountId: computer.accountId, oldMachineId: original.id, replacementMachineId: successor.id,
        source: 'manual', reason: 'replacement', actorUserId: computer.accountId, confirmActiveOldMachine: true,
      }));
      if (change === 'turned off') await computer.turnOff(computer.statement(1_000));
      if (change === 'turned on') await computer.turnOn();
      const retired = await db.machine.findUniqueOrThrow({ where: { id: machineId } });
      const replacement = await db.machine.findUniqueOrThrow({ where: { id: successor.id } });
      const mode = change === 'turned off' ? 'plain' : 'e2ee';

      await expect(computer.register()).rejects.toMatchObject({ name: 'MachineReplacedError', machineId });
      const connected = await computer.register(mode, true);
      expect(connected.machineId).not.toBe(machineId);
      expect(connected.machineId).not.toBe(successor.id);
      expect(await db.machine.findUniqueOrThrow({ where: { id: connected.machineId } }))
        .toMatchObject({ accountId: computer.accountId, replacedByMachineId: null });
      expect(await db.machine.findUniqueOrThrow({ where: { id: machineId } })).toEqual(retired);
      expect(await db.machine.findUniqueOrThrow({ where: { id: successor.id } })).toEqual(replacement);
    }),
  );

  it('boots after the App turned encryption off and on while the computer was stopped', async () => {
    await withComputer(async computer => {
      await computer.turnOff(computer.statement(1_000));
      expect(await computer.custody()).toBe('active');
      expect(await computer.bootForNewSession()).toEqual({ initialCustody: 'historical', association: { kind: 'none' } });
      await computer.turnOn();
      expect(await computer.custody()).toBe('historical');
      expect(await computer.bootForNewSession()).toEqual({ initialCustody: 'active', association: { kind: 'none' } });
    });
  });

  it('goes on by itself after the App turned encryption off, also with the sign-in a running daemon started with', async () => {
    await withComputer(async computer => {
      expect(await computer.readHome()).toBe('e2ee');
      await computer.turnOff(computer.statement(1_000));
      // The mode route alone is enough to notice it.
      await expect(computer.readMode()).resolves.toEqual({ kind: 'resolved', mode: 'plain' });
      expect(await computer.custody()).toBe('historical');
      // Every later read shows the same statement to the same running process.
      await expect(computer.readHome()).resolves.toBe('plain');
      await expect(computer.readHome()).resolves.toBe('plain');
    });
  });

  /** The same Home behind a certificate, as at an https address. */
  async function atHttps(run: () => Promise<void>): Promise<void> {
    const plainUrl = serverUrl;
    const certificate = await createEphemeralTlsServerFixture();
    const trusted = getCACertificates('default');
    const home = createServer({ key: await readFile(certificate.privateKeyPath), cert: await readFile(certificate.leafCertificatePath) },
      (request, response) => { app.server.emit('request', request, response); });
    try {
      await new Promise<void>(resolve => { home.listen(0, '127.0.0.1', resolve); });
      setDefaultCACertificates([...trusted, await readFile(certificate.caCertificatePath, 'utf8')]);
      env.patch({ NO_PROXY: '127.0.0.1' });
      serverUrl = `https://127.0.0.1:${(home.address() as AddressInfo).port}`;
      await run();
    } finally {
      serverUrl = plainUrl;
      setDefaultCACertificates(trusted);
      home.closeAllConnections();
      await new Promise<void>(resolve => { home.close(() => resolve()); });
      await certificate.cleanup();
    }
  }

  it.each(['http', 'https'] as const)('follows the statement at an %s Home that publishes no connection record, also beside a second entry for it', async scheme => {
    const follow = async () => {
      for (const second of [false, true]) await withComputer(async computer => {
        if (second) await computer.saveSecondEntry();
        await computer.claimPlain(computer.statement(1_000, { homeId: 'another-home' }));
        await expect(computer.readHome()).rejects.toMatchObject(REFUSED);
        await computer.claimPlain(computer.statement(1_000));
        await expect(computer.readHome(), second ? 'two entries' : 'one entry').resolves.toBe('plain');
        expect(await computer.custody()).toBe('historical');
      });
    };
    await (scheme === 'https' ? atHttps(follow) : follow());
  });

  it('goes on by itself on a computer 0.2 connected, when a newer App turned encryption off', async () => {
    await withComputer(async computer => {
      const keys = await computer.saved();
      expect(keys).toMatchObject({ type: 'dataKey' });
      await computer.turnOff(computer.statement(1_000));
      await expect(computer.readHome()).resolves.toBe('plain');
      expect(await computer.custody()).toBe('historical');
      expect(await computer.saved(), 'its key stays for older history').toEqual(keys);
    }, true);
  });

  it('shows the statement to a signed-in device only, never to an API token', async () => {
    await withComputer(async computer => {
      const sealed = computer.statement(1_000);
      await computer.turnOff(sealed);
      const byHeader = createAuthenticatedTestApp();
      registerAccountEncryptionRoutes(byHeader);
      await byHeader.ready();
      try {
        const read = async (kind: string, path = '/v1/account/encryption/currentness') => (await byHeader.inject({ method: 'GET', url: path,
          headers: { 'x-test-user-id': computer.accountId, 'x-test-auth-token-kind': kind } })).json();
        expect(await read('terminal')).toMatchObject({ mode: 'plain', encryptionOffStatement: sealed });
        const token = await read('api_token');
        expect(token).toMatchObject({ mode: 'plain' });
        expect(token).not.toHaveProperty('encryptionOffStatement');
        expect(await read('terminal', '/v1/account/encryption')).not.toHaveProperty('encryptionOffStatement');
      } finally { await byHeader.close(); }
    });
  });

  it('keeps the first statement confirmed by an own sign-in while the Account is Plain', async () => {
    await withComputer(async computer => {
      const first = computer.statement(1_000);
      const second = computer.statement(2_000);
      const byHeader = createAuthenticatedTestApp();
      registerAccountEncryptionRoutes(byHeader);
      await byHeader.ready();
      const write = (kind: string, encryptionOffStatement: string) => byHeader.inject({
        method: 'PUT', url: '/v1/account/encryption/currentness',
        headers: { 'x-test-user-id': computer.accountId, 'x-test-auth-token-kind': kind },
        payload: { encryptionOffStatement },
      });
      try {
        expect((await write('account', first)).statusCode).toBe(409);
        await computer.turnOff();
        expect((await write('api_token', first)).statusCode).toBe(403);
        await expect(computer.readHome()).rejects.toMatchObject(REFUSED);
        const writes = await Promise.all([write('account', first), write('terminal', second)]);
        expect(writes.map(result => result.statusCode)).toEqual([204, 204]);
        await expect(computer.readHome()).resolves.toBe('plain');
        const read = async () => (await byHeader.inject({
          method: 'GET', url: '/v1/account/encryption/currentness',
          headers: { 'x-test-user-id': computer.accountId, 'x-test-auth-token-kind': 'terminal' },
        })).json().encryptionOffStatement;
        const accepted = await read();
        expect([first, second]).toContain(accepted);
        expect((await write('account', accepted === first ? second : first)).statusCode).toBe(204);
        expect(await read()).toBe(accepted);
        await computer.turnOn();
        expect(await read()).toBeUndefined();
      } finally { await byHeader.close(); }
    });
  });

  it('still refuses a Plain report without the person\'s statement', async () => {
    await withComputer(async computer => {
      await computer.turnOff();
      await expect(computer.readHome()).rejects.toMatchObject(REFUSED);
      await expect(computer.readMode()).rejects.toMatchObject(REFUSED);
      expect(await computer.custody()).toBe('active');
    });
  });

  it('refuses a statement of another Account, another Home or other keys', async () => {
    await withComputer(async computer => {
      for (const foreign of [{ accountId: 'another-account' }, { homeId: 'another-home' }, { secret: new Uint8Array(32).fill(9) }]) {
        await computer.claimPlain(computer.statement(1_000, foreign));
        await expect(computer.readHome(), Object.keys(foreign)[0]).rejects.toMatchObject(REFUSED);
        expect(await computer.custody()).toBe('active');
      }
      await computer.claimPlain(computer.statement(1_000));
      await expect(computer.readHome()).resolves.toBe('plain');
    });
  });

  it('protects again after encryption is turned on, and refuses the statement it already used', async () => {
    await withComputer(async computer => {
      const first = computer.statement(1_000);
      await computer.turnOff(first);
      await expect(computer.readHome()).resolves.toBe('plain');
      await computer.restart();
      await computer.turnOn();
      expect((await db.account.findUniqueOrThrow({ where: { id: computer.accountId } })).encryptionOffStatement).toBeNull();
      await expect(computer.readHome()).resolves.toBe('e2ee');
      expect(await computer.custody(), 'its keys count again').toBe('active');
      for (const used of [first, computer.statement(999)]) {
        // Also the process that still holds the sign-in from before is held to the saved one.
        await computer.claimPlain(used);
        await expect(computer.readHome()).rejects.toMatchObject(REFUSED);
        expect(await computer.custody()).toBe('active');
      }
      await computer.restart();
      await computer.turnOn();
      await computer.turnOff(computer.statement(2_000));
      await expect(computer.readHome()).resolves.toBe('plain');
    });
  });

  it('refuses a statement from before this computer was paired', async () => {
    await withComputer(async computer => {
      await computer.claimPlain(computer.statement(-60_000));
      await expect(computer.readHome()).rejects.toMatchObject(REFUSED);
      expect(await computer.custody()).toBe('active');
    });
  });

  it('refuses the statement after encryption came on again, also when the person had confirmed by hand first', async () => {
    await withComputer(async computer => {
      const replayed = computer.statement(1_000);
      await computer.turnOff(replayed);
      expect(await computer.confirmByHand()).toBe(true);
      await computer.restart();
      await expect(computer.readHome()).resolves.toBe('plain');
      await computer.turnOn();
      await expect(computer.readHome()).resolves.toBe('e2ee');
      expect(await computer.custody()).toBe('active');
      await computer.claimPlain(replayed);
      await expect(computer.readHome()).rejects.toMatchObject(REFUSED);
    });
  });

  it('answers the person\'s next request with the keys it kept, before a fresh daemon took over', async () => {
    await withComputer(async computer => {
      await computer.turnOff(computer.statement(1_000));
      await expect(computer.readHome()).resolves.toBe('plain');
      await computer.restart();
      await computer.turnOn();
      // No push has arrived yet, and the running process still holds its keys as history.
      expect(await computer.answerOwnRequest()).toMatchObject({ type: 'dataKey' });
      expect(await computer.custody()).toBe('active');
    });
  });

  it('keeps its older keys in history when the Account came back with other keys', async () => {
    await withComputer(async computer => {
      await computer.turnOff(computer.statement(1_000));
      await expect(computer.readHome()).resolves.toBe('plain');
      await computer.restart();
      await db.account.update({ where: { id: computer.accountId }, data: createSignedAccountContentBinding() });
      await computer.turnOn();
      // The person is asked to pair this computer again, by name and not as an unknown failure.
      await expect(computer.answerOwnRequest()).rejects.toMatchObject({ code: 're_link_required', effectAttempted: false,
        failureCause: { phase: 'requester.own_machine_keys', errorCode: 're_link_required' } });
      expect(await computer.custody()).toBe('historical');
    });
  });
});
