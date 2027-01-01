import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { resolveCliAccountScopedPredecessorMaterial } from '@/auth/accountScopedCryptoMaterial';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import axios from 'axios';
import { Readable } from 'node:stream';
import { readFile } from 'node:fs/promises';
import tweetnacl from 'tweetnacl';
import {
    PASSWORD_ENVELOPE_WRITER_PROFILE_V1,
  CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
  decodeBase64,
  deriveAccountMachineKeyFromRecoverySecret,
  formatRecoveryKey,
  machineStoredContentMatchesAccountMode,
  verifyAccountContentKeyBindingV1,
} from '@happier-dev/protocol';
import {
  deriveAutomationTriggerEvidenceEqualityKeyV1, deriveDeploymentEnvironmentCreateCommitmentV1,
  derivePluginCollectionIdentityTagV1, deriveReviewCommentMutationCommitmentV1,
  deriveReviewCommentPublicationIdentityV1, admitAccountWritePolicy, openAccountScopedBlobCiphertext,
  type AccountScopedCryptoMaterial,
} from '@happier-dev/protocol/crypto/accountScopedCipher';
import { DEFAULT_AUTH_CAPABILITIES } from '@happier-dev/protocol/features';
import { createKeyChallengeProofSigningInputV3 } from '@happier-dev/protocol/auth/keyChallenge';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65, verifyAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { randomBytes } from 'node:crypto';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1, computeAccountRecoveryHistoryDigestV1, createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { sealAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { readAccountSettingsV2Raw, sealAccountSettingsV2RawContent, updateAccountSettingsV2WithRetry } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';


// Load the Ink auth UI eagerly so module-readiness errors surface instead of
// the command's secret-safe projection.
import '@/ui/auth';
import { configuration, reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createAccountEncryptionCurrentnessFixture, createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { captureConsoleJsonOutput, captureConsoleText } from '@/testkit/logger/captureOutput';
import * as terminal from '@/terminal/prompts/promptInput';
import { prepareNativeEmailPasswordCredential } from '@/auth/nativeEmailPasswordCrypto';
import { expandAuthSecretsFromStdin } from './auth/stdinSecrets';
import { handleAuthCommand } from './auth';
import { logger } from '@/ui/logger';
import { setStdioTtyForTest } from '@/testkit/process/stdio';
import {
  readAccountE2eeCustody,
  readSavedHttpHomeIdentityId,
  readStoredCredentials,
  saveHttpHomeIdentityId,
  writeAccountE2eeCustodyForServerId,
  writeCredentialsLegacy,
  writeCredentialsTokenOnly,
} from '@/persistence';

const terminalBearer = `header.${Buffer.from(JSON.stringify({ sub: 'account-1', tokenEpoch: 0,
  provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
})).toString('base64url')}.signature`;

async function createRecoveryKeyCurrentness(token: string, recoverySecret: Uint8Array) {
  const { data } = await createAccountEncryptionCurrentnessRequestFixture({
    token, encryption: { type: 'legacy', secret: recoverySecret },
  })();
  const signedXWingRecipient = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
    homeId: 'srv_home', accountId: 'account-1', recoverySecret, randomBytes,
  });
  return { ...data, recipientEd25519Pk: signedXWingRecipient.binding.ed25519Pk, signedXWingRecipient };
}

/** What a Home answers when asked which sign-ups it offers for a link. */
function emailSignUpEntry(offer: Readonly<{ mode: 'keyed' | 'keyless' | 'either'; recommendedProvisionMode?: 'plain' | 'e2ee' }>) {
  return { v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null, actions: [
    { kind: 'authenticate', methodId: 'email_password', action: 'login', mode: 'either', origin: 'home', presentation: { displayName: 'Email and password' } },
    { kind: 'authenticate', methodId: 'email_password', action: 'provision', origin: 'home', presentation: { displayName: 'Email and password' }, ...offer },
  ] };
}

function installNativeAuthTransport(app: FastifyInstance, mode: 'plain' | 'e2ee' = 'plain', failRegistration = false, older = false, reportedAddress?: string, authMethods?: readonly object[]): () => void {
  // Only the Home HTTP boundary is substituted; both transports see the same routes.
  const origin = 'http://account.localhost';
  const features = {
    features: {},
    capabilities: {
      serverIdentity: { serverIdentityId: 'srv_home' },
      ...(reportedAddress ? { server: { canonicalServerUrl: reportedAddress } } : {}),
      ...(authMethods ? { auth: { ...DEFAULT_AUTH_CAPABILITIES, methods: authMethods } } : {}),
      ...(older ? {} : { accountStoredContentCompatibility: { v: 1, currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
        minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, declarationTransport: 'http-header-and-socket-auth-v1' } }),
    },
  };
  app.get('/v1/features', async () => features);
  if (!app.hasRoute({ method: 'POST', url: '/v1/auth/entry' })) {
    app.post('/v1/auth/entry', async () => emailSignUpEntry({ mode: mode === 'plain' ? 'keyless' : 'keyed' }));
  }
  app.get('/v1/features/authenticated', async (request: FastifyRequest, reply: FastifyReply) => {
    if (!request.headers.authorization?.startsWith('Bearer ')) return reply.code(401).send({ error: 'unauthorized' });
    return features;
  });
  app.get('/v1/account/encryption', async () => ({ mode, updatedAt: 1 }));
  app.post('/v1/machines', async (request: FastifyRequest, reply: FastifyReply) => {
    if (failRegistration) return reply.code(503).send({ error: 'unavailable', token: terminalBearer });
    const body = request.body as { id: string; metadata: string; dataEncryptionKey?: string };
    expect(machineStoredContentMatchesAccountMode({ mode, ...body })).toBe(true);
    return { machine: { id: body.id, metadata: body.metadata, metadataVersion: 1, daemonState: null, daemonStateVersion: 0, dataEncryptionKey: body.dataEncryptionKey ?? null } };
  });
  const nativeFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (...[input, init]: ConstructorParameters<typeof Request>) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    // Ink's real Yoga initializer reads its packaged data-URL WASM.
    if (url.protocol === 'data:') return await nativeFetch(request.url);
    const route = `${request.method} ${url.pathname}`;
    if (url.origin !== origin
      || !['GET /v1/features', 'GET /v1/features/authenticated', 'POST /v1/auth/entry'].includes(route)) {
      throw new Error('Unexpected fixture fetch target');
    }
    request.signal.throwIfAborted();
    const response = await app.inject({
      method: request.method === 'POST' ? 'POST' : 'GET', url: url.pathname, headers: Object.fromEntries(request.headers),
      ...(request.method === 'POST' ? { payload: await request.text() } : {}),
    });
    request.signal.throwIfAborted();
    return new Response(response.payload, {
      status: response.statusCode,
      headers: { 'Content-Type': String(response.headers['content-type']) },
    });
  });
  const restoreAxios = installAxiosFastifyAdapter({ app, origin });
  return () => {
    restoreAxios();
    vi.stubGlobal('fetch', nativeFetch);
  };
}

