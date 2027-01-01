import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { createAccountPqEnrollmentSigningInput, createAccountPqPossessionSigningInput } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveEd25519KeyPair, signEd25519Message } from '@happier-dev/protocol/crypto/ed25519';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import type { ResourceCurrentAccountRecipientV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { decodeBase64, encodeBase64, encrypt, getRandomBytes } from '@/api/encryption';
import { addSessionInitialAccessShareStatement, buildSessionInitialAccessCreateFields, materializeSessionInitialAccessCreateFields, prepareSessionInitialAccessDataKeyEnvelopes } from './sessionCreationInitialAccess';

const holder = tweetnacl.box.keyPair();
const credentials = { token: 'token', encryption: { type: 'dataKey' as const, publicKey: holder.publicKey, machineKey: holder.secretKey } };
const sessionKey = new Uint8Array(32).fill(41);
/** The returned row as the Home serves it; its key envelope and metadata are the Home's claim. */
const returnedRow = (servedKey: Uint8Array | null, metadata: string, metadataLayoutVersion = 1) => ({
  id: 'created', metadataLayoutVersion, metadata,
  dataEncryptionKey: servedKey
    ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: servedKey, recipientPublicKey: holder.publicKey, randomBytes: getRandomBytes }))
    : null,
});

it('admits initial sharing through each hosted Session policy and the Home enabled bit', async () => {
  const previous = process.env.HAPPIER_BUILD_FEATURES_DENY;
  process.env.HAPPIER_BUILD_FEATURES_DENY = 'sharing.session';
  const read = (environment: NodeJS.ProcessEnv, serverEnabled = true) => runAddedHostedSession({
    environment, workingDirectory: '/session', end: () => {},
  }, async () => {
    await Promise.resolve();
    try {
      return buildSessionInitialAccessCreateFields({ primaryTeamId: 'team-a' }, {
        status: 'ready', provenance: 'authenticated', features: FeaturesResponseSchema.parse({
          features: { sharing: { session: { enabled: serverEnabled } } }, capabilities: {},
        }),
      });
    } catch (error) {
      if (error instanceof Error && 'code' in error) return error.code;
      throw error;
    }
  });
  try {
    expect(await Promise.all([read({}), read({ HAPPIER_BUILD_FEATURES_DENY: 'sharing.session' }), read({}, false)]))
      .toEqual([{ primaryTeamId: 'team-a' }, 'session_access_sharing_unavailable', 'session_access_sharing_unavailable']);
  } finally {
    if (previous === undefined) delete process.env.HAPPIER_BUILD_FEATURES_DENY;
    else process.env.HAPPIER_BUILD_FEATURES_DENY = previous;
  }
});

describe('Session creation share statement', () => {
  const grants = [
    { subject: { kind: 'team' as const, teamId: 'team-a' }, accessLevel: 'view' as const, canApprovePermissions: false },
    { subject: { kind: 'group' as const, teamId: 'team-b', groupId: 'group' }, accessLevel: 'view' as const, canApprovePermissions: false },
    { subject: { kind: 'account' as const, accountId: 'direct' }, accessLevel: 'view' as const, canApprovePermissions: false },
  ];

  it('states every recipient of an E2EE create', () => {
    expect(addSessionInitialAccessShareStatement({ path: '/work' }, { primaryTeamId: 'team-a', initialAccess: { grants } }, 'e2ee'))
      .toEqual({ path: '/work', teamShareStatementV1: { v: 1, teamIds: ['team-a', 'team-b'], accountIds: ['direct'] } });
  });

  it.each([
    ['Plain', { initialAccess: { grants } }, 'plain'],
    ['private E2EE', {}, 'e2ee'],
  ] as const)('states nothing for a %s create', (_case, fields, mode) => {
    expect(addSessionInitialAccessShareStatement({ path: '/work' }, fields, mode)).toEqual({ path: '/work' });
  });
});

describe('Session envelope scope refusal', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  it.each([
    { payload: { error: 'credential_scope_denied' }, code: 'credential_scope_denied' },
    { payload: { error: 'credential_scope_denied', details: {} }, code: 'credential_scope_denied' },
    { payload: { error: 'credential_scope_denied', unknownTransitFact: true }, code: 'credential_scope_denied' },
    { payload: { error: 'credential_scope_denied', requestId: 42 }, code: 'not_authenticated' },
  ])('preserves the typed scope refusal: $code', async ({ payload, code }) => {
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 403, data: payload });
    await expect(prepareSessionInitialAccessDataKeyEnvelopes({
      fields: { initialAccess: { grants: [{ subject: { kind: 'team', teamId: 'team' }, accessLevel: 'view', canApprovePermissions: false }] } },
      sessionId: 'same', sessionEncryptionMode: 'e2ee', credentials,
      session: returnedRow(sessionKey, encodeBase64(encrypt(sessionKey, 'dataKey', { v: 1 }))),
      token: 'token', serverHttpBaseUrl: 'http://envelopes.test',
    })).rejects.toMatchObject({ code, status: 403 });
  });
});

