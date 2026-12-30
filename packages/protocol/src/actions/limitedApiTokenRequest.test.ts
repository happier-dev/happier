import tweetnacl from 'tweetnacl';
import { describe, expect, it } from 'vitest';

import { signApiTokenChildStatementV1, type ApiTokenChildStatementV1 } from '../auth/apiTokenChildStatementV1.js';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '../auth/apiTokenGrantSchemaV1.js';
import { deriveApiTokenProofKeyPairV1 } from '../crypto/apiTokenEncryptionAccess.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { createXWingDraft11Recipient } from '../crypto/xWingDraft11.js';
import { deriveApiTokenPermissionPublicKeyV1, signEmbedSessionRecipientBindingV2, type EmbedSessionRecipientBindingV2 } from '../embed/embedSessionRecipientBindingV2.js';
import { openMachineInstallationDataKeyEnvelopeV1 } from '../machines/identity/machineInstallationDataKeyV1.js';
import { SESSION_STATUS_GET_ACTION_ID_V1 } from './actionIds.js';
import { projectExternalActionMachineRuntimeDemandV1 } from './actionSpecs.js';
import { openExternalActionRequestV2, openExternalActionResponseV2, openLimitedApiTokenRequestV1, prepareExternalActionResponseV2,
  sealExternalActionRequestV2, sealLimitedApiTokenRequestV1 } from './externalActionEncryption.js';
import { admitAccountWritePolicy } from '../crypto/accountScopedCipher.js';

const contentRoot = new Uint8Array(32).fill(41);
const { randomBytes } = tweetnacl;
const projectMachineRuntimeDemand = projectExternalActionMachineRuntimeDemandV1;
const grant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.message.send'] } };
const nowMs = Date.parse('2026-12-24T00:00:00.000Z');
const binding = { serverIdentityId: 'srv_home', accountId: 'owner', credentialId: 'b3c8a1de-5b2f-4c61-9a53-0f3de6a6c001',
  actionId: 'session.message.send', requestId: 'request-1', target: { kind: 'session' as const, sessionId: 'session-1' } };
const input = { sessionId: 'session-1', message: 'continue' };

async function fixture() {
  const laptop = await createXWingDraft11Recipient(new Uint8Array(32).fill(7));
  const tower = await createXWingDraft11Recipient(new Uint8Array(32).fill(8));
  const recipientPublicKey = encodeBase64(tower.publicKey, 'base64url');
  const proof = deriveApiTokenProofKeyPairV1(new Uint8Array(32).fill(3));
  const statement: EmbedSessionRecipientBindingV2 = { v: 2, homeId: binding.serverIdentityId, accountId: binding.accountId,
    tokenId: binding.credentialId, recipientPublicKey, proofPublicKey: encodeBase64(proof.publicKey, 'base64url'), grant, expiresAt: null,
    computers: [
      { machineId: 'laptop', installationId: 'install-laptop', installationXWingPublicKey: encodeBase64(laptop.publicKey, 'base64url') },
      { machineId: 'tower', installationId: 'install-tower', installationXWingPublicKey: encodeBase64(tower.publicKey, 'base64url') },
    ] };
  const seal = (change: Partial<EmbedSessionRecipientBindingV2> = {}, options: Partial<Parameters<typeof sealLimitedApiTokenRequestV1>[0]> = {}) =>
    sealLimitedApiTokenRequestV1({ binding, input, randomBytes, projectMachineRuntimeDemand, nowMs, proofSecretKey: proof.secretKey,
      permissionPublicKey: deriveApiTokenPermissionPublicKeyV1(contentRoot), sessionDataKey: new Uint8Array(32).fill(4),
      recipientBinding: signEmbedSessionRecipientBindingV2({ payload: { ...statement, ...change }, contentRoot }), ...options });
  const computers = { laptop, tower };
  const openKey = async (envelope: NonNullable<Awaited<ReturnType<typeof seal>>>['envelope'], machineId: keyof typeof computers, requestId = binding.requestId) => {
    const installationId = `install-${machineId}`;
    const sealed = envelope.invocationKeys?.find(entry => entry.installationId === installationId);
    return sealed ? openMachineInstallationDataKeyEnvelopeV1({ envelope: decodeBase64(sealed.encryptedKey), installationXWing: computers[machineId],
      scope: { purpose: 'external-action-request', requestId },
      recipient: { homeId: binding.serverIdentityId, accountId: binding.accountId, machineId, installationId } }) : null;
  };
  const open = (envelope: unknown, invocationKey: Uint8Array, options: Partial<Parameters<typeof openLimitedApiTokenRequestV1>[0]> = {}) =>
    openLimitedApiTokenRequestV1({ envelope, binding, invocationKey, contentRoot, projectMachineRuntimeDemand,
      computer: { machineId: 'laptop', installationId: 'install-laptop' }, homeGrant: grant, nowMs, ...options });
  return { statement, proof, seal, openKey, open };
}

