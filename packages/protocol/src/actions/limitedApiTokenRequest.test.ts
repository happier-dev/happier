import tweetnacl from 'tweetnacl';
import { describe, expect, it } from 'vitest';

import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '../auth/apiTokenGrantSchemaV1.js';
import { deriveApiTokenProofKeyPairV1 } from '../crypto/apiTokenEncryptionAccess.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { createXWingDraft11Recipient } from '../crypto/xWingDraft11.js';
import { deriveApiTokenPermissionPublicKeyV1, signEmbedSessionRecipientBindingV2, type EmbedSessionRecipientBindingV2 } from '../embed/embedSessionRecipientBindingV2.js';
import { openMachineInstallationDataKeyEnvelopeV1 } from '../machines/identity/machineInstallationDataKeyV1.js';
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
    const sealed = (await f.seal())!;
    for (const machineId of ['laptop', 'tower'] as const) {
      const key = (await f.openKey(sealed.envelope, machineId))!;
      expect(f.open(sealed.envelope, key, { computer: { machineId, installationId: `install-${machineId}` } })).toEqual({
        request: { input }, recipientPublicKey: f.statement.recipientPublicKey, sessionDataKey: new Uint8Array(32).fill(4) });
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