describe('native email and recovery CLI commands', () => {
  const env = createEnvKeyScope([
    'HAPPIER_HOME_DIR',
    'HAPPIER_SERVER_URL',
    'HAPPIER_PUBLIC_SERVER_URL',
    'HAPPIER_LOCAL_SERVER_URL',
    'HAPPIER_ACTIVE_SERVER_ID',
    'HAPPIER_WEBAPP_URL',
    'HAPPIER_TOKEN',
  ]);
  let home = '';

  beforeEach(async () => {
    home = await createTempDir('happier-native-email-command-');
    env.patch({
      HAPPIER_HOME_DIR: home,
      HAPPIER_SERVER_URL: 'http://account.localhost',
      HAPPIER_PUBLIC_SERVER_URL: 'http://account.localhost',
      HAPPIER_LOCAL_SERVER_URL: undefined,
      HAPPIER_ACTIVE_SERVER_ID: undefined,
      HAPPIER_WEBAPP_URL: 'http://account.localhost',
      HAPPIER_TOKEN: undefined,
    });
    reloadConfiguration();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    env.restore();
    reloadConfiguration();
    process.exitCode = 0;
    await removeTempDir(home);
  });

  it('validates tagged backups and refuses sign-in when the locator has no enrolled Account', async () => {
    const secret = new Uint8Array(32).fill(71);
    const locator = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(23)).publicKey;
    const backup = formatRecoveryKey(secret, locator);
    const app = fastify();
    app.post('/v1/auth/challenge', async () => ({
      challengeId: 'missing-account-challenge', nonce: 'one-missing-account-nonce',
      issuedAt: '2026-09-10T10:00:00.000Z', expiresAt: '2026-09-10T18:00:00.000Z',
      audience: { origin: 'http://account.localhost', serverIdentityId: 'srv_home' },
    }));
    let proofRequests = 0;
    app.post('/v1/auth', async (request, reply) => {
      proofRequests++;
      expect(request.body).toMatchObject({ requireExistingAccount: true, proofSuite: 'ml-dsa-65' });
      const body = request.body as { publicKey: string };
      expect(decodeBase64(body.publicKey)).toEqual(locator);
      return reply.code(401).send({ error: 'Invalid signature' });
    });
    const restore = installNativeAuthTransport(app, 'e2ee');
    const output = captureConsoleJsonOutput<unknown>();
    try {
      await handleAuthCommand(['recovery-key', 'validate', '--key', backup, '--json']);
      expect(output.json()).toMatchObject({ kind: 'auth_recovery_key_validate', data: { ok: true } });
      await handleAuthCommand(['recovery-key', 'login', '--key', backup, '--json']);
      expect(output.json()).toMatchObject({
        kind: 'auth_recovery_key_login', data: { ok: false, reason: 'requires_enrolled_account' },
      });
      expect(proofRequests).toBe(1);
      expect(output.logs.join('\n')).not.toContain(backup);
      expect(await readStoredCredentials()).toBeNull();
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it.each([{ command: ['recovery-key', 'login'] }, { command: ['login'] }])('refuses Restricted recovery-key login through $command', async ({ command }) => {
    const tokenClaims = {
      sub: 'account-1', tokenEpoch: 0,
      provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
      extras: { sid: 'installed-restricted-sign-in',
        restrictedMachine: { v: 1, homeId: 'srv_home', machineId: 'restricted-machine', installationId: 'restricted-installation' } },
    };
    const restrictedBearer = `header.${Buffer.from(JSON.stringify(tokenClaims)).toString('base64url')}.signature`;
    await writeCredentialsTokenOnly({ token: restrictedBearer });
    const app = fastify();
    let challenges = 0;
    app.post('/v1/auth/challenge', async () => {
      challenges++;
      return { challengeId: 'challenge-existing-account', nonce: 'nonce-existing-account',
        issuedAt: '2026-09-10T10:00:00.000Z', expiresAt: '2026-09-10T18:00:00.000Z',
        audience: { origin: 'http://account.localhost', serverIdentityId: 'srv_home' } };
    });
    app.post('/v1/auth', async () => ({ success: true, token: terminalBearer }));
    const restore = installNativeAuthTransport(app, 'e2ee');
    const output = captureConsoleJsonOutput<unknown>();
    try {
      await handleAuthCommand([...command, '--key', formatRecoveryKey(new Uint8Array(32).fill(7)), '--json']);
      expect.soft(output.json()).toMatchObject({ ok: false, kind: 'auth_recovery_key_login',
        error: { code: 'restricted_machine_recovery_key_login_unavailable' } });
      expect.soft(challenges).toBe(0);
      expect.soft(await readStoredCredentials()).toMatchObject({ token: restrictedBearer, encryption: null });
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it.each([
    { mode: 'e2ee', interaction: 'json' },
    { mode: 'plain', interaction: 'json' },
    { mode: 'plain', interaction: 'no-terminal' },
    { mode: 'plain', interaction: 'decline' },
    { mode: 'plain', interaction: 'accept' },
    { mode: 'plain', interaction: 'flag' },
  ] as const)('signs in with a tagged recovery key on a $mode Account ($interaction)', async ({ mode, interaction }) => {
    const app = fastify();
    const homeId = 'srv_home';
    const accountId = 'account-1';
    const predecessor = new Uint8Array(32).fill(7);
    const firstReplacement = new Uint8Array(32).fill(8);
    const secret = new Uint8Array(32).fill(9);
    const oldestRoot = deriveAccountContentRootV2(predecessor);
    const locator = tweetnacl.sign.keyPair.fromSeed(predecessor).publicKey;
    const legacyContentKey = deriveAccountMachineKeyFromRecoverySecret(predecessor);
    const contentRoot = deriveAccountContentRootV2(secret);
    const signingSeed = deriveAccountSigningSeedV2(secret);
    const signingPublic = await deriveAccountMlDsa65PublicKey(signingSeed);
    const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
    const history = sealAccountRecoveryHistoryV1({
      scope: { homeId, accountId, locator },
      recoverySecret: secret,
      legacyContentKey,
      legacySecretboxKey: predecessor,
      // Rotation appends the outgoing root while retaining the earlier one.
      predecessorContentRoots: [oldestRoot, deriveAccountContentRootV2(firstReplacement)],
      randomBytes,
    });
    const field = (value: Uint8Array) => encodeBase64(value, 'base64url');
    const binding = {
      v: 2 as const, homeId, accountId, ed25519Pk: field(locator),
      mlDsa65Pk: field(signingPublic), xWingDraft11Pk: field(recipient.publicKey),
      previousBindingDigest: field(new Uint8Array(32).fill(1)),
      historyDigest: computeAccountRecoveryHistoryDigestV1(history),
      expectedPasswordRevision: null, passwordEnvelopeDigest: null,
    };
    const possessionSignature = field(await signAccountMlDsa65(
      createAccountRecoveryRotationPossessionSigningInputV1(binding), signingSeed, randomBytes,
    ));
    const challenge = {
      challengeId: 'rotated-home-challenge', nonce: 'one-rotated-home-nonce',
      issuedAt: '2026-09-10T10:00:00.000Z', expiresAt: '2026-09-10T18:00:00.000Z',
      audience: { origin: 'http://account.localhost', serverIdentityId: homeId },
    };
    app.post('/v1/auth/challenge', async () => challenge);
    app.post('/v1/auth', async request => {
      const body = request.body as { publicKey: string; signature: string; proofSuite: string };
      expect(body.proofSuite).toBe('ml-dsa-65');
      // A person proving their recovery key signs in as the Account, as the app does.
      expect(body).not.toHaveProperty('credentialKind');
      expect(decodeBase64(body.publicKey)).toEqual(locator);
      const proof = createKeyChallengeProofSigningInputV3({
        proofSuite: 'ml-dsa-65', purpose: 'account', credentialKind: 'account', locator,
        challenge: { ...challenge, requireExistingAccount: true },
      });
      expect(await verifyAccountMlDsa65(proof, decodeBase64(body.signature), signingPublic)).toBe(true);
      return { success: true, token: terminalBearer };
    });
    const accountScopedWriteV2At = 101;
    const retainedSettings = { preferredLanguage: 'de' };
    const conflictingSettings = { ...retainedSettings, sessionTmuxSessionName: 'winning-change' };
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At });
    const retainedContent = sealAccountSettingsV2RawContent({
      credentials: { token: terminalBearer, encryption: { type: 'legacy', secret: predecessor } },
      raw: retainedSettings, envelopeKind: 'encrypted', randomBytes, writePolicy,
    });
    const conflictingContent = sealAccountSettingsV2RawContent({
      credentials: { token: terminalBearer, encryption: { type: 'legacy', secret: firstReplacement } },
      raw: conflictingSettings, envelopeKind: 'encrypted', randomBytes, writePolicy,
    });
    const currentness = createAccountEncryptionCurrentnessFixture({
      mode,
      ...(mode === 'e2ee' ? {
        pqEnrollmentAvailable: true as const,
        accountScopedWriteV2At,
        signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(locator),
        contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(
          tweetnacl.box.keyPair.fromSecretKey(legacyContentKey).publicKey,
        ),
        rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(recipient.publicKey),
        signedXWingRecipient: { binding, possessionSignature },
        recipientEd25519Pk: binding.ed25519Pk,
      } : {}),
    });
    let readingSettings = false;
    let machineRegistrations = 0;
    let signOuts = 0;
    app.addHook('onRequest', async request => {
      if (request.method === 'POST' && request.url === '/v1/machines') machineRegistrations++;
    });
    app.post(ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1, async () => { signOuts++; return { status: 'signed_out' }; });
    let settingsCurrentnessReads = 0;
    let settingsAuthenticatedIdentityReads = 0;
    app.get('/v1/account/encryption/currentness', async () => {
      if (readingSettings) settingsCurrentnessReads++;
      return currentness;
    });
    app.addHook('onRequest', async request => {
      if (readingSettings && request.url === '/v1/features/authenticated') {
        expect(request.headers.authorization).toBe(`Bearer ${terminalBearer}`);
        settingsAuthenticatedIdentityReads++;
      }
    });
    let historyRequested = false;
    let retainedHistoryReads = 0;
    app.post(ACCOUNT_RECOVERY_HISTORY_PATH_V1, async request => {
      expect(request.headers.authorization).toBe(`Bearer ${terminalBearer}`);
      expect(request.body).toEqual({ homeId, accountId, locator: binding.ed25519Pk });
      if (readingSettings) retainedHistoryReads++;
      else historyRequested = true;
      return { binding, possessionSignature, historyCapsule: field(history) };
    });
    let settingsReads = 0;
    app.get('/v2/account/settings', async request => {
      expect(request.headers.authorization).toBe(`Bearer ${terminalBearer}`);
      settingsReads++;
      return { version: 7, content: retainedContent };
    });
    const submittedVersions: number[] = [];
    app.post('/v2/account/settings', async (request, reply) => {
      expect(request.headers.authorization).toBe(`Bearer ${terminalBearer}`);
      const body = AccountSettingsV2UpdateRequestSchema.parse(request.body);
      if (body.content?.t !== 'encrypted') throw new Error('Expected encrypted Settings write');
      expect(openAccountScopedBlobCiphertext({
        kind: 'account_settings', material: { type: 'contentRoot', contentRoot }, ciphertext: body.content.c,
      })).toMatchObject({
        format: 'account_scoped_v2',
        value: { ...(body.expectedVersion === 7 ? retainedSettings : conflictingSettings), analyticsOptOut: true },
      });
      submittedVersions.push(body.expectedVersion);
      if (body.expectedVersion === 7) {
        return reply.code(409).send({ success: false, error: 'version-mismatch', currentVersion: 8, currentContent: conflictingContent });
      }
      return { success: true, version: 9 };
    });
    const restore = installNativeAuthTransport(app, mode);
    const output = captureConsoleJsonOutput<unknown>();
    const asJson = ['json', 'flag'].includes(interaction);
    vi.spyOn(terminal, 'isInteractiveTerminal').mockReturnValue(interaction !== 'no-terminal');
    const prompt = vi.spyOn(terminal, 'promptInput').mockResolvedValue(interaction === 'accept' ? 'yes' : '');
    try {
      await handleAuthCommand(['recovery-key', 'login', '--key', formatRecoveryKey(secret, locator),
        ...(asJson ? ['--json'] : []), ...(interaction === 'flag' ? ['--keep-encryption-keys'] : [])]);
      if (mode === 'plain' && !['accept', 'flag'].includes(interaction)) {
        if (asJson) {
          const refusal = output.json() as { error: { message: string } };
          expect(refusal).toMatchObject({ ok: false, error: { code: 'account_mode_downgrade_unverified' } });
          // This computer never held a key of the Account.
          expect(refusal.error.message).toContain('--keep-encryption-keys');
          expect(refusal.error.message).not.toContain('still holds');
        } else {
          expect(process.exitCode).toBe(1);
        }
        expect(prompt).toHaveBeenCalledTimes(interaction === 'decline' ? 1 : 0);
        expect(await readStoredCredentials()).toBeNull();
        expect(machineRegistrations).toBe(0);
        expect(historyRequested).toBe(false);
        expect(signOuts).toBe(1);
        return;
      }
      if (asJson) expect(output.json()).toMatchObject({ ok: true, data: { accountId } });
      expect(process.exitCode ?? 0).toBe(0);
      expect(machineRegistrations).toBe(1);
      expect(signOuts).toBe(0);
      const credentialFile = await readFile(configuration.privateKeyFile, 'utf8');
      expect(credentialFile.includes(encodeBase64(secret))).toBe(false);
      const stored = await readStoredCredentials();
      expect(stored?.token).toBe(terminalBearer);
      expect(historyRequested).toBe(true);
      if (mode === 'plain') {
        if (interaction === 'accept') expect(prompt).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Keep keys and continue?'));
        else expect(prompt).not.toHaveBeenCalled();
        expect(stored).toMatchObject({ accountE2eeCustody: 'historical', encryption: { type: 'dataKey', machineKey: legacyContentKey, contentRoot } });
        return;
      }
      const identifiers = (material: AccountScopedCryptoMaterial) => {
        const input = { accountId, material, mode: 'e2ee' as const, components: ['owner', 'é'] };
        return [
          deriveReviewCommentPublicationIdentityV1({ ...input, purpose: 'target' }),
          deriveReviewCommentMutationCommitmentV1({ ...input, purpose: 'effect' }),
          deriveDeploymentEnvironmentCreateCommitmentV1({ ...input, intent: { name: 'replay' } }),
          deriveAutomationTriggerEvidenceEqualityKeyV1(input),
          derivePluginCollectionIdentityTagV1({ accountEncryptionMode: 'e2ee', material,
            pluginId: 'owner', collectionId: 'items', field: 'name', components: input.components }),
        ];
      };
      const material = stored && resolveCliAccountScopedPredecessorMaterial(stored);
      if (!material) throw new Error('Expected retained Account content material from recovery login');
      expect(identifiers(material)).toEqual(identifiers({ type: 'legacy', secret: predecessor }));
      expect(identifiers(material)).not.toEqual(identifiers({ type: 'legacy', secret }));

      if (stored?.encryption?.type !== 'rotatedContent') {
        throw new Error('Expected native recovery login to persist the current content root of a replaced key');
      }
      readingSettings = true;
      const counts = () => ({
        settingsReads, settingsCurrentnessReads, settingsAuthenticatedIdentityReads, retainedHistoryReads,
      });
      await expect.soft(readAccountSettingsV2Raw({ credentials: stored })).resolves.toMatchObject({
        raw: retainedSettings, version: 7, envelopeKind: 'encrypted', mode: 'e2ee',
      });
      const firstRead = counts();
      expect.soft(firstRead).toEqual({ settingsReads: 1, settingsCurrentnessReads: 1,
        settingsAuthenticatedIdentityReads: 1, retainedHistoryReads: 1 });
      await expect(updateAccountSettingsV2WithRetry({
        credentials: stored,
        mutation: { operations: [{ key: 'analyticsOptOut', op: 'set', value: true }] },
      })).resolves.toMatchObject({
        status: 'applied', version: 9, settings: { ...conflictingSettings, analyticsOptOut: true },
      });
      expect(submittedVersions).toEqual([7, 8]);
      expect(counts()).toEqual({ settingsReads: firstRead.settingsReads + 1,
        settingsCurrentnessReads: firstRead.settingsCurrentnessReads + 1,
        settingsAuthenticatedIdentityReads: firstRead.settingsAuthenticatedIdentityReads + 1,
        retainedHistoryReads: firstRead.retainedHistoryReads + 1 });
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it('signs in at the runtime API address with the exact Plain password supplied through stdin', async () => {
    env.patch({ HAPPIER_PUBLIC_SERVER_URL: 'https://public.account.test' });
    reloadConfiguration();
    const app = fastify();
    const password = '  exact password with surrounding spaces  ';
    app.post('/v1/auth/email/prelogin', async () => ({ v: 1, kind: 'password_sign_in', kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" } }));
    app.post('/v1/auth/email/login', async (request) => {
      expect(request.body).toEqual({ v: 1, email: 'person@example.test', authKey: expect.any(String) });
      expect(JSON.stringify(request.body).includes(password)).toBe(false);
      return { token: terminalBearer };
    });
    const restore = installNativeAuthTransport(app);
    const output = captureConsoleJsonOutput<unknown>();
    try {
      const args = await expandAuthSecretsFromStdin(
        ['login', '--email', 'person@example.test', '--json', '--secrets-json-stdin'],
        Readable.from([JSON.stringify({ v: 1, secrets: { password } })]),
      );
      await handleAuthCommand(args);
      const envelope = output.json();
      expect(envelope).toEqual(expect.objectContaining({ ok: true, data: expect.objectContaining({ accountId: 'account-1' }) }));
      expect(await readStoredCredentials()).toMatchObject({ token: terminalBearer });
      expect(output.logs.join('\n')).not.toContain(password);
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it('refuses a Home-chosen readable password sign-in before sending proof from a computer holding active keys', async () => {
    const app = fastify();
    const password = 'secret password that must stay local';
    let loginReached = false;
    app.post('/v1/auth/email/prelogin', async () => ({ v: 1, kind: 'password_sign_in', kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" } }));
    app.post('/v1/auth/email/login', async () => {
      loginReached = true;
      return { token: terminalBearer };
    });
    const restore = installNativeAuthTransport(app);
    const secret = new Uint8Array(32).fill(5);
    await writeCredentialsLegacy({ token: terminalBearer, secret });
    const output = captureConsoleJsonOutput<unknown>();
    try {
      await handleAuthCommand(['email', 'login', '--email', 'person@example.test', '--password', password, '--json']);
      expect(output.json()).toMatchObject({ ok: false, error: { code: 'account_mode_downgrade_unverified' } });
      expect(loginReached).toBe(false);
      const stored = await readStoredCredentials();
      expect(stored).toMatchObject({ token: terminalBearer, encryption: { type: 'legacy', secret } });
      expect(readAccountE2eeCustody(stored!)).toBe('active');
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it('accepts a reinstalled plain http Home when the person signs in there by email', async () => {
    const app = fastify();
    app.post('/v1/auth/email/prelogin', async () => ({ v: 1, kind: 'password_sign_in', kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" } }));
    app.post('/v1/auth/email/login', async () => ({ token: terminalBearer }));
    const restore = installNativeAuthTransport(app);
    const saved = { serverId: configuration.activeServerId, serverUrl: 'http://account.localhost' };
    await saveHttpHomeIdentityId({ ...saved, homeServerIdentityId: 'srv_before_reinstall' });
    const output = captureConsoleJsonOutput<unknown>();
    try {
      await handleAuthCommand(['email', 'login', '--email', 'person@example.test', '--password', 'valid test password', '--json']);
      expect(output.json()).toMatchObject({ ok: true, data: { accountId: 'account-1' } });
      expect(readSavedHttpHomeIdentityId(saved.serverId, saved.serverUrl)).toBe('srv_home');
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it('signs in with a readable password after the person kept this computer’s keys as history', async () => {
    const app = fastify();
    app.post('/v1/auth/email/prelogin', async () => ({ v: 1, kind: 'password_sign_in', kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" } }));
    app.post('/v1/auth/email/login', async () => ({ token: terminalBearer }));
    const restore = installNativeAuthTransport(app);
    const secret = new Uint8Array(32).fill(5);
    const previous = `header.${Buffer.from(JSON.stringify({ sub: 'account-1', nonce: 'previous' })).toString('base64url')}.signature`;
    await writeCredentialsLegacy({ token: previous, secret });
    const { configuration } = await import('@/configuration');
    expect(await writeAccountE2eeCustodyForServerId(configuration.activeServerId, previous, 'historical')).toBe(true);
    const output = captureConsoleJsonOutput<unknown>();
    try {
      await handleAuthCommand(['email', 'login', '--email', 'person@example.test', '--password', 'valid test password', '--json']);
      expect(output.json()).toMatchObject({ ok: true, data: { accountId: 'account-1' } });
      expect(await readStoredCredentials()).toMatchObject({
        token: terminalBearer, encryption: { type: 'legacy', secret }, accountE2eeCustody: 'historical',
      });
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it.each(['issued', 'unavailable'] as const)('handles a missing renewal credential at recovery-key login (%s)', async (renewal) => {
    const app = fastify();
    const secret = new Uint8Array(32).fill(7);
    const now = Math.floor(Date.now() / 1000);
    const signIn = { sub: 'account-1', sid: 'signin-1', tokenEpoch: 0,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } };
    const initialToken = `header.${Buffer.from(JSON.stringify({ ...signIn, exp: now + 30 * 86400 })).toString('base64url')}.signature`;
    const renewedToken = `header.${Buffer.from(JSON.stringify({ ...signIn, exp: now + 86400 })).toString('base64url')}.signature`;
    const refreshCredential = 'hpr1.signin-1.first';
    app.post('/v1/auth/challenge', async () => ({
      challengeId: 'renewal-challenge', nonce: 'renewal-nonce',
      issuedAt: '2026-09-10T10:00:00.000Z', expiresAt: '2026-09-10T18:00:00.000Z',
      audience: { origin: 'http://account.localhost', serverIdentityId: 'srv_home' },
    }));
    app.post('/v1/auth', async () => ({ success: true, token: initialToken }));
    const currentness = await createRecoveryKeyCurrentness(initialToken, secret);
    app.get('/v1/account/encryption/currentness', async () => currentness);
    const restore = installNativeAuthTransport(app, 'e2ee');
    const featureFetch = globalThis.fetch;
    const bootstrapBearers: (string | null)[] = [];
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      const [input, init] = args;
      const request = typeof input === 'string' || input instanceof URL ? undefined : input;
      const url = new URL(request?.url ?? input.toString());
      if (url.pathname !== '/v1/auth/refresh/bootstrap') return await featureFetch(...args);
      bootstrapBearers.push(new Headers(init?.headers ?? request?.headers).get('authorization'));
      return renewal === 'issued' ? Response.json({ token: renewedToken, refreshCredential }) : new Response(null, { status: 503 });
    });
    const output = captureConsoleJsonOutput<unknown>();
    try {
      await handleAuthCommand(['recovery-key', 'login', '--key', formatRecoveryKey(secret), '--json']);
      expect(output.json()).toMatchObject({ ok: true });
      const machineKey = deriveAccountMachineKeyFromRecoverySecret(secret);
      const stored = await readStoredCredentials();
      expect(stored).toMatchObject({
        token: renewal === 'issued' ? renewedToken : initialToken,
        encryption: { type: 'dataKey', machineKey, contentRoot: deriveAccountContentRootV2(secret),
          publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey },
      });
      expect(stored?.refreshCredential).toBe(renewal === 'issued' ? refreshCredential : undefined);
      expect(bootstrapBearers).toEqual([`Bearer ${initialToken}`]);
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it('stores the refresh credential before a plain password CLI sign-in completes', async () => {
    const app = fastify();
    const initialToken = `header.${Buffer.from(JSON.stringify({ sub: 'account-1', sid: 'signin-1',
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
    })).toString('base64url')}.signature`;
    const renewedToken = `header.${Buffer.from(JSON.stringify({ sub: 'account-1', sid: 'signin-1', exp: Math.floor(Date.now() / 1000) + 86400,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
    })).toString('base64url')}.signature`;
    app.post('/v1/auth/email/prelogin', async () => ({ v: 1, kind: 'password_sign_in', kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" } }));
    app.post('/v1/auth/email/login', async () => ({ token: initialToken }));
    const restore = installNativeAuthTransport(app);
    const featureFetch = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (...args: Parameters<typeof fetch>) => {
      const input = args[0];
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname === '/v1/auth/refresh/bootstrap') {
        expect(args[1]?.headers).toMatchObject({ Authorization: `Bearer ${initialToken}` });
        return Response.json({ token: renewedToken, refreshCredential: 'hpr1.signin-1.first' });
      }
      return await featureFetch(...args);
    }));
    const output = captureConsoleJsonOutput<unknown>();
    try {
      await handleAuthCommand(['email', 'login', '--email', 'person@example.test', '--password', 'valid test password', '--json']);
      expect(output.json()).toMatchObject({ ok: true });
      expect(await readStoredCredentials()).toMatchObject({ token: renewedToken, refreshCredential: 'hpr1.signin-1.first' });
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it.each([
    { canonicalUrl: 'http://account.localhost', audienceOrigin: 'http://account.localhost', identity: 'srv_home', succeeds: true },
    { canonicalUrl: 'https://public.account.test', audienceOrigin: 'https://public.account.test', identity: 'srv_home', succeeds: true },
    { canonicalUrl: 'https://public.account.test', audienceOrigin: 'http://account.localhost', identity: 'srv_home', succeeds: false, failureCode: 'home-address-mismatch' },
    { canonicalUrl: 'https://public.account.test', audienceOrigin: 'https://other.account.test', identity: 'srv_home', succeeds: false, failureCode: 'home-address-mismatch' },
    { canonicalUrl: 'https://public.account.test', audienceOrigin: 'https://public.account.test', identity: 'srv_other', succeeds: false, failureCode: 'home-identity-mismatch' },
    { canonicalUrl: 'https://public.account.test', audienceOrigin: 'https://public.account.test', identity: 'srv_home', succeeds: true, failRegistration: true },
    // A Home without a configured address says so; its identity still has to match.
    { canonicalUrl: 'https://public.account.test', audienceOrigin: null, identity: 'srv_home', succeeds: true },
    { canonicalUrl: 'https://public.account.test', audienceOrigin: null, identity: 'srv_other', succeeds: false, failureCode: 'home-identity-mismatch' },
    { canonicalUrl: 'https://public.account.test', audienceOrigin: null, identity: 'srv_home', succeeds: false, failureCode: 'challenge_unavailable', reportedAddress: 'https://public.account.test' },
  ].flatMap((scenario, index) => (index === 0
    ? ['canonical', 'stdin', 'inline'] as const
    : index === 2 || index === 5
      ? ['canonical', 'stdin'] as const
    : ['canonical'] as const).map((entry) => ({ ...scenario, entry, enrolled: index === 0 && entry === 'canonical' }))))('binds $entry recovery login to canonical $canonicalUrl and audience $audienceOrigin / $identity ($failRegistration)', async ({ canonicalUrl, audienceOrigin, identity, succeeds, failRegistration, failureCode, entry, enrolled, reportedAddress }) => {
    env.patch({ HAPPIER_PUBLIC_SERVER_URL: canonicalUrl, HAPPIER_LOCAL_SERVER_URL: 'http://account.localhost', HAPPIER_ACTIVE_SERVER_ID: 'stack_qa__id_default' });
    reloadConfiguration();
    const app = fastify();
    const recoverySecret = new Uint8Array(32).fill(7);
    const recoveryKey = formatRecoveryKey(recoverySecret);
    const challenge = {
      challengeId: 'challenge-existing-account',
      nonce: 'nonce-existing-account',
      issuedAt: '2026-09-10T10:00:00.000Z',
      expiresAt: '2026-09-10T18:00:00.000Z',
      audience: { origin: audienceOrigin, serverIdentityId: identity },
    };
    let redeemed = false;
    let issueCount = 0;
    const issued = new Map<string, typeof challenge>();
    const redeemedSuites: string[] = [];
    app.post('/v1/auth/challenge', async () => {
      const next = { ...challenge, challengeId: `${challenge.challengeId}-${++issueCount}` };
      issued.set(next.challengeId, next);
      return next;
    });
    app.post('/v1/auth', async (request, reply) => {
      expect(request.body).toMatchObject({ requireExistingAccount: true });
      expect(request.body).not.toHaveProperty('credentialKind');
      const body = request.body as { challengeId: string; proofSuite: 'ed25519' | 'ml-dsa-65'; publicKey: string; signature: string; contentPublicKey?: string; contentPublicKeySig?: string };
      const facts = issued.get(body.challengeId);
      if (!facts || !issued.delete(body.challengeId)) throw new Error('Recovery retried with a consumed challenge');
      redeemedSuites.push(body.proofSuite);
      const locator = decodeBase64(body.publicKey);
      const signature = decodeBase64(body.signature);
      const signingInput = createKeyChallengeProofSigningInputV3({
        proofSuite: body.proofSuite, purpose: 'account', credentialKind: 'account', locator,
        challenge: { ...facts, requireExistingAccount: true },
      });
      if (body.proofSuite === 'ml-dsa-65') {
        if (!enrolled) return reply.code(401).send({ error: 'Invalid signature' });
        const verifier = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret));
        expect(await verifyAccountMlDsa65(signingInput, signature, verifier)).toBe(true);
      } else {
        if (enrolled) return reply.code(401).send({ error: 'Invalid signature' });
        expect(tweetnacl.sign.detached.verify(signingInput, signature, locator)).toBe(true);
      }
      redeemed = true;
      if (enrolled) {
        expect(body).not.toHaveProperty('contentPublicKeySig');
        return { success: true, token: terminalBearer };
      }
      const contentPrivateKey = deriveAccountMachineKeyFromRecoverySecret(recoverySecret);
      expect(decodeBase64(body.contentPublicKey ?? '')).toEqual(
        tweetnacl.box.keyPair.fromSecretKey(contentPrivateKey).publicKey,
      );
      expect(verifyAccountContentKeyBindingV1({
        accountSigningPublicKey: decodeBase64(body.publicKey),
        contentPublicKey: decodeBase64(body.contentPublicKey ?? ''),
        signature: decodeBase64(body.contentPublicKeySig ?? ''),
      })).not.toBeNull();
      return { success: true, token: terminalBearer };
    });
    // Registering the computer reads the Account's current seal recipient from the Home.
    const currentness = await createRecoveryKeyCurrentness(terminalBearer, recoverySecret);
    app.get('/v1/account/encryption/currentness', async () => currentness);
    const restore = installNativeAuthTransport(app, 'e2ee', failRegistration, false, reportedAddress);
    // A failed HTTP adapter may carry secrets in its Error text as well as
    // its attached request/response. Keep that boundary shape realistic.
    const interceptor = axios.interceptors.response.use(undefined, (error: unknown) => {
      if (failRegistration && axios.isAxiosError(error)) {
        error.message = `Registration refused ${recoveryKey} ${terminalBearer} ${Buffer.from(recoverySecret).toString('base64')}`;
        error.stack = `AxiosError: ${error.message}\n    at generatedRegistrationFixture (fixture.ts:1:1)`;
      }
      return Promise.reject(error);
    });
    const output = captureConsoleJsonOutput<unknown>();
    try {
      // A supplied recovery key must never enter interactive pairing.
      vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('unexpected_interactive_login'); });
      const args = entry === 'stdin'
        ? await expandAuthSecretsFromStdin(['login', '--json', '--secrets-json-stdin'],
          Readable.from([JSON.stringify({ v: 1, secrets: { recoveryKey } })]))
        : entry === 'inline'
          ? ['login', `--key=${recoveryKey}`, '--json']
          : ['recovery-key', 'login', '--key', recoveryKey, '--json'];
      await handleAuthCommand(args);
      const envelope = output.json();
      if (failRegistration) {
        expect(envelope).toMatchObject({ ok: false, error: { code: 'ERR_BAD_RESPONSE', phase: 'machine_registration' } });
        logger.flushSync();
        const log = await readFile(logger.logFilePath, 'utf8');
        expect(log).toContain('ERR_BAD_RESPONSE');
        expect(log).toContain('503');
        expect(log).toContain('machine_registration');
        expect(log).toContain('Registration refused');
        expect(log).toContain('generatedRegistrationFixture');
        expect(log).not.toContain(recoveryKey);
        expect(log).not.toContain(terminalBearer);
        expect(log).not.toContain(Buffer.from(recoverySecret).toString('base64'));
        expect(await readStoredCredentials()).toBeNull();
      } else if (succeeds) {
        expect(envelope).toEqual(expect.objectContaining({ ok: true, data: expect.objectContaining({ accountId: 'account-1' }) }));
        const credentialFile = await readFile(configuration.privateKeyFile, 'utf8');
        expect(credentialFile.includes(encodeBase64(recoverySecret))).toBe(false);
        expect(await readStoredCredentials()).toMatchObject({ token: terminalBearer });
      } else {
        expect(envelope).toMatchObject({ ok: false, error: { code: failureCode, phase: 'challenge_redemption' } });
        expect(await readStoredCredentials()).toBeNull();
      }
      expect(redeemed).toBe(succeeds);
      expect(redeemedSuites).toEqual(succeeds ? (enrolled ? ['ml-dsa-65'] : ['ml-dsa-65', 'ed25519']) : []);
      expect(output.logs.join('\n')).not.toContain(recoveryKey);
    } finally {
      axios.interceptors.response.eject(interceptor);
      output.restore();
      restore();
      await app.close();
    }
  });

  it.each([
    { answer: 'a Home that names itself and declares nothing newer', older: true, status: 404, body: { error: 'Not found' }, code: 'home_too_old', update: true },
    { answer: 'a current Home behind something that answers 404', status: 404, body: { error: 'Not found', path: '/v1/auth/challenge', method: 'POST' }, code: 'challenge_unavailable', update: false },
    { answer: 'a typed refusal', status: 503, body: { error: 'key_challenge_unavailable' }, code: 'key_challenge_unavailable', update: false },
    { answer: 'a typed 404', status: 404, body: { error: 'account_not_found' }, code: 'account_not_found', update: false },
    { answer: 'an unreachable Home', status: null, body: null, code: 'ECONNREFUSED', update: false },
    { answer: 'a Home that cannot store this registration', registration: { error: 'invalid-params', reason: 'machine_storage_mode_mismatch' },
      code: 'ERR_BAD_REQUEST', update: false },
    { answer: 'another refused registration', registration: { error: 'invalid-params', reason: 'something_else' }, code: 'ERR_BAD_REQUEST', update: false },
  ])('advises updating the Home only when it is too old: $answer', async ({ older, status, body, registration, code, update }) => {
    resetServerFeaturesClientForTests();
    const app = fastify();
    const secret = new Uint8Array(32).fill(7);
    app.addHook('onRequest', async (request, reply) => {
      if (registration && request.url === '/v1/machines') return reply.code(400).send(registration);
    });
    app.post('/v1/auth/challenge', async (_request, reply) => registration ? {
      challengeId: 'older-home-challenge', nonce: 'older-home-nonce',
      issuedAt: '2026-09-10T10:00:00.000Z', expiresAt: '2026-09-10T18:00:00.000Z',
      audience: { origin: 'http://account.localhost', serverIdentityId: 'srv_home' },
    } : reply.code(status ?? 500).send(body));
    app.post('/v1/auth', async () => ({ success: true, token: terminalBearer }));
    const currentness = await createRecoveryKeyCurrentness(terminalBearer, secret);
    app.get('/v1/account/encryption/currentness', async () => currentness);
    const restore = installNativeAuthTransport(app, 'e2ee', false, older);
    const interceptor = axios.interceptors.request.use(config => {
      if (status === null && config.url?.endsWith('/v1/auth/challenge')) throw new axios.AxiosError('connect ECONNREFUSED', 'ECONNREFUSED', config);
      return config;
    });
    const output = captureConsoleJsonOutput<{ ok: boolean; error: { code: string; message: string } }>();
    try {
      await handleAuthCommand(['recovery-key', 'login', '--key', formatRecoveryKey(secret), '--json']);
      const { error } = output.json();
      expect(error.code).toBe(code);
      if (update) expect(error.message).toBe('This Home is older than this Happier. Update the Home first, then try again.');
      else expect(error.message).not.toMatch(/[Uu]pdate/u);
      expect(await readStoredCredentials()).toBeNull();
    } finally {
      axios.interceptors.request.eject(interceptor);
      output.restore();
      restore();
      await app.close();
    }
  });

  it('keeps reset requests existence-neutral and dispatches them through the selected Home', async () => {
    const app = fastify();
    app.post('/v1/auth/password/reset/request', async (request) => {
      expect(request.body).toEqual({ v: 1, email: 'person@example.test' });
      return { accepted: true };
    });
    const restore = installNativeAuthTransport(app);
    const output = captureConsoleText();
    try {
      await handleAuthCommand(['email', 'reset-request', '--email', 'Person@Example.Test', '--json']);
      expect(JSON.parse(output.text())).toEqual({
        v: 1,
        ok: true,
        kind: 'auth_password_reset_request',
        data: { accepted: true },
      });
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it.each([
    { operation: 'reset-request', path: '/v1/auth/password/reset/request', responseDelayMs: 31_000 },
    { operation: 'change-complete', path: '/v1/account/email/change', responseDelayMs: 16_000 },
  ])('lets the caller own the lifetime of a slow $operation request', async ({ operation, path, responseDelayMs }) => {
    const app = fastify();
    app.get('/v1/features', async () => ({
      features: {},
      capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: 'srv_home' } },
    }));
    app.post(path, async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, responseDelayMs));
      return operation === 'reset-request' ? { accepted: true } : { v: 1, status: 'updated' };
    });
    // A real HTTP socket exercises Axios's request deadline; the injection
    // adapter deliberately does not model socket timeout behavior.
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    env.patch({ HAPPIER_LOCAL_SERVER_URL: origin });
    reloadConfiguration();
    vi.unstubAllGlobals();
    const output = captureConsoleJsonOutput<unknown>();
    try {
      if (operation === 'change-complete') {
        await writeCredentialsTokenOnly({ token: 'interactive' });
      }
      await handleAuthCommand(operation === 'reset-request'
        ? ['email', operation, '--email', 'person@example.test', '--json']
        : ['email', operation, '--verification-token', 'V'.repeat(43), '--json']);
      expect(output.json()).toMatchObject({ ok: true });
    } finally {
      output.restore();
      await app.close();
    }
    // The real socket delay exceeds the package's 30s test default; leave room
    // for command initialization and socket cleanup, not a product deadline.
  }, 120_000);

  it.each([
    { json: false, stdout: true },
    { json: false, stdout: false },
    { json: true, stdout: true },
  ])('shows the new recovery key only on terminal text output (json=$json, stdout=$stdout)', async ({ json, stdout }) => {
    const app = fastify();
    const verificationToken = 'V'.repeat(43);
    app.post('/v1/auth/challenge', async () => ({
      challengeId: 'provision-challenge', nonce: 'provision-nonce',
      issuedAt: '2026-10-11T12:00:00Z', expiresAt: '2026-10-11T13:00:00Z',
      audience: { origin: 'http://account.localhost', serverIdentityId: 'srv_home' },
    }));
    app.post('/v1/auth/email/provision', async () => ({ accountId: 'account-1', teamId: null, token: terminalBearer }));
    // A Home answers a just-created Account like this until its first enrollment.
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({
      mode: 'e2ee', recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' },
    }));
    const restore = installNativeAuthTransport(app, 'e2ee');
    const restoreStdio = setStdioTtyForTest({ stdin: true, stdout });
    const output = captureConsoleText();
    try {
      await handleAuthCommand(['email', 'provision', '--email', 'person@example.test', '--mode', 'e2ee',
        '--password', 'private-password', '--verification-token', verificationToken, ...(json ? ['--json'] : [])]);
      const credentials = await readStoredCredentials();
      if (!credentials) throw new Error('Provisioning fixture failed');
      expect(credentials).toMatchObject({ token: terminalBearer, encryption: { type: 'legacy' } });
      if (!credentials?.encryption || credentials.encryption.type !== 'legacy') throw new Error('missing persisted E2EE material');
      const key = formatRecoveryKey(credentials.encryption.secret);
      const shouldShowKey = !json && stdout;
      expect(output.text().split(key).length - 1).toBe(shouldShowKey ? 1 : 0);
      expect(output.text().includes('Store this recovery key somewhere safe.')).toBe(shouldShowKey);
      // Redirected text says that there is a key; JSON output stays one document.
      expect(output.text().includes('A recovery key was created.')).toBe(!json && !stdout);
      logger.flushSync();
      const log = await readFile(logger.logFilePath, 'utf8');
      expect(log.includes(key)).toBe(false);
      for (const secret of [terminalBearer, Buffer.from(credentials.encryption.secret).toString('base64'), 'private-password', verificationToken]) {
        expect(output.text().includes(secret)).toBe(false);
      }
      if (json) expect(JSON.parse(output.text())).toMatchObject({ ok: true, data: { accountMode: 'e2ee' } });
    } finally {
      output.restore();
      restoreStdio();
      restore();
      await app.close();
    }
  });

  describe('says which kind of account is made', () => {
    const token = 'V'.repeat(43);
    async function provision(input: Readonly<{
      flags?: readonly string[];
      entry: () => unknown;
      authMethods?: readonly object[];
      expected: 'plain' | 'e2ee';
      answer?: string;
    }>) {
      // The feature answer of an earlier test is still cached for this address.
      resetServerFeaturesClientForTests();
      const app = fastify();
      const requests = { entry: [] as unknown[], created: [] as string[] };
      app.post('/v1/auth/entry', async (request, reply) => {
        requests.entry.push(request.body);
        return input.entry() ?? reply.code(404).send({ error: 'not_found' });
      });
      app.post('/v1/auth/challenge', async () => ({
        challengeId: 'provision-challenge', nonce: 'provision-nonce',
        issuedAt: '2026-10-11T12:00:00Z', expiresAt: '2026-10-11T13:00:00Z',
        audience: { origin: 'http://account.localhost', serverIdentityId: 'srv_home' },
      }));
      app.post('/v1/auth/email/provision', async (request) => {
        requests.created.push((request.body as { account: { mode: string } }).account.mode);
        return { accountId: 'account-1', teamId: null, token: terminalBearer };
      });
      app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture(input.expected === 'plain'
        ? { mode: 'plain' }
        : { mode: 'e2ee', recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' } }));
      const restore = installNativeAuthTransport(app, input.expected, false, false, undefined, input.authMethods);
      vi.spyOn(terminal, 'isInteractiveTerminal').mockReturnValue(input.answer !== undefined);
      const prompt = vi.spyOn(terminal, 'promptInput').mockResolvedValue(input.answer ?? '');
      const output = captureConsoleText();
      try {
        await handleAuthCommand(['email', 'provision', '--email', 'person@example.test', '--password', 'private-password',
          ...(input.flags ?? ['--verification-token', token])]);
        return { requests, prompt, text: output.text(), lines: output.lines, saved: await readStoredCredentials() };
      } finally {
        output.restore();
        restore();
        await app.close();
        resetServerFeaturesClientForTests();
      }
    }

    it.each([
      { name: 'recommends encryption', offer: { mode: 'either', recommendedProvisionMode: 'e2ee' }, expected: 'e2ee' },
      { name: 'recommends no encryption', offer: { mode: 'either', recommendedProvisionMode: 'plain' }, expected: 'plain' },
      { name: 'allows only encryption', offer: { mode: 'keyed' }, expected: 'e2ee' },
    ] as const)('follows a Home that $name without a keyboard', async ({ offer, expected }) => {
      const json = await provision({ entry: () => emailSignUpEntry(offer), expected, flags: ['--verification-token', token, '--json'] });

      expect(json.requests).toEqual({ created: [expected],
        entry: [{ v: 1, scope: { kind: 'native_email_verification', token } }] });
      expect(JSON.parse(json.lines.find(line => line.startsWith('{')) ?? '')).toMatchObject({ ok: true, data: { accountMode: expected } });
      expect(json.prompt).not.toHaveBeenCalled();
      if (expected === 'e2ee') {
        if (json.saved?.encryption?.type !== 'legacy') throw new Error('Expected the new Account key on this computer');
        expect(json.text).not.toContain(formatRecoveryKey(json.saved.encryption.secret));
      }
    });

    it('reads what a Home without that answer allows', async () => {
      const { requests } = await provision({ entry: () => undefined, expected: 'e2ee',
        authMethods: [{ id: 'email_password', actions: [{ id: 'provision', enabled: true, mode: 'keyed' }] }] });

      expect(requests.created).toEqual(['e2ee']);
    });

    it.each([
      { answer: '', expected: 'e2ee', label: 'with end-to-end encryption' },
      { answer: '2', expected: 'plain', label: 'without encryption' },
    ] as const)('asks at a keyboard and names the result (answer "$answer")', async ({ answer, expected, label }) => {
      const { requests, prompt, text } = await provision({ answer, expected,
        entry: () => emailSignUpEntry({ mode: 'either', recommendedProvisionMode: 'e2ee' }) });

      expect(prompt).toHaveBeenCalledOnce();
      expect(requests.created).toEqual([expected]);
      expect(text).toContain(`Account created (${label})`);
    });

    it('asks nothing when the kind was given', async () => {
      const { requests, prompt } = await provision({ answer: '1', expected: 'plain', flags: ['--verification-token', token, '--mode', 'plain'],
        entry: () => emailSignUpEntry({ mode: 'either', recommendedProvisionMode: 'e2ee' }) });

      expect(prompt).not.toHaveBeenCalled();
      expect(requests).toEqual({ entry: [], created: ['plain'] });
    });

    it('creates nothing when the Home does not say what it allows', async () => {
      const { requests, text } = await provision({ expected: 'plain', entry: () => ({ unreadable: true }) });

      expect(requests.created).toEqual([]);
      expect(text).toContain('--mode e2ee');
    });

    it('asks with an invitation when there is no verified email', async () => {
      const { requests } = await provision({ expected: 'e2ee', flags: ['--invitation-token', 'I'.repeat(43), '--json'],
        entry: () => ({ ...emailSignUpEntry({ mode: 'either', recommendedProvisionMode: 'e2ee' }),
          state: 'admission_required', scope: { kind: 'invitation' }, invitationEmailVerificationRequired: false,
          home: { serverId: 'srv_home', displayName: null, storageMode: null }, team: { teamId: 'team-1', name: 'Team', logo: null } }) });

      expect(requests).toEqual({ created: ['e2ee'], entry: [{ v: 1, scope: { kind: 'invitation', token: 'I'.repeat(43) } }] });
    });
  });

  it.each([
    { json: true, address: 'http://account.localhost' },
    { json: false, address: 'http://account.localhost' },
    { json: true, address: null },
  ])('says the Account exists when this computer cannot be registered, and email sign-in then opens the same recovery key (json=$json, address=$address)', async ({ json, address }) => {
    const app = fastify();
    const verificationToken = 'V'.repeat(43);
    const password = 'private-password';
    const challenge = { challengeId: 'provision-challenge', nonce: 'provision-nonce',
      issuedAt: '2026-10-11T12:00:00Z', expiresAt: '2026-10-11T13:00:00Z',
      audience: { origin: address, serverIdentityId: 'srv_home' } };
    // What the Home keeps from the request; the recovery secret reaches it only inside this envelope.
    let account: { envelope: { kdf: unknown }; proof: { publicKey: string } } | undefined;
    let registrationAvailable = false;
    app.addHook('onRequest', async (request, reply) => {
      if (request.url === '/v1/machines' && !registrationAvailable) return reply.code(503).send({ error: 'unavailable', token: terminalBearer });
    });
    app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({
      mode: 'e2ee', recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' },
    }));
    app.post('/v1/auth/challenge', async () => challenge);
    app.post('/v1/auth/email/provision', async request => {
      account = (request.body as { account: typeof account }).account;
      return { accountId: 'account-1', teamId: null, token: terminalBearer };
    });
    app.post('/v1/auth/email/prelogin', async () => ({ v: 1, kind: 'e2ee_password_unlock', kdf: account?.envelope.kdf }));
    app.post('/v1/auth/email/unlock', async () => ({ envelope: account?.envelope, expectedAccountId: 'account-1', challenge }));
    app.post('/v1/auth', async () => ({ success: true, token: terminalBearer }));
    const restore = installNativeAuthTransport(app, 'e2ee');
    const output = captureConsoleText();
    try {
      await handleAuthCommand(['email', 'provision', '--email', 'person@example.test', '--mode', 'e2ee',
        '--password', password, '--verification-token', verificationToken, ...(json ? ['--json'] : [])]);
      const failure = output.text();
      expect(await readStoredCredentials()).toBeNull();
      // The refused registration also warns on stderr.
      if (json) expect(JSON.parse(output.lines.find(line => line.startsWith('{')) ?? '')).toMatchObject({ ok: false, kind: 'auth_email_provision',
        error: { accountCreated: true, phase: 'machine_registration', status: 503 } });
      else expect(process.exitCode).toBe(1);
      expect(failure).toContain('happier auth login --email');

      registrationAvailable = true;
      await handleAuthCommand(['email', 'login', '--email', 'person@example.test', '--password', password]);
      const credentials = await readStoredCredentials();
      if (credentials?.encryption?.type !== 'legacy') throw new Error(`Expected the provisioned Account key: ${output.text()}`);
      const { secret } = credentials.encryption;
      expect(encodeBase64(tweetnacl.sign.keyPair.fromSeed(secret).publicKey)).toBe(account?.proof.publicKey);
      for (const value of [terminalBearer, formatRecoveryKey(secret), encodeBase64(secret), password, verificationToken]) {
        expect(failure).not.toContain(value);
      }
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  describe('when this computer holds the possibly only recovery key of another Account', () => {
    const tokenOf = (sub: string) => `header.${Buffer.from(JSON.stringify({ sub, tokenEpoch: 0, nonce: 'saved',
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
    const flows = ['encrypted password', 'plain password', 'recovery key', 'new Account'] as const;

    it.each([
      ...flows.flatMap(flow => (['decline', 'json', 'yes'] as const).map(interaction => ({ flow, interaction, saved: 'account-other' }))),
      ...flows.filter(flow => flow !== 'new Account').map(flow => ({ flow, interaction: 'none' as const, saved: 'account-1' })),
    ])('$flow, saved $saved, $interaction', async ({ flow, interaction, saved }) => {
      const app = fastify();
      const secret = new Uint8Array(32).fill(7);
      const password = 'private-password';
      const mode = flow === 'plain password' || flow === 'new Account' ? 'plain' : 'e2ee';
      const { envelope } = await prepareNativeEmailPasswordCredential({ password, secret });
      const challenge = { challengeId: 'sign-in-challenge', nonce: 'sign-in-nonce',
        issuedAt: '2026-10-11T12:00:00Z', expiresAt: '2026-10-11T13:00:00Z',
        audience: { origin: 'http://account.localhost', serverIdentityId: 'srv_home' } };
      const calls = { machines: 0, created: 0, signedIn: 0, signedOut: 0 };
      app.addHook('onRequest', async request => {
        if (request.method === 'POST' && request.url === '/v1/machines') calls.machines++;
      });
      const signIn = () => { calls.signedIn++; return terminalBearer; };
      app.post('/v1/auth/email/prelogin', async () => ({ v: 1, kdf: envelope.kdf,
        kind: flow === 'encrypted password' ? 'e2ee_password_unlock' : 'password_sign_in' }));
      app.post('/v1/auth/email/unlock', async () => ({ envelope, expectedAccountId: 'account-1', challenge }));
      app.post('/v1/auth/email/login', async () => ({ token: signIn() }));
      app.post('/v1/auth/challenge', async () => challenge);
      app.post('/v1/auth', async () => ({ success: true, token: signIn() }));
      app.post('/v1/auth/email/provision', async () => { calls.created++; return { accountId: 'account-1', teamId: null, token: terminalBearer }; });
      app.post(ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1, async () => { calls.signedOut++; return { status: 'signed_out' }; });
      const currentness = mode === 'plain' ? createAccountEncryptionCurrentnessFixture({ mode })
        : await createRecoveryKeyCurrentness(terminalBearer, secret);
      app.get('/v1/account/encryption/currentness', async () => currentness);
      const restore = installNativeAuthTransport(app, mode);
      const savedToken = tokenOf(saved);
      await writeCredentialsLegacy({ token: savedToken, secret: saved === 'account-1' ? secret : new Uint8Array(32).fill(5) });
      if (flow === 'plain password') await writeAccountE2eeCustodyForServerId(configuration.activeServerId, savedToken, 'historical');
      const savedFile = await readFile(configuration.privateKeyFile, 'utf8');
      vi.spyOn(terminal, 'isInteractiveTerminal').mockReturnValue(true);
      const prompt = vi.spyOn(terminal, 'promptInput').mockResolvedValue('');
      const output = captureConsoleText();
      try {
        await handleAuthCommand([
          ...(flow === 'recovery key' ? ['recovery-key', 'login', '--key', formatRecoveryKey(secret)]
            : ['email', flow === 'new Account' ? 'provision' : 'login', '--email', 'person@example.test', '--password', password]),
          ...(flow === 'new Account' ? ['--verification-token', 'V'.repeat(43)] : []),
          ...(interaction === 'json' ? ['--json'] : interaction === 'yes' ? ['--yes'] : []),
        ]);
        if (interaction === 'yes' || interaction === 'none') {
          expect(prompt).not.toHaveBeenCalled();
          expect(await readStoredCredentials(), output.text()).toMatchObject({ token: terminalBearer });
          expect(calls.machines).toBe(1);
          return;
        }
        expect(await readFile(configuration.privateKeyFile, 'utf8')).toBe(savedFile);
        expect(calls).toMatchObject({ machines: 0, created: 0 });
        // A sign-in the Home already issued is ended again.
        expect(calls.signedOut).toBe(calls.signedIn);
        if (interaction === 'decline') {
          expect(prompt).toHaveBeenCalledOnce();
          expect(output.text()).toContain(configuration.privateKeyFile);
        } else {
          expect(prompt).not.toHaveBeenCalled();
          expect(JSON.parse(output.lines.find(line => line.startsWith('{')) ?? '')).toMatchObject({ ok: false,
            error: { code: 'invalid_arguments', message: expect.stringContaining('--yes') } });
        }
      } finally {
        output.restore();
        restore();
        await app.close();
      }
    });
  });

  it('creates no encrypted Account when the challenge hides the address this Home reports', async () => {
    const app = fastify();
    let provisioned = 0;
    app.post('/v1/auth/challenge', async () => ({ challengeId: 'provision-challenge', nonce: 'provision-nonce',
      issuedAt: '2026-10-11T12:00:00Z', expiresAt: '2026-10-11T13:00:00Z', audience: { origin: null, serverIdentityId: 'srv_home' } }));
    app.post('/v1/auth/email/provision', async (_request, reply) => { provisioned += 1; return reply.code(500).send({}); });
    const restore = installNativeAuthTransport(app, 'e2ee', false, false, 'http://account.localhost');
    const output = captureConsoleJsonOutput<unknown>();
    try {
      await handleAuthCommand(['email', 'provision', '--email', 'person@example.test', '--mode', 'e2ee',
        '--password', 'private-password', '--verification-token', 'V'.repeat(43), '--json']);
      expect(output.json()).toMatchObject({ ok: false, error: { code: 'challenge_unavailable' } });
      expect(provisioned).toBe(0);
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it('does not claim that an Account exists when the answer is not a provisioning result', async () => {
    const app = fastify();
    app.post('/v1/auth/email/provision', async (_request, reply) => reply.type('text/html').send('<html>Welcome</html>'));
    const restore = installNativeAuthTransport(app);
    const output = captureConsoleJsonOutput<unknown>();
    try {
      await handleAuthCommand(['email', 'provision', '--email', 'person@example.test',
        '--password', 'private-password', '--verification-token', 'V'.repeat(43), '--json']);
      expect(output.json()).toMatchObject({ ok: false, error: { code: 'authentication_failed' } });
      expect(output.json()).not.toMatchObject({ error: { accountCreated: true } });
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it.each([['--mode', 'plain'], []])('names what to check when the Home refuses to create the Account (%s)', async (...mode) => {
    const app = fastify();
    app.post('/v1/auth/email/provision', async (_request, reply) => reply.code(401).send({ error: 'authentication_failed' }));
    const restore = installNativeAuthTransport(app);
    const output = captureConsoleJsonOutput<{ error: { code: string; message: string } }>();
    try {
      await handleAuthCommand(['email', 'provision', '--email', 'person@example.test', ...mode,
        '--password', 'private-password', '--verification-token', 'V'.repeat(43), '--json']);
      const { error } = output.json();
      expect(error.code).toBe('authentication_failed');
      expect(error.message).toContain('email address');
      expect(error.message.includes('--mode')).toBe(mode.length > 0);
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it('requests invitation-scoped mailbox proof before transferable invitation provisioning', async () => {
    const app = fastify();
    const invitationToken = 'I'.repeat(43);
    let provisionRequests = 0;
    app.post('/v1/auth/email/verify/request', async (request) => {
      expect(request.body).toEqual({
        v: 1,
        email: 'person@example.test',
        admission: { kind: 'team_invitation', token: invitationToken },
      });
      return { accepted: true };
    });
    app.post('/v1/auth/email/provision', async () => {
      provisionRequests += 1;
      return {};
    });
    const restore = installNativeAuthTransport(app);
    const output = captureConsoleText();
    try {
      await handleAuthCommand([
        'email', 'provision',
        '--email', 'person@example.test',
        '--invitation-token', invitationToken,
        '--json',
      ]);

      expect(JSON.parse(output.text())).toMatchObject({
        ok: true,
        kind: 'auth_email_provision',
        data: { verificationRequested: true },
      });
      expect(provisionRequests).toBe(0);
      expect(output.text()).not.toContain(invitationToken);
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it('preserves reset password bytes from stdin and projects the canonical typed failure', async () => {
    const app = fastify();
    const password = '  replacement password bytes  ';
    const resetToken = 'R'.repeat(43);
    app.post('/v1/auth/password/reset/submit', async (request, reply) => {
      expect(request.body).toMatchObject({ v: 1, token: resetToken, authKey: expect.any(String), kdf: PASSWORD_ENVELOPE_WRITER_PROFILE_V1 });
      expect(JSON.stringify(request.body).includes(password)).toBe(false);
      return reply.code(400).send({ error: 'invalid_reset' });
    });
    const restore = installNativeAuthTransport(app);
    const output = captureConsoleText();
    try {
      const args = await expandAuthSecretsFromStdin(
        ['email', 'reset-submit', '--json', '--secrets-json-stdin'],
        Readable.from([JSON.stringify({ v: 1, secrets: { resetToken, newPassword: password } })]),
      );
      await handleAuthCommand(args);
      const envelope = JSON.parse(output.text());
      expect(envelope).toMatchObject({ ok: false, kind: 'auth_password_reset_submit', error: { code: 'invalid_reset' } });
      expect(output.text()).not.toContain(password);
      expect(output.text()).not.toContain(resetToken);
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it('names the reason when a new password is too short and sends nothing', async () => {
    const app = fastify();
    let requests = 0;
    app.post('/v1/auth/password/reset/submit', async () => { requests += 1; return {}; });
    const restore = installNativeAuthTransport(app);
    const output = captureConsoleText();
    try {
      await handleAuthCommand(await expandAuthSecretsFromStdin(
        ['email', 'reset-submit', '--json', '--secrets-json-stdin'],
        Readable.from([JSON.stringify({ v: 1, secrets: { resetToken: 'R'.repeat(43), newPassword: 'too short' } })]),
      ));
      expect(JSON.parse(output.text())).toMatchObject({ ok: false, error: { code: 'invalid_arguments', message: expect.stringContaining('15') } });
      expect(requests).toBe(0);
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it('completes sign-in email changes with the stored interactive credential and typed errors', async () => {
    const app = fastify();
    const verificationToken = 'V'.repeat(43);
    app.post('/v1/account/email/change', async (request, reply) => {
      expect(request.headers.authorization).toBe('Bearer interactive');
      expect(request.body).toEqual({ v: 1, verificationToken });
      return reply.code(400).send({ error: 'verification_invalid' });
    });
    const restore = installNativeAuthTransport(app);
    const output = captureConsoleText();
    try {
      await writeCredentialsTokenOnly({ token: 'interactive' });
      const args = await expandAuthSecretsFromStdin(
        ['email', 'change-complete', '--json', '--secrets-json-stdin'],
        Readable.from([JSON.stringify({ v: 1, secrets: { verificationToken } })]),
      );
      await handleAuthCommand(args);
      const envelope = JSON.parse(output.text());
      expect(envelope).toMatchObject({ ok: false, kind: 'auth_email_change_complete', error: { code: 'verification_invalid' } });
      expect(output.text()).not.toContain(verificationToken);
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });

  it('reports the stored sign-in recovery before completing an email change', async () => {
    const app = fastify();
    const obsoleteSignIn = `fixture.${Buffer.from(JSON.stringify({
      sub: 'account-1', tokenEpoch: 0,
    })).toString('base64url')}.signature`;
    const verificationToken = 'V'.repeat(43);
    let changes = 0;
    app.post('/v1/account/email/change', async () => {
      changes += 1;
      return { v: 1, status: 'updated' };
    });
    const restore = installNativeAuthTransport(app);
    const output = captureConsoleText();
    try {
      await writeCredentialsTokenOnly({ token: obsoleteSignIn });
      await handleAuthCommand(['email', 'change-complete', '--verification-token', verificationToken, '--json']);
      expect(changes).toBe(0);
      expect(output.text()).not.toContain(verificationToken);
      expect(JSON.parse(output.text())).toMatchObject({
        ok: false,
        kind: 'auth_email_change_complete',
        error: { code: 'cli_relogin_required', message: expect.stringContaining('happier auth login') },
      });
    } finally {
      output.restore();
      restore();
      await app.close();
    }
  });
});