describe('limited API token request', () => {
  it('opens on each listed computer, with its Session key, and answers under the same key', async () => {
    const f = await fixture();
    const sealed = (await f.seal({}, { readExactSessionDataKey: async () => { throw new Error('an explicitly supplied key must win'); } }))!;
    for (const machineId of ['laptop', 'tower'] as const) {
      const key = (await f.openKey(sealed.envelope, machineId))!;
      expect(f.open(sealed.envelope, key, { computer: { machineId, installationId: `install-${machineId}` } })).toEqual({
        request: { input }, recipientTokenId: binding.credentialId, recipientPublicKey: f.statement.recipientPublicKey, sessionDataKey: new Uint8Array(32).fill(4) });
    }
    const execution = { ok: true, result: { status: 'sent' } };
    const { response } = prepareExternalActionResponseV2({ binding, request: sealed.envelope, material: sealed.material,
      executedMachineId: 'laptop', execution, randomBytes });
    expect(openExternalActionResponseV2({ binding, request: sealed.envelope, material: sealed.material, envelope: response })).toEqual(execution);
    expect(JSON.stringify(sealed.envelope)).not.toContain('continue');
  });

  it('seals a start only to the computer it names, and to none that the owner did not list', async () => {
    const f = await fixture();
    const start = (machineId: string) => f.seal({}, { binding: { ...binding, target: { kind: 'machine', machineId } } });
    expect((await start('laptop'))!.envelope.invocationKeys?.map(entry => entry.installationId)).toEqual(['install-laptop']);
    expect(await start('unlisted')).toBeNull();
    expect(await f.seal({}, { permissionPublicKey: deriveApiTokenPermissionPublicKeyV1(new Uint8Array(32).fill(42)) })).toBeNull();
  });

  it('uses the single signed computer when the caller has no target', async () => {
    const f = await fixture();
    const { target: _target, ...request } = binding;
    const options = { binding: { ...request, actionId: 'workflow.run.list' }, input: {}, sessionDataKey: undefined };
    expect(await f.seal({}, options)).toBeNull();
    expect(await f.seal({ computers: [] }, options)).toBeNull();
    const sealed = await f.seal({ computers: f.statement.computers.slice(0, 1) }, options);
    expect(sealed?.envelope.target).toEqual({ kind: 'machine', machineId: 'laptop' });
    expect(sealed?.envelope.invocationKeys?.map(entry => entry.installationId)).toEqual(['install-laptop']);
  });

  it.each<[string, Partial<Parameters<typeof openLimitedApiTokenRequestV1>[0]>]>([
    ['another request id', { binding: { ...binding, requestId: 'request-2' } }],
    ['another Session', { binding: { ...binding, target: { kind: 'session', sessionId: 'session-2' } } }],
    ['another Action', { binding: { ...binding, actionId: 'session.stop' } }],
    ['another token', { binding: { ...binding, credentialId: 'b3c8a1de-5b2f-4c61-9a53-0f3de6a6c002' } }],
    ['another Account', { binding: { ...binding, accountId: 'other' } }],
    ['another Home', { binding: { ...binding, serverIdentityId: 'srv_other' } }],
    ['another Account secret', { contentRoot: new Uint8Array(32).fill(42) }],
    ['a computer that is not listed', { computer: { machineId: 'laptop', installationId: 'reinstalled' } }],
  ])('refuses %s', async (_case, change) => {
    const f = await fixture();
    const { envelope } = (await f.seal())!;
    const key = (await f.openKey(envelope, 'laptop'))!;
    expect(f.open(envelope, key)).not.toBeNull();
    expect(f.open(envelope, key, change)).toBeNull();
  });

  it('says when Home\'s rules aren\'t the owner\'s', async () => {
    const f = await fixture();
    const { envelope } = (await f.seal())!;
    const key = (await f.openKey(envelope, 'laptop'))!;
    expect(f.open(envelope, key, { homeGrant: { ...grant, actions: null } })).toBe('rules_changed');
  });

  it('refuses after the end date, and a request key moved to another request', async () => {
    const f = await fixture();
    const { envelope } = (await f.seal({ expiresAt: '2026-12-25T00:00:00.000Z' }))!;
    const key = (await f.openKey(envelope, 'laptop'))!;
    expect(f.open(envelope, key)).not.toBeNull();
    expect(f.open(envelope, key, { nowMs: Date.parse('2026-12-25T00:00:00.000Z') })).toBeNull();
    expect(await f.openKey(envelope, 'laptop', 'request-2')).toBeNull();
  });

  it('refuses content that anyone but the token put together', async () => {
    const f = await fixture();
    const other = deriveApiTokenProofKeyPairV1(new Uint8Array(32).fill(9));
    const forged = (await f.seal({}, { proofSecretKey: other.secretKey }))!;
    expect(f.open(forged.envelope, (await f.openKey(forged.envelope, 'laptop'))!)).toBeNull();
    const material = { type: 'contentRoot' as const, contentRoot: randomBytes(32) };
    const seal = (limitedApiToken?: Parameters<typeof sealExternalActionRequestV2>[0]['limitedApiToken']) => sealExternalActionRequestV2({
      binding, input, material, randomBytes, projectMachineRuntimeDemand,
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), ...(limitedApiToken ? { limitedApiToken } : {}) });
    expect(f.open(seal(), material.contentRoot)).toBeNull();
    const proven = seal({ binding: signEmbedSessionRecipientBindingV2({ payload: f.statement, contentRoot }),
      signedAt: new Date(nowMs).toISOString(), proofSecretKey: f.proof.secretKey });
    expect(f.open(proven, material.contentRoot)).not.toBeNull();
    // Only the limited-token entry accepts such a request.
    expect(openExternalActionRequestV2({ envelope: proven, binding, material, projectMachineRuntimeDemand })).toBeNull();
  });
});

