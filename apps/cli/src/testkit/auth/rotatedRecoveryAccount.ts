import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import fastify from 'fastify';
import tweetnacl from 'tweetnacl';
import { computeAccountEncryptionMigrateKeyFingerprintV1, convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1, computeAccountRecoveryHistoryDigestV1, createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { sealAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { MachineContentKeyTransitionInputV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';

import { createArtifactOwnerRecipientFixture } from '@/api/artifacts/accountArtifactStore.testkit';

/** Everything that selects a Home or a sign-in in a CLI process's environment; a new process starts without them. */
export const CLI_HOME_SELECTION_ENV_KEYS = ['HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL',
  'HAPPIER_WEBAPP_URL', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_API_TOKEN'] as const;

const wire = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');

/**
 * An Account whose recovery key was replaced twice, as its Home serves it afterwards: the history capsule and
 * binding are sealed and signed by the same Protocol owners the rotation writer uses, and currentness carries the
 * signed seal recipient for the current root. `originalCurrentness` is what the same Home served before the first
 * replacement.
 */
export async function createTwiceReplacedRecoveryAccount(input: Readonly<{ homeId: string; accountId: string }>) {
  const { homeId, accountId } = input;
  const [original, middle, current] = [31, 32, 33].map(fill => new Uint8Array(32).fill(fill)) as [Uint8Array, Uint8Array, Uint8Array];
  const contentRoot = deriveAccountContentRootV2(current);
  const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
  recipient.secretKey.fill(0);
  const locator = tweetnacl.sign.keyPair.fromSeed(current).publicKey;
  const legacyContentKey = deriveAccountMachineKeyFromRecoverySecret(original);
  const capsule = sealAccountRecoveryHistoryV1({ scope: { homeId, accountId, locator }, recoverySecret: current,
    legacyContentKey, legacySecretboxKey: original,
    predecessorContentRoots: [deriveAccountContentRootV2(original), deriveAccountContentRootV2(middle)],
    randomBytes: tweetnacl.randomBytes });
  const signingSeed = deriveAccountSigningSeedV2(current);
  const binding = { v: 2 as const, homeId, accountId, ed25519Pk: wire(locator), xWingDraft11Pk: wire(recipient.publicKey),
    mlDsa65Pk: wire(await deriveAccountMlDsa65PublicKey(signingSeed)), previousBindingDigest: wire(new Uint8Array(32).fill(5)),
    historyDigest: computeAccountRecoveryHistoryDigestV1(capsule), expectedPasswordRevision: null, passwordEnvelopeDigest: null };
  const history = { binding, historyCapsule: wire(capsule), possessionSignature: wire(await signAccountMlDsa65(
    createAccountRecoveryRotationPossessionSigningInputV1(binding), signingSeed, tweetnacl.randomBytes)) };
  // The Account's classical content key never changes across a recovery-key replacement.
  const contentKeyFingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
    computeContentPublicKeyFingerprint(tweetnacl.box.keyPair.fromSecretKey(legacyContentKey).publicKey));
  const common = { mode: 'e2ee' as const, version: 1, updatedAt: 1, accountScopedWriteV2At: 940, contentKeyFingerprint,
    recipientEnvelopeReadiness: { status: 'available' as const } };
  const currentness = { ...common,
    signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(locator),
    rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(recipient.publicKey),
    // After a replacement the Home serves the rotation's own signed binding.
    signedXWingRecipient: { binding, possessionSignature: history.possessionSignature }, recipientEd25519Pk: binding.ed25519Pk };
  const originalRecipient = await createArtifactOwnerRecipientFixture({ homeId, accountId, accountSecret: original });
  const originalCurrentness = { ...common,
    signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(tweetnacl.sign.keyPair.fromSeed(original).publicKey),
    ...originalRecipient };
  return { original, middle, current, contentRoot, locator, legacyContentKey, history, currentness, originalCurrentness };
}

type ReplacedAccount = Awaited<ReturnType<typeof createTwiceReplacedRecoveryAccount>>;

/**
 * The Home of that Account as a real HTTP server: sign-in challenge and redemption, currentness and the signed recovery
 * history (both counted), Machine registration and content-key transition, Account Settings, and Artifacts. Records are
 * stored as the real writers send them. `phase` selects what the Home served before or after the replacements.
 * Proofs are not verified; the Account's records are the inputs under test.
 */
export async function startReplacedRecoveryHome(input: Readonly<{ homeId: string; accountId: string; account: ReplacedAccount }>) {
  const { homeId, accountId, account } = input;
  const state = {
    phase: 'replaced' as 'original' | 'replaced',
    servedHome: homeId,
    canonicalOrigin: null as string | null,
    descriptorRevision: 1,
    authenticatedDescriptor: 'current' as 'current' | 'missing' | 'stale',
    challengeOrigin: null as string | null,
    challengeHome: null as string | null,
    publicFeatureReads: 0,
    historyStatus: 200,
    historyReads: 0,
    currentnessReads: 0,
    signIns: 0,
    machines: new Map<string, Record<string, unknown>>(),
    machineFingerprints: new Map<string, string>(),
    /** `other`: the transition snapshot serves a signed recipient that is not this Account's current one. */
    transitionRecipient: 'current' as 'current' | 'other',
    /** `concurrent`: another writer's transition commits first; this one gets the conflict. */
    transition: 'commit' as 'commit' | 'concurrent',
    transitionPosts: 0,
    artifacts: new Map<string, Record<string, unknown>>(),
    settings: { content: null as unknown, version: 0 },
    unexpected: [] as string[],
  };
  const currentRecipientFingerprint = computeContentPublicKeyFingerprint(await deriveAccountXWingDraft11PublicKey(account.contentRoot));
  const app = fastify();
  let origin = '';
  const features = (authenticated: boolean) => ({
    features: {},
    capabilities: { serverIdentity: { serverIdentityId: state.servedHome } },
    ...(!authenticated || state.authenticatedDescriptor !== 'missing' ? {
      homeConnectionDescriptor: {
        v: 1, homeServerIdentityId: state.servedHome, canonicalServerUrl: state.canonicalOrigin ?? origin,
        revision: authenticated && state.authenticatedDescriptor === 'stale' ? 1 : state.descriptorRevision,
        endpoints: [{ kind: 'https', url: origin }],
      },
    } : {}),
  });
  app.get('/v1/features', async () => {
    state.publicFeatureReads += 1;
    return features(false);
  });
  app.get('/v1/features/authenticated', async () => features(true));
  app.post('/v1/auth/challenge', async () => {
    const now = Date.now();
    return { challengeId: `ch-${state.signIns}`, nonce: randomBytes(32).toString('base64'), issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(), audience: { serverIdentityId: state.challengeHome ?? state.servedHome, origin: state.challengeOrigin ?? state.canonicalOrigin ?? origin } };
  });
  app.post('/v1/auth', async request => {
    state.signIns += 1;
    // The Home mints the credential kind the signed request asks for.
    const provenance = (request.body as { credentialKind?: string }).credentialKind === 'terminal'
      ? { v: 1, kind: 'terminal', authority: 'account_automation' } : { v: 1, kind: 'account', authority: 'present_user' };
    return { success: true, token: `e30.${Buffer.from(JSON.stringify({ sub: accountId, sid: `sign-in-${new URL(origin).port}-${state.signIns}`,
      provenance })).toString('base64url')}.sig` };
  });
  app.post('/v1/account/sign-ins/logout', async () => ({ status: 'signed_out' }));
  app.get('/v1/account/encryption', async () => ({ mode: 'e2ee', updatedAt: 1 }));
  const currentness = () => state.phase === 'replaced' ? account.currentness : account.originalCurrentness;
  app.get('/v1/account/encryption/currentness', async () => { state.currentnessReads += 1; return currentness(); });
  app.post(ACCOUNT_RECOVERY_HISTORY_PATH_V1, async (request, reply) => {
    state.historyReads += 1;
    if (state.phase !== 'replaced' || (request.body as { homeId?: string }).homeId !== homeId) return reply.code(404).send({});
    if (state.historyStatus !== 200) return reply.code(state.historyStatus).send({});
    return account.history;
  });
  app.post('/v1/machines', async (request, reply) => {
    const body = request.body as Record<string, unknown> & { id: string; rePairSignIn?: boolean };
    const incumbent = state.machines.get(body.id);
    // The Home's registration rule: a sent content key must match the claimed fingerprint, and a Machine keeps the
    // first fingerprint it was registered with (only an App approve-again after a key replacement may move it).
    const sentKey = typeof body.contentPublicKey === 'string'
      ? computeContentPublicKeyFingerprint(new Uint8Array(Buffer.from(body.contentPublicKey, 'base64'))) : null;
    const claimed = typeof body.contentPublicKeyFingerprint === 'string' ? body.contentPublicKeyFingerprint : sentKey;
    const kept = state.machineFingerprints.get(body.id) ?? null;
    const approvedAgain = kept !== null && body.rePairSignIn === true && state.phase === 'replaced' && claimed === currentRecipientFingerprint;
    if ((sentKey && claimed !== sentKey) || (kept && claimed && kept !== claimed && !approvedAgain)) {
      return reply.code(400).send({ error: 'invalid-params', reason: 'content_public_key_fingerprint_mismatch' });
    }
    if ((!kept || approvedAgain) && claimed) state.machineFingerprints.set(body.id, claimed);
    const row = incumbent ?? { id: body.id, managedMachineRef: null, metadata: body.metadata ?? null, metadataVersion: 1,
      daemonState: body.daemonState ?? null, daemonStateVersion: body.daemonState ? 1 : 0,
      dataEncryptionKey: body.dataEncryptionKey ?? null, installationId: body.installationId ?? null,
      installationPublicKey: body.installationPublicKey ?? null, active: true, activeAt: 1, createdAt: 1, updatedAt: 1, seq: 1 };
    state.machines.set(body.id, row);
    return { machine: row, ...(body.rePairSignIn ? { machineSignInRePair: true } : {}) };
  });
  app.get('/v1/machines/:machineId', async (request, reply) => {
    const row = state.machines.get((request.params as { machineId: string }).machineId);
    return row ? { machine: row } : reply.code(404).send({ error: 'not_found' });
  });
  app.get('/v1/machines/:machineId/content-key/transition', async (request, reply) => {
    const row = state.machines.get((request.params as { machineId: string }).machineId);
    const { signedXWingRecipient, recipientEd25519Pk } = state.transitionRecipient === 'other' ? account.originalCurrentness : currentness();
    return row ? { machine: row, accountRecipient: { signedXWingRecipient, recipientEd25519Pk } } : reply.code(404).send({ error: 'not_found' });
  });
  app.post('/v1/machines/:machineId/content-key/transition', async (request, reply) => {
    const { machineId, expected, next } = MachineContentKeyTransitionInputV1Schema.parse(request.body);
    state.transitionPosts += 1;
    const stored = state.machines.get(machineId);
    if (!stored) return reply.code(404).send({ error: 'not_found' });
    // The other writer's commit keeps the Machine's key and bumps its versions.
    const row = state.transition === 'concurrent'
      ? { ...stored, metadataVersion: Number(stored.metadataVersion) + 1, daemonStateVersion: Number(stored.daemonStateVersion) + 1 } : stored;
    state.machines.set(machineId, row);
    const current = { dataEncryptionKey: row.dataEncryptionKey, metadataVersion: row.metadataVersion, daemonStateVersion: row.daemonStateVersion };
    if (!isDeepStrictEqual(expected, current)) return { kind: 'conflict', current };
    const machine = { ...row, ...next, metadataVersion: expected.metadataVersion + 1, daemonStateVersion: expected.daemonStateVersion + 1 };
    state.machines.set(machineId, machine);
    return { kind: 'committed', machine };
  });
  app.post('/v1/artifacts', async request => {
    const { id, header, body, dataEncryptionKey, provenance, provenanceDataEncryptionKey } = request.body as Record<string, string>;
    const row = { id, header, body, dataEncryptionKey, provenance, provenanceDataEncryptionKey, ownerAccountId: accountId, access: 'owner',
      encryptionMode: 'e2ee', publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    state.artifacts.set(id!, row);
    return row;
  });
  app.get('/v1/artifacts/:artifactId', async (request, reply) =>
    state.artifacts.get((request.params as { artifactId: string }).artifactId) ?? reply.code(404).send({}));
  // The owner's own census: no other recipient is owed an envelope.
  app.get('/v1/artifacts/:artifactId/access/recipients', async (request, reply) => {
    const { artifactId } = request.params as { artifactId: string };
    const row = state.artifacts.get(artifactId);
    return row ? { artifactId, ownerAccountId: row.ownerAccountId, access: row.access, encryptionMode: row.encryptionMode,
      dataEncryptionKey: row.dataEncryptionKey, callerDataEncryptionKey: row.dataEncryptionKey, recipients: [] } : reply.code(404).send({});
  });
  app.get('/v2/account/settings', async () => state.settings);
  app.post('/v2/account/settings', async request => {
    const { content, expectedVersion } = request.body as { content: unknown; expectedVersion: number };
    if (expectedVersion !== state.settings.version) {
      return { success: false, error: 'version-mismatch', currentVersion: state.settings.version, currentContent: state.settings.content };
    }
    state.settings = { content, version: expectedVersion + 1 };
    return { success: true, version: state.settings.version };
  });
  app.setNotFoundHandler(async (request, reply) => {
    state.unexpected.push(`${request.method} ${request.url.split('?')[0]}`);
    return reply.code(404).send({ error: 'not_found' });
  });
  origin = await app.listen({ port: 0, host: '127.0.0.1' });
  return { origin, state, close: () => app.close() };
}
