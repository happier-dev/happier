import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import fastify, { type FastifyInstance } from 'fastify';
import tweetnacl from 'tweetnacl';
import { AccountSelfProfileV1Schema } from '@happier-dev/protocol/account/profile';
import { computeAccountEncryptionMigrateKeyFingerprintV1, convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1, computeAccountRecoveryHistoryDigestV1, createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { ACCOUNT_ENCRYPTION_SEAL_QUERY_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { sealAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { MachineContentRootUpgradeOperationV1Schema, type MachineContentRootUpgradeSlotV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import { verifyMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { MachineContentKeyTransitionInputV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { SessionExternalIdentityClaimRequestV1Schema, SessionLookupByTagsRequestV2Schema,
  SessionLookupByTagsResponseV2Schema, V2SessionMessageResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { PrepareSessionGrantRecipientRequestV1Schema } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { PatchSessionDataKeyEnvelopesV1Schema, type PatchSessionDataKeyEnvelopesV1 } from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import { SessionMetadataTuplePatchSuccessV1Schema, SessionMetadataTuplePatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import {
  LegacyHostSessionSystemRecordUpsertRequestSchema,
  LegacyHostSessionSystemRecordUpsertResponseSchema,
} from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes';
import {
  SESSION_SUBAGENT_CUSTODY_CAPABILITY_V1,
  SESSION_SUBAGENT_CUSTODY_RECEIPT_RETENTION_MS,
  SESSION_SUBAGENT_CUSTODY_SUMMARY_PAGE_SIZE,
  SessionSubagentCustodyMutationRequestV1Schema,
  type SessionSubagentCustodyContentRecordV1,
} from '@happier-dev/protocol/sessions/subagents/durableCustodyV1';
import { PendingActivationAuthorizationV1Schema, PendingActivationFailureRequestV1Schema } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { SessionOrganizationSnapshotResponseSchema } from '@happier-dev/protocol/sessions/organization/snapshot';

import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { createReplayMessagesPage } from '@/session/replay/replayMessagesFixture.testkit';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { readBundledPluginAvailabilityHttpFixture } from '@/plugins/testkit/bundledPluginAvailabilityHttpFixture';
import { emptyAccountSettingsHistoryCaptureResponse } from '@/settings/accountSettings/emptyAccountSettingsHistoryCapture.testkit';
import { createAccountEncryptionCurrentnessFixture, createCompactSessionListRowFixture, createSessionReadBatchResponseFixture, type SessionRecordFixture,
  createCurrentSessionProjectionRecordFixture, createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';

/** Everything that selects a Home or a sign-in in a CLI process's environment; a new process starts without them. */
export const CLI_HOME_SELECTION_ENV_KEYS = ['HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL',
  'HAPPIER_WEBAPP_URL', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_API_TOKEN'] as const;

const wire = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');

/** The revision the Home serves for every Session Item record it stores. */
export const REPLACED_HOME_RECORD_REVISION = 'ssr1.AAAACHN5c3JlY18xAAAAAQ';

/**
 * An Account whose recovery key was replaced twice, as its Home serves it afterwards: the history capsule and
 * binding are sealed and signed by the same Protocol owners the rotation writer uses, and currentness carries the
 * signed seal recipient for the current root. `originalCurrentness` is what the same Home served before the first
 * replacement.
 */
export async function createTwiceReplacedRecoveryAccount(input: Readonly<{ homeId: string; accountId: string; firstKeyByte?: number }>) {
  const { homeId, accountId, firstKeyByte = 31 } = input;
  const [original, middle, current] = [0, 1, 2].map(offset => firstKeyByte + offset).map(fill => new Uint8Array(32).fill(fill)) as [Uint8Array, Uint8Array, Uint8Array];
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
  const originalRecipient = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
    homeId, accountId, recoverySecret: original, randomBytes: tweetnacl.randomBytes,
  });
  const originalCurrentness = { ...common,
    signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(tweetnacl.sign.keyPair.fromSeed(original).publicKey),
    signedXWingRecipient: originalRecipient, recipientEd25519Pk: originalRecipient.binding.ed25519Pk };
  return { original, middle, current, contentRoot, locator, legacyContentKey, history, currentness, originalCurrentness };
}

type ReplacedAccount = Awaited<ReturnType<typeof createTwiceReplacedRecoveryAccount>>;

/**
 * The Home of that Account as a real HTTP server: sign-in challenge and redemption, currentness and the signed recovery
 * history (both counted), Machine registration and content-key transition, Account Settings, Artifacts, Session rows
 * (one by id; listed ordinary, `/active` or `/archived`, newest first, paged by `limit` and an offset `cursor`; or by
 * read-batch) with their transcripts (backward by `beforeSeq`, forward by
 * `afterSeq`, filtered by `role`/`roles`), and Session creation, which records the body and answers 503 so a test stops at the Home's creation boundary, Session Item records
 * (read by address, written by the Board upsert) and historical transcript imports. With `creation: 'commit'` the Home
 * instead commits the sent row (get-or-create by tag) and serves what a committed child needs: its Machine access-key
 * binding, its organisation placement and the owner metadata tuple CAS. The tag index (lookup by creation tag or recorded
 * external identity), the external-identity claim and an empty Account KV serve external-session linking.
 * `features` is the feature payload it publishes. Records are
 * stored as the real writers send them. `phase` selects what the Home served before or after the replacements.
 * Proofs are not verified; the Account's records are the inputs under test.
 */
export async function startReplacedRecoveryHome(input: Readonly<{ homeId: string; accountId: string; account: ReplacedAccount; configure?: (app: FastifyInstance) => void }>) {
  const { homeId, accountId, account } = input;
  const state = {
    phase: 'replaced' as 'original' | 'replaced',
    /** `plain`: the Account stopped encrypting; its Home then names no key, and still serves the signed history. */
    mode: 'e2ee' as 'e2ee' | 'plain',
    servedHome: homeId,
    canonicalOrigin: null as string | null,
    descriptorRevision: 1,
    authenticatedDescriptor: 'current' as 'current' | 'missing' | 'stale',
    challengeOrigin: null as string | null,
    challengeHome: null as string | null,
    publicFeatureReads: 0,
    historyStatus: 200,
    historyReads: 0,
    exactSessionReads: [] as string[],
    sessionListReads: 0,
    disconnectHistory: false,
    /** The Home takes the history request and never answers it. */
    unansweredHistory: false,
    /** The Home takes this request of an owner key copy's reseal and never answers it. */
    unansweredReseal: null as null | 'recipient' | 'copy',
    onHistoryRead: undefined as (() => void) | undefined,
    onRePaired: undefined as (() => void) | undefined,
    currentnessStatus: 200,
    currentnessReads: 0,
    signIns: 0,
    machines: new Map<string, Record<string, unknown>>(),
    machineFingerprints: new Map<string, string>(),
    /** `other`: the transition snapshot serves a signed recipient that is not this Account's current one. */
    transitionRecipient: 'current' as 'current' | 'other',
    /** `concurrent`: another writer's transition commits first; this one gets the conflict. */
    transition: 'commit' as 'commit' | 'concurrent',
    transitionPosts: 0,
    /** Each Machine's confirmation that it holds the Account's current key; pairing it again asks for a new one. */
    machineConfirmations: new Map<string, MachineContentRootUpgradeSlotV1>(),
    rejectNewInstallationBinding: false,
    artifacts: new Map<string, Record<string, unknown>>(),
    settings: { content: null as unknown, version: 0 },
    sessions: new Map<string, Record<string, unknown>>(),
    messages: new Map<string, readonly Readonly<{ seq: number; createdAt: number; messageRole: 'user' | 'agent' | 'event'; content: unknown }>[]>(),
    /** Waiting message rows by Session id. */
    pending: new Map<string, readonly Record<string, unknown>[]>(),
    createdSessions: [] as Record<string, unknown>[],
    subagentRecords: new Map<string, SessionSubagentCustodyContentRecordV1>(),
    /** Session Item records by Session id, then local id; Board writes store theirs here. */
    sessionRecords: new Map<string, Map<string, Record<string, unknown>>>(),
    /** Owner key copies a writer resealed, as it sent them. */
    sessionKeyRefreshes: [] as (Readonly<{ sessionId: string }> & PatchSessionDataKeyEnvelopesV1)[],
    /** Historical transcript items each Session imported, as the writer sent them. */
    importedTranscript: new Map<string, unknown[]>(),
    /** `refuse`: creation answers 503. `commit`: creation commits the sent row and answers with it. */
    creation: 'refuse' as 'refuse' | 'commit',
    /** The feature payload the Home publishes; an ordinary Home publishes no gates. */
    features: {} as Record<string, unknown>,
    /** Machine access-key bindings by `${sessionId}/${machineId}`, as the binding writer sent them. */
    accessKeys: new Map<string, string>(),
    /** Every bearer token a request carried. */
    bearers: new Set<string>(),
    /** Tokens of sign-ins that were signed out; the Home refuses them. */
    signedOut: new Set<string>(),
    unexpected: [] as string[],
  };
  const currentRecipientFingerprint = computeContentPublicKeyFingerprint(await deriveAccountXWingDraft11PublicKey(account.contentRoot));
  const app = fastify();
  app.addHook('onRequest', async (request, reply) => {
    const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    if (bearer) state.bearers.add(bearer);
    if (bearer && state.signedOut.has(bearer)) return reply.code(401).send({ error: 'invalid_token' });
  });
  let origin = '';
  const features = (authenticated: boolean) => ({
    features: state.features,
    capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: state.servedHome } },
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
  const listAvailabilityPath = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'];
  app.post(listAvailabilityPath, async request => readBundledPluginAvailabilityHttpFixture(listAvailabilityPath, request.body));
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
  // The sign-in for work on another person's computer names that computer and carries no key.
  app.post(ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1, async request => ({ token: `e30.${Buffer.from(JSON.stringify({
    sub: accountId, provenance: { v: 1, kind: 'account', authority: 'present_user' },
    extras: { sid: 'other-computer', otherComputer: { v: 1, machineId: (request.body as { machineId: string }).machineId } },
  })).toString('base64url')}.sig` }));
  // This Home issues no refresh credentials, as Homes released before them answer.
  app.post(ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1, async (_request, reply) => reply.code(404).send({ error: 'not_found' }));
  app.post('/v1/account/sign-ins/logout', async request => {
    const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    if (bearer) state.signedOut.add(bearer);
    return { status: 'signed_out' };
  });
  app.get('/v1/account/encryption', async () => ({ mode: 'e2ee', updatedAt: 1 }));
  const currentness = () => state.mode === 'plain' ? createAccountEncryptionCurrentnessFixture({ mode: 'plain' })
    : state.phase === 'replaced' ? account.currentness : account.originalCurrentness;
  app.get('/v1/account/encryption/currentness', async (request, reply) => {
    state.currentnessReads += 1;
    if (state.unansweredReseal === 'recipient' && request.url.endsWith(ACCOUNT_ENCRYPTION_SEAL_QUERY_V1)) { reply.hijack(); return; }
    if (state.currentnessStatus !== 200) return reply.code(state.currentnessStatus).send({});
    return currentness();
  });
  app.post(ACCOUNT_RECOVERY_HISTORY_PATH_V1, async (request, reply) => {
    state.historyReads += 1;
    state.onHistoryRead?.();
    if (state.unansweredHistory) { reply.hijack(); return; }
    if (state.disconnectHistory) {
      reply.hijack();
      reply.raw.destroy();
      return;
    }
    if (state.phase !== 'replaced' || (request.body as { homeId?: string }).homeId !== homeId) return reply.code(404).send({});
    if (state.historyStatus !== 200) return reply.code(state.historyStatus).send({});
    return account.history;
  });
  app.post('/v1/machines', async (request, reply) => {
    const body = request.body as Record<string, unknown> & { id: string; rePairSignIn?: boolean };
    const incumbent = state.machines.get(body.id);
    // The Home's registration rule: a sent content key must match the claimed fingerprint, and a Machine keeps the
    // first fingerprint it was registered with. After a key replacement a re-pair may move it, with an installation
    // binding signed by the Account's current key.
    const sentKey = typeof body.contentPublicKey === 'string'
      ? computeContentPublicKeyFingerprint(new Uint8Array(Buffer.from(body.contentPublicKey, 'base64'))) : null;
    const claimed = typeof body.contentPublicKeyFingerprint === 'string' ? body.contentPublicKeyFingerprint : sentKey;
    const kept = state.machineFingerprints.get(body.id) ?? null;
    const installationBinding = body.installationBinding === undefined ? undefined : await verifyMachineInstallationBindingV1({
      binding: body.installationBinding, accountMlDsa65Pk: currentness().signedXWingRecipient?.binding.mlDsa65Pk ?? '',
      expected: { v: 1, homeId, accountId, machineId: body.id, installationId: String(body.installationId),
        installationMlDsa65Pk: String(body.installationMlDsa65PublicKey), installationXWingPk: String(body.installationXWingPublicKey) },
    });
    if (!incumbent && body.installationBinding !== undefined && (!installationBinding || state.rejectNewInstallationBinding)) {
      return reply.code(400).send({ error: 'invalid-params', reason: 'machine_installation_binding_invalid' });
    }
    const approvedAgain = kept !== null && body.rePairSignIn === true && state.phase === 'replaced'
      && claimed === currentRecipientFingerprint && !!installationBinding;
    if ((sentKey && claimed !== sentKey) || (kept && claimed && kept !== claimed && !approvedAgain)) {
      return reply.code(400).send({ error: 'invalid-params', reason: 'content_public_key_fingerprint_mismatch' });
    }
    if ((!kept || approvedAgain) && claimed) state.machineFingerprints.set(body.id, claimed);
    const row = { ...(incumbent ?? { id: body.id, managedMachineRef: null, metadata: body.metadata ?? null, metadataVersion: 1,
      daemonState: body.daemonState ?? null, daemonStateVersion: body.daemonState ? 1 : 0,
      dataEncryptionKey: body.dataEncryptionKey ?? null, installationId: body.installationId ?? null,
      installationPublicKey: body.installationPublicKey ?? null, installationMlDsa65PublicKey: body.installationMlDsa65PublicKey ?? null, active: true, activeAt: 1, createdAt: 1, updatedAt: 1, seq: 1 }),
      contentPublicKeyFingerprint: state.machineFingerprints.get(body.id) ?? null,
      ...(installationBinding ? { installationBinding } : {}) };
    state.machines.set(body.id, row);
    if (body.rePairSignIn) {
      state.machineConfirmations.delete(body.id);
      state.onRePaired?.();
    }
    return { machine: row, ...(body.rePairSignIn ? { machineSignInRePair: true } : {}) };
  });
  app.get('/v1/machines/:machineId', async (request, reply) => {
    const row = state.machines.get((request.params as { machineId: string }).machineId);
    return row ? { machine: row } : reply.code(404).send({ error: 'not_found' });
  });
  app.get('/v1/machines/:machineId/content-root-upgrade', async request => ({ enrollment: currentness().signedXWingRecipient,
    slot: state.machineConfirmations.get((request.params as { machineId: string }).machineId) ?? null }));
  app.post('/v1/machines/:machineId/content-root-upgrade', async (request, reply) => {
    const operation = MachineContentRootUpgradeOperationV1Schema.parse(request.body);
    if (operation.op !== 'acknowledge' || !('ack' in operation)) return reply.code(409).send({});
    state.machineConfirmations.set((request.params as { machineId: string }).machineId, { phase: 'ready', request: operation.request,
      acknowledgement: operation.ack, installationSignature: operation.installationSignature });
    return { phase: 'ready' };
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
    // After a replacement the Home moves a key only for a Machine that confirmed the current Account key.
    if (state.phase === 'replaced' && !state.machineConfirmations.has(machineId)) {
      return { kind: 'refused', code: 'encryption_material_unavailable' };
    }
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
  app.get('/v2/sessions/:sessionId', async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };
    state.exactSessionReads.push(sessionId);
    const session = state.sessions.get(sessionId);
    return session ? { session } : reply.code(404).send({});
  });
  // Session lists serve compact rows and the read-batch their documents, both through the wire-schema fixtures the
  // CLI's list and batch readers parse.
  const storedSessions = () => [...state.sessions.values()].map(session => session as SessionRecordFixture);
  const listPage = (selected: (session: SessionRecordFixture) => boolean) => async (request: { query: unknown }) => {
    state.sessionListReads += 1;
    const query = request.query as { cursor?: string; limit?: string };
    const rows = storedSessions().filter(selected)
      .sort((left, right) => right.updatedAt - left.updatedAt || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0));
    const offset = query.cursor === undefined ? 0 : Number(query.cursor);
    const end = query.limit === undefined ? rows.length : offset + Number(query.limit);
    const hasNext = end < rows.length;
    return { sessions: rows.slice(offset, end).map(createCompactSessionListRowFixture), nextCursor: hasNext ? String(end) : null, hasNext };
  };
  app.get('/v2/sessions', listPage(session => session.archivedAt == null));
  app.get('/v2/sessions/active', listPage(session => session.active === true && session.archivedAt == null));
  app.get('/v2/sessions/archived', listPage(session => session.archivedAt != null));
  app.post('/v2/sessions/read-batch', async request => createSessionReadBatchResponseFixture({ request: request.body,
    sessions: storedSessions() }));
  // The tag index: rows whose creation tag, or (when asked) recorded external identity, is one of the requested tags.
  app.post('/v2/sessions/lookup-by-tags', async request => {
    const { tags, matchExternalIdentity } = SessionLookupByTagsRequestV2Schema.parse(request.body);
    const has = (value: unknown) => typeof value === 'string' && tags.includes(value);
    const matched = [...state.sessions.values()].filter(session => has(session.tag)
      || (matchExternalIdentity === true && has(session.externalIdentityTag)));
    return SessionLookupByTagsResponseV2Schema.parse({ sessions: matched, ...(matchExternalIdentity ? {
      externalIdentities: matched.map(session => ({ sessionId: session.id,
        externalIdentityTag: session.externalIdentityTag ?? null, tagMatched: has(session.tag) })),
    } : {}) });
  });
  app.get('/v2/sessions/:sessionId/pending', async request => ({
    pending: state.pending.get((request.params as { sessionId: string }).sessionId) ?? [] }));
  app.post('/v2/sessions/:sessionId/pending/activation/fail', async request => {
    const { sessionId } = request.params as { sessionId: string };
    const body = PendingActivationFailureRequestV1Schema.parse(request.body);
    const activation = PendingActivationAuthorizationV1Schema.safeParse(state.sessions.get(sessionId)?.pendingActivationAuthorization);
    return { ok: true, didFail: activation.success && activation.data.status === 'waiting'
      && activation.data.requestId === body.requestId && activation.data.requestedAt === body.requestedAt };
  });
  app.get('/v1/sessions/:sessionId/messages', async (request, reply) => {
    const rows = state.messages.get((request.params as { sessionId: string }).sessionId);
    if (!rows) return reply.code(404).send({});
    const query = request.query as { beforeSeq?: string; afterSeq?: string; limit?: string; role?: string; roles?: string };
    const roles = query.roles?.split(',') ?? (query.role ? [query.role] : null);
    const forward = query.afterSeq !== undefined;
    const selected = rows.filter(row => (!roles || roles.includes(row.messageRole))
      && (query.beforeSeq === undefined || row.seq < Number(query.beforeSeq))
      && (!forward || row.seq > Number(query.afterSeq)))
      .sort((left, right) => forward ? left.seq - right.seq : right.seq - left.seq);
    const limit = query.limit === undefined ? selected.length : Number(query.limit);
    return createReplayMessagesPage({ messages: selected.slice(0, limit), hasMore: selected.length > limit,
      direction: forward ? 'forward' : 'backward' });
  });
  app.post('/v2/sessions/:sessionId/messages', async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };
    if (!state.sessions.has(sessionId)) return reply.code(404).send({});
    const body = request.body as { localId: string; messageRole: 'event'; content: unknown };
    const rows = state.messages.get(sessionId) ?? [];
    const seq = (rows.at(-1)?.seq ?? 0) + 1;
    const message = { id: body.localId, seq, localId: body.localId, createdAt: seq,
      messageRole: body.messageRole, content: SessionStoredMessageContentSchema.parse(body.content) };
    state.messages.set(sessionId, [...rows, message]);
    return V2SessionMessageResponseSchema.parse({ didWrite: true, message });
  });
  app.post('/v1/sessions', async (request, reply) => {
    state.createdSessions.push(request.body as Record<string, unknown>);
    if (state.creation === 'refuse') return reply.code(503).send({});
    // Get-or-create by tag: a reused tag rejoins its row; a new one commits exactly the sent tuple at version 0.
    type Row = Parameters<typeof createCurrentSessionProjectionRecordFixture>[0];
    const body = request.body as Pick<Row, 'dataEncryptionKey' | 'metadataLayoutVersion' | 'ownerMetadata' | 'encryptionMode'>
      & { tag: string; sharedMetadata: { ciphertext: string }; agentState: string | null };
    const existing = [...state.sessions.values()].find(session => session.tag === body.tag);
    if (existing) return { session: existing, created: false };
    const id = `created-${state.createdSessions.length}`;
    const session = { ...createCurrentSessionProjectionRecordFixture({ ...createSessionNotificationContextFixture(id),
      encryptionMode: body.encryptionMode ?? 'e2ee', dataEncryptionKey: body.dataEncryptionKey,
      metadataLayoutVersion: body.metadataLayoutVersion, metadata: body.sharedMetadata.ciphertext, metadataVersion: 0,
      ownerMetadata: body.ownerMetadata, agentState: body.agentState, agentStateVersion: 0 }), tag: body.tag };
    state.sessions.set(id, session);
    return { session, created: true };
  });

  // What a committed child needs from its Home: the Machine access-key binding, the organisation placement read and the
  // owner metadata tuple CAS, in the real routes' request and response shapes.
  app.get('/v1/access-keys/:sessionId/:machineId', async request => {
    const { sessionId, machineId } = request.params as { sessionId: string; machineId: string };
    const data = state.accessKeys.get(`${sessionId}/${machineId}`);
    return { accessKey: data === undefined ? null : { data, dataVersion: 1, machineEnvelope: null, createdAt: 1, updatedAt: 1 } };
  });
  app.post('/v1/access-keys/:sessionId/:machineId', async (request, reply) => {
    const { sessionId, machineId } = request.params as { sessionId: string; machineId: string };
    if (!state.sessions.has(sessionId)) return reply.code(404).send({ error: 'Session or machine not found' });
    if (state.accessKeys.has(`${sessionId}/${machineId}`)) return reply.code(409).send({ error: 'Access key already exists' });
    const { data } = request.body as { data: string };
    state.accessKeys.set(`${sessionId}/${machineId}`, data);
    return { success: true, accessKey: { data, dataVersion: 1, createdAt: 1, updatedAt: 1 } };
  });
  app.get('/v2/session-organization', async () => SessionOrganizationSnapshotResponseSchema.parse({ snapshot: {
    schemaVersion: 1, version: 0, pins: [], folders: [], folderAssignments: [], tags: [], tagAssignments: [], orderEntries: [], labels: [] } }));
  app.post('/v2/sessions/access-grants/list', async request => {
    const { recipientAccountId } = PrepareSessionGrantRecipientRequestV1Schema.parse(request.body);
    return { kind: 'unavailable', recipientAccountId, reason: 'encryption_setup_required' };
  });
  app.patch('/v2/sessions/:sessionId/data-key/envelopes', async (request, reply) => {
    if (state.unansweredReseal === 'copy') { reply.hijack(); return; }
    const { sessionId } = request.params as { sessionId: string };
    const patch = PatchSessionDataKeyEnvelopesV1Schema.parse(request.body);
    state.sessionKeyRefreshes.push({ sessionId, ...patch });
    const stored = state.sessions.get(sessionId);
    const own = patch.entries.find(entry => entry.recipientAccountId === accountId);
    if (stored && patch.expectedOwnerDataEncryptionKey !== undefined
      && patch.expectedOwnerDataEncryptionKey !== stored.dataEncryptionKey) {
      return reply.code(409).send({ error: 'recipient_changed' });
    }
    if (stored && own) state.sessions.set(sessionId, { ...stored, dataEncryptionKey: own.encryptedDataKey });
    return { appliedCount: 1 };
  });
  app.patch('/v2/sessions/:sessionId', async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };
    const row = state.sessions.get(sessionId);
    if (!row) return reply.code(404).send({});
    // The external-identity claim mode: at most one Session of the Account holds an identity, by record or creation tag.
    const claim = SessionExternalIdentityClaimRequestV1Schema.safeParse(request.body);
    if (claim.success) {
      const claimed = claim.data.externalIdentityTag;
      const held = row.externalIdentityTag;
      if (claim.data.keepExisting && typeof held === 'string' && held !== claimed) return { externalIdentity: 'kept', externalIdentityTag: held };
      if ([...state.sessions.entries()].some(([id, other]) => id !== sessionId
        && (other.externalIdentityTag === claimed || other.tag === claimed))) {
        return reply.code(409).send({ code: 'session_external_identity_conflict', reason: 'taken' });
      }
      state.sessions.set(sessionId, { ...row, externalIdentityTag: claimed });
      return { externalIdentity: held === claimed ? 'already_claimed' : typeof held === 'string' ? 'replaced' : 'claimed',
        externalIdentityTag: claimed };
    }
    const parsed = SessionMetadataTuplePatchV1Schema.safeParse(request.body);
    // This Home stores owner tuples only; other tuple modes are outside what it serves.
    if (!parsed.success || parsed.data.mode !== 'owner') return reply.code(400).send({ error: 'Invalid parameters' });
    const patch = parsed.data;
    if (row.metadataVersion !== patch.sharedMetadata.expectedVersion || row.agentStateVersion !== patch.agentState.expectedVersion
      || !isDeepStrictEqual(row.ownerMetadata, patch.expectedOwnerMetadata)) {
      return reply.code(409).send({ code: 'session_metadata_version_conflict', metadataLayoutVersion: 1,
        sharedMetadata: { version: row.metadataVersion }, agentState: { version: row.agentStateVersion } });
    }
    const agentStateChanged = row.agentState !== patch.agentState.ciphertext;
    const next = { ...row, metadataLayoutVersion: 1, metadata: patch.sharedMetadata.ciphertext,
      metadataVersion: patch.sharedMetadata.expectedVersion + 1, ownerMetadata: patch.ownerMetadata,
      ...(agentStateChanged ? { agentState: patch.agentState.ciphertext, agentStateVersion: patch.agentState.expectedVersion + 1 } : {}) };
    state.sessions.set(sessionId, next);
    return SessionMetadataTuplePatchSuccessV1Schema.parse({ success: true, metadataLayoutVersion: 1,
      sharedMetadata: { version: next.metadataVersion }, agentState: { version: next.agentStateVersion } });
  });

  // Session Item records and the historical transcript import, as the fork visual copy reads and writes them.
  app.get('/v2/sessions/:sessionId/system-records/record', async request => {
    const { sessionId } = request.params as { sessionId: string };
    const { localId } = request.query as { localId: string };
    return { record: state.sessionRecords.get(sessionId)?.get(localId) ?? null };
  });
  app.put('/v2/sessions/:sessionId/system-records', async request => {
    const { sessionId } = request.params as { sessionId: string };
    const body = LegacyHostSessionSystemRecordUpsertRequestSchema.parse(request.body);
    const time = new Date(9_000).toISOString();
    const response = LegacyHostSessionSystemRecordUpsertResponseSchema.parse({
      record: { ...body, id: body.localId, sessionId, createdAt: time, updatedAt: time },
    });
    const records = state.sessionRecords.get(sessionId) ?? new Map<string, Record<string, unknown>>();
    records.set(body.localId, response.record);
    state.sessionRecords.set(sessionId, records);
    return response;
  });
  app.get('/v2/sessions/:sessionId/subagents/custody/capability', async () => ({
    capability: SESSION_SUBAGENT_CUSTODY_CAPABILITY_V1,
    summaryPageSize: SESSION_SUBAGENT_CUSTODY_SUMMARY_PAGE_SIZE,
    receiptRetentionMs: SESSION_SUBAGENT_CUSTODY_RECEIPT_RETENTION_MS,
  }));
  app.get('/v2/sessions/:sessionId/subagents/custody', async request => {
    const { sessionId } = request.params as { sessionId: string };
    const { contentFor } = request.query as { contentFor?: string };
    const retained = state.subagentRecords.get(sessionId);
    if (!retained) return { records: [] };
    const { content: _content, ...summary } = retained;
    return { records: contentFor === undefined ? [summary] : contentFor === summary.subagentId ? [retained] : [] };
  });
  app.post('/v2/sessions/:sessionId/subagents/custody/mutations', async request => {
    const { sessionId } = request.params as { sessionId: string };
    const body = SessionSubagentCustodyMutationRequestV1Schema.parse(request.body);
    const record = { subagentId: body.subagentId, groupId: body.groupId, status: body.status, revision: (body.expectedRevision ?? -1) + 1, updatedAt: 1 };
    state.subagentRecords.set(sessionId, { ...record, content: body.content });
    return { record, replayed: false };
  });
  app.put('/v2/sessions/:sessionId/board', async request => {
    const { sessionId } = request.params as { sessionId: string };
    const { itemId, itemContent } = request.body as { itemId: string; itemContent: unknown };
    const records = state.sessionRecords.get(sessionId) ?? new Map<string, Record<string, unknown>>();
    records.set(itemId, { id: `record-${itemId}`, address: { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: itemId },
      content: itemContent, revision: REPLACED_HOME_RECORD_REVISION, createdAt: '2026-10-10T00:00:00.000Z', updatedAt: '2026-10-10T00:00:00.000Z' });
    state.sessionRecords.set(sessionId, records);
    return { operation: 'upsert_item', itemId, itemRevision: REPLACED_HOME_RECORD_REVISION, outcome: 'created' };
  });
  app.post('/v3/sessions/:sessionId/transcript/import', async request => {
    const { sessionId } = request.params as { sessionId: string };
    const { items } = request.body as { items: unknown[] };
    state.importedTranscript.set(sessionId, [...state.importedTranscript.get(sessionId) ?? [], ...items]);
    return { imported: items.length, cursor: items.length };
  });
  // An Account with no saved catalog or Project rows, as the Home serves it.
  app.get('/v1/account/entity-rows/*', async (request, reply) => {
    const empty = emptyAccountSettingsHistoryCaptureResponse(request.url.split('?')[0]!);
    if (empty) return empty.data;
    state.unexpected.push(`GET ${request.url.split('?')[0]}`);
    return reply.code(404).send({ error: 'not_found' });
  });
  // An Account with no Account KV rows: every key reads as absent.
  app.get('/v1/kv/:key', async (_request, reply) => reply.code(404).send({ error: 'Key not found' }));
  app.post('/v1/account/project-rows/list',async () => ({ status: 'listed', rows: [], coverage: 'complete' }));
  app.get('/v1/account/profile', async () => AccountSelfProfileV1Schema.parse({ id: accountId }));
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
  input.configure?.(app);
  origin = await app.listen({ port: 0, host: '127.0.0.1' });
  return { app, origin, state, close: () => app.close() };
}