describe('limited API token made by another token', () => {
  const makerId = binding.credentialId;
  const childId = 'b3c8a1de-5b2f-4c61-9a53-0f3de6a6c003';
  const makerGrant: ApiTokenGrantV1 = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.message.send', 'session.spawn_new'] },
    targets: { sessions: [], machines: ['laptop'] } };
  // The Session was started after the owner signed, so only the maker's statement names it.
  const childGrant: ApiTokenGrantV1 = { ...makerGrant, actions: { families: [], ids: ['session.message.send'] },
    targets: { sessions: ['session-1'], machines: [] } };
  const childBinding = { ...binding, credentialId: childId };
  const childProof = deriveApiTokenProofKeyPairV1(new Uint8Array(32).fill(12));

  async function childFixture() {
    const f = await fixture();
    const stated: ApiTokenChildStatementV1 = { v: 1, homeId: binding.serverIdentityId, accountId: binding.accountId, parentTokenId: makerId,
      tokenId: childId, proofPublicKey: encodeBase64(childProof.publicKey, 'base64url'), grant: childGrant, expiresAt: '2026-12-24T01:00:00.000Z' };
    const sign = (change: Partial<ApiTokenChildStatementV1> = {}, parentProofSecretKey = f.proof.secretKey) =>
      signApiTokenChildStatementV1({ payload: { ...stated, ...change }, parentProofSecretKey });
    /** What the computer answers to a call that says this about the token. */
    const call = async (childStatement: string, options: {
      seal?: Partial<Parameters<typeof sealLimitedApiTokenRequestV1>[0]>; owners?: Partial<EmbedSessionRecipientBindingV2>;
      open?: Partial<Parameters<typeof openLimitedApiTokenRequestV1>[0]> } = {}) => {
      const sealed = await f.seal({ grant: makerGrant, ...options.owners },
        { binding: childBinding, proofSecretKey: childProof.secretKey, childStatement, ...options.seal });
      if (!sealed) return 'not sealed';
      return f.open(sealed.envelope, (await f.openKey(sealed.envelope, 'laptop'))!,
        { binding: childBinding, homeGrant: { ...childGrant, followsApprovalSettings: true }, ...options.open });
    };
    return { ...f, sign, call };
  }

  it('opens with its maker\'s statement, and says who receives the key of a started Session', async () => {
    const f = await childFixture();
    const opened = { request: { input }, sessionDataKey: new Uint8Array(32).fill(4), verifiedChild: true };
    expect(await f.call(f.sign())).toEqual({ ...opened, recipientTokenId: makerId, recipientPublicKey: f.statement.recipientPublicKey });
    const recipientPublicKey = f.statement.computers[0]!.installationXWingPublicKey;
    expect(await f.call(f.sign({ recipientPublicKey }))).toEqual({ ...opened, recipientTokenId: childId, recipientPublicKey });
  });

  it('seals exact Status for an Embed child without attaching its supplied Session key', async () => {
    const f = await childFixture();
    const statusBinding = { ...childBinding, actionId: SESSION_STATUS_GET_ACTION_ID_V1 };
    const statusGrant = { ...childGrant, actions: { families: [], ids: [SESSION_STATUS_GET_ACTION_ID_V1] } };
    const readStatus = (statement: string) => f.call(statement, {
      owners: { grant: { ...makerGrant, actions: { families: [], ids: [SESSION_STATUS_GET_ACTION_ID_V1] } } },
      seal: { binding: statusBinding, input: { sessionId: statusBinding.target.sessionId },
        sessionDataKey: new Uint8Array(32).fill(54),
        readExactSessionDataKey: async () => { throw new Error('keyless Status must not resolve a Session key'); } },
      open: { binding: statusBinding, homeGrant: { ...statusGrant, followsApprovalSettings: true } },
    });
    const result = await readStatus(f.sign({ grant: statusGrant }));
    expect(result).toMatchObject({ verifiedChild: true, request: { input: { sessionId: statusBinding.target.sessionId } } });
    expect(result).not.toHaveProperty('sessionDataKey');
    expect(await readStatus(f.sign({ grant: statusGrant }, childProof.secretKey))).toBe('not sealed');
  });

  it.each<[string, Partial<ApiTokenChildStatementV1>]>([
    ['another Home', { homeId: 'srv_other' }],
    ['another Account', { accountId: 'other' }],
    ['another token', { tokenId: 'b3c8a1de-5b2f-4c61-9a53-0f3de6a6c004' }],
    ['another key', { proofPublicKey: encodeBase64(new Uint8Array(32).fill(6), 'base64url') }],
    ['an end date that has passed', { expiresAt: '2026-12-24T00:00:00.000Z' }],
  ])('refuses a statement about %s', async (_case, change) => {
    const f = await childFixture();
    expect(await f.call(f.sign())).toMatchObject({ request: { input } });
    expect(await f.call(f.sign(change))).toBeNull();
  });

  it('refuses rules the maker didn\'t sign, and rules the owner doesn\'t give the maker', async () => {
    const f = await childFixture();
    const wider: ApiTokenGrantV1 = { ...childGrant, actions: { families: [], ids: ['session.message.send', 'session.stop'] } };
    const home = (grant: ApiTokenGrantV1) => ({ open: { homeGrant: { ...grant, followsApprovalSettings: true as const } } });
    expect(await f.call(f.sign(), home(wider))).toBe('maker_rules_changed');
    expect(await f.call(f.sign({ grant: wider }), home(wider))).toBe('maker_rules_changed');
    // The Home must say that nobody picked these Actions, so that the settings still ask.
    expect(await f.call(f.sign(), { open: { homeGrant: childGrant } })).toBe('maker_rules_changed');
  });

  it('counts a Session the owner didn\'t name only when the maker may work on this computer', async () => {
    const f = await childFixture();
    const elsewhere = { ...makerGrant, targets: { sessions: ['given'], machines: ['tower'] } };
    expect(await f.call(f.sign(), { owners: { grant: elsewhere } })).toBe('maker_rules_changed');
    expect(await f.call(f.sign(), { owners: { grant: { ...elsewhere, targets: { sessions: ['session-1'], machines: ['tower'] } } } }))
      .toMatchObject({ request: { input } });
  });

  it('ends with the owner\'s statement about the maker', async () => {
    const f = await childFixture();
    expect(await f.call(f.sign(), { owners: { expiresAt: '2026-12-24T00:00:00.000Z' } })).toBeNull();
    expect(await f.call(f.sign(), { open: { computer: { machineId: 'laptop', installationId: 'reinstalled' } } })).toBeNull();
    expect(await f.call(f.sign(), { open: { contentRoot: new Uint8Array(32).fill(42) } })).toBeNull();
  });

  it('refuses a call the token didn\'t sign itself, also one signed by its maker', async () => {
    const f = await childFixture();
    expect(await f.call(f.sign(), { seal: { proofSecretKey: f.proof.secretKey } })).toBeNull();
    // Without the statement the owner's says nothing about this token.
    expect(await f.call(f.sign(), { seal: { childStatement: undefined } })).toBe('not sealed');
  });

  it('refuses a statement signed by anyone but the maker, so a token made this way can\'t make another', async () => {
    const f = await childFixture();
    expect(await f.call(f.sign({}, childProof.secretKey))).toBeNull();
    const grandchildId = 'b3c8a1de-5b2f-4c61-9a53-0f3de6a6c005';
    const next = deriveApiTokenProofKeyPairV1(new Uint8Array(32).fill(13));
    const grandchild = (parentTokenId: string) => f.call(f.sign({ parentTokenId, tokenId: grandchildId,
      proofPublicKey: encodeBase64(next.publicKey, 'base64url') }, childProof.secretKey), {
      seal: { binding: { ...binding, credentialId: grandchildId }, proofSecretKey: next.secretKey },
      open: { binding: { ...binding, credentialId: grandchildId } } });
    expect(await grandchild(childId)).toBe('not sealed');
    expect(await grandchild(makerId)).toBeNull();
  });

  it('refuses a statement put on another signature', async () => {
    const f = await childFixture();
    const [other, own] = [f.sign({ expiresAt: '2026-12-24T09:00:00.000Z' }), f.sign()];
    expect(await f.call(`c1.${other.split('.')[1]}.${own.split('.')[2]}`)).toBeNull();
  });
});