it('names every ineligible Account from the existing encrypted recipient preparation calls', async () => {
  const subjects = ['first-reader', 'second-reader'].map(accountId => ({ kind: 'account' as const, accountId }));
  const post = vi.spyOn(axios, 'post').mockResolvedValue({
    status: 400,
    data: { error: 'session_access_subject_ineligible' },
  });
  try {
    const preparation = materializeSessionInitialAccessCreateFields({
      fields: { primaryTeamId: null, initialAccess: { grants: subjects.map(subject => ({
        subject, accessLevel: 'view', canApprovePermissions: false,
      })) } },
      sessionEncryptionMode: 'e2ee',
      sessionDataKey: sessionKey,
      token: 'token',
      serverHttpBaseUrl: 'http://envelopes.test',
    });
    await expect(preparation).rejects.toMatchObject({
      code: 'session_access_subject_ineligible', ineligibleSubjects: subjects,
    });
    expect(post.mock.calls.map(([, body]) => body)).toEqual([
      { recipientAccountId: 'first-reader', primaryTeamId: null },
      { recipientAccountId: 'second-reader', primaryTeamId: null },
    ]);
  } finally {
    post.mockRestore();
  }
});

describe('Session creation recipient pass key binding', () => {
  afterEach(() => {
    resetServerFeaturesClientForTests();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const member = { content: tweetnacl.box.keyPair(), signing: tweetnacl.sign.keyPair() };
  const owedPage = { status: 'required', summary: { prepared: 1, pending: 0, invalid: 0, recipientKeyUnavailable: 0 }, nextCursor: null,
    items: [{ recipientAccountId: 'member', envelopeState: 'missing', contentKey: { status: 'available',
      accountSigningPublicKey: Buffer.from(member.signing.publicKey).toString('hex'), contentPublicKey: encodeBase64(member.content.publicKey),
      contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
        accountSigningSecretKey: member.signing.secretKey, contentPublicKey: member.content.publicKey })) } }] };
  const runPass = (session: ReturnType<typeof returnedRow>, currentRecipient?: ResourceCurrentAccountRecipientV1) => {
    const page = currentRecipient ? { ...owedPage, items: owedPage.items.map(item => ({ ...item, currentRecipient })) } : owedPage;
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: page });
    const sealed: string[] = [];
    vi.spyOn(axios, 'patch').mockImplementation(async (_url: string, body: unknown) => {
      sealed.push(...(body as { entries: Array<{ encryptedDataKey: string }> }).entries.map(entry => entry.encryptedDataKey));
      return { status: 200, data: { appliedCount: sealed.length } };
    });
    const result = prepareSessionInitialAccessDataKeyEnvelopes({ fields: { primaryTeamId: 'team-1' }, sessionId: 'created',
      sessionEncryptionMode: 'e2ee', credentials, session, token: 'token', serverHttpBaseUrl: 'http://envelopes.test' });
    return { result, sealed };
  };

  it.each([
    { unavailable: false, outcome: 'seals the returned Session key for the Team member' },
    { unavailable: true, outcome: 'finishes creation when the Home identity probe returns 503' },
  ])('$outcome', async ({ unavailable }) => {
    const session = returnedRow(sessionKey, encodeBase64(encrypt(sessionKey, 'dataKey', { v: 1, teamShareStatementV1: { v: 1, teamIds: ['team-1'] } })));

    const recipient = await createXWingDraft11Recipient(getRandomBytes(32));
    const signingSeed = getRandomBytes(32);
    const incumbent = deriveEd25519KeyPair(getRandomBytes(32));
    const binding = { v: 1 as const, homeId: 'srv_home', accountId: 'member', predecessorInstallations: [],
      ed25519Pk: encodeBase64(incumbent.publicKey, 'base64url'),
      mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url'),
      xWingDraft11Pk: encodeBase64(recipient.publicKey, 'base64url') };
    vi.stubGlobal('fetch', vi.fn(async () => unavailable
      ? Response.json({}, { status: 503 })
      : Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: binding.homeId } } })));
    const pass = runPass(session, {
      recipientEd25519Pk: binding.ed25519Pk,
      signedXWingRecipient: { binding,
        incumbentSignature: encodeBase64(signEd25519Message(createAccountPqEnrollmentSigningInput(binding), incumbent.secretKey), 'base64url'),
        possessionSignature: encodeBase64(await signAccountMlDsa65(
          createAccountPqPossessionSigningInput(binding), signingSeed, getRandomBytes,
        ), 'base64url'),
      },
    });
    await pass.result;
    if (unavailable) {
      expect(pass.sealed).toEqual([]);
      return;
    }
    const kem = await loadXWingDraft11();
    expect(pass.sealed.map(envelope => openEncryptedDataKeyEnvelopeV1({
      envelope: decodeBase64(envelope), recipient, kem, purpose: 'session',
    }))).toEqual([sessionKey]);
  });

  const foreignResourceKey = new Uint8Array(32).fill(0x5a);
  it.each([
    ['another resource\'s key with metadata it cannot open', returnedRow(foreignResourceKey,
      encodeBase64(encrypt(new Uint8Array(32).fill(1), 'dataKey', { v: 1 })))],
    ['another resource\'s key with its own non-Session content', returnedRow(foreignResourceKey,
      encodeBase64(encrypt(foreignResourceKey, 'dataKey', { host: 'alice', platform: 'linux' })))],
    ['no key envelope, which must not fall back to Account key material', returnedRow(null,
      encodeBase64(encrypt(holder.secretKey, 'dataKey', { v: 1 })))],
  ])('seals no key when the create response carries %s', async (_case, session) => {
    const pass = runPass(session);
    await expect(pass.result).rejects.toMatchObject({ code: 'session_data_key_unavailable' });
    expect(pass.sealed).toEqual([]);
  });
});
