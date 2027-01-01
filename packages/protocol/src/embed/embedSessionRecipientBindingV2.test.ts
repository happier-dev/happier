import tweetnacl from 'tweetnacl';
import { describe, expect, it } from 'vitest';

import { API_TOKEN_FULL_GRANT_V1 } from '../auth/apiTokenGrantSchemaV1.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { deriveEd25519KeyPair, signEd25519Message } from '../crypto/ed25519.js';
import { deriveApiTokenPermissionSigningSeedV1 } from '../crypto/keyDerivation.js';
import {
  deriveApiTokenPermissionKeyHashV1,
  isApiTokenStatementCurrentV2,
  readChosenApiTokenGrantV2,
  renewEmbedSessionRecipientBindingV2,
  signEmbedSessionRecipientBindingV2,
  verifyEmbedSessionRecipientBindingV2,
  type EmbedSessionRecipientBindingV2,
} from './embedSessionRecipientBindingV2.js';

import { EmbedSessionRecipientStateV1Schema } from './embedSessionRecipientBindingSchemasV1.js';
import { ENCRYPTED_DATA_KEY_SELF_TAG, ENCRYPTED_DATA_KEY_ENVELOPE_SUITES } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';

const { randomBytes } = tweetnacl;
const contentRoot = new Uint8Array(32).fill(41);
const publicKey = (byte: number, length: number) => encodeBase64(new Uint8Array(length).fill(byte), 'base64url');
const payload: EmbedSessionRecipientBindingV2 = {
  v: 2, homeId: 'srv_home', accountId: 'owner', tokenId: 'b3c8a1de-5b2f-4c61-9a53-0f3de6a6c001',
  recipientPublicKey: publicKey(5, 1216),
  grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.spawn_new'] },
    targets: { sessions: [], machines: ['laptop'] }, permissionModes: ['default'] },
  expiresAt: '2027-01-01T00:00:00.000Z',
  computers: [{ machineId: 'laptop', installationId: 'install', installationXWingPublicKey: publicKey(7, 1216) }],
};
const expected = { homeId: payload.homeId, accountId: payload.accountId, tokenId: payload.tokenId };
const binding = await signEmbedSessionRecipientBindingV2({ payload, contentRoot, randomBytes });
/** The same key and signature under another payload. */
const withPayload = (encoded: string) => ['v2', encoded, ...binding.split('.').slice(2)].join('.');

describe('limited token permission', () => {
  it('accepts a signed statement and declines the previous sealed form on the stored row', () => {
    const row = { publicKey: payload.recipientPublicKey, binding };
    expect(EmbedSessionRecipientStateV1Schema.safeParse(row).success).toBe(true);
    const sealed = new Uint8Array(ENCRYPTED_DATA_KEY_ENVELOPE_SUITES[ENCRYPTED_DATA_KEY_SELF_TAG].bytes);
    sealed[0] = ENCRYPTED_DATA_KEY_SELF_TAG;
    expect(EmbedSessionRecipientStateV1Schema.safeParse({ ...row, binding: encodeBase64(sealed, 'base64') }).success).toBe(false);
  });

  it('reads back for the computer and for the token\'s own caller', async () => {
    expect(await verifyEmbedSessionRecipientBindingV2({ binding, expected, contentRoot })).toEqual(payload);
    expect(await verifyEmbedSessionRecipientBindingV2({ binding, expected,
      permissionKeyHash: await deriveApiTokenPermissionKeyHashV1(contentRoot) })).toEqual(payload);
  });

  it.each([
    ['another Home', { homeId: 'srv_other' }],
    ['another Account', { accountId: 'other' }],
    ['another token', { tokenId: 'b3c8a1de-5b2f-4c61-9a53-0f3de6a6c002' }],
  ])('refuses %s', async (_case, change) => {
    expect(await verifyEmbedSessionRecipientBindingV2({ binding, expected: { ...expected, ...change }, contentRoot })).toBeNull();
  });

  it.each<[string, Partial<EmbedSessionRecipientBindingV2>]>([
    ['the Actions', { grant: { ...payload.grant, actions: null } }],
    ['the permission mode', { grant: { ...payload.grant, permissionModes: null } }],
    ['the end date', { expiresAt: null }],
    ['a computer key', { computers: [{ ...payload.computers[0]!, installationXWingPublicKey: publicKey(8, 1216) }] }],
    ['the reading address', { recipientPublicKey: publicKey(9, 1216) }],
  ])('refuses a statement whose %s changed after signing', async (_case, change) => {
    const changed = await signEmbedSessionRecipientBindingV2({ payload: { ...payload, ...change }, contentRoot, randomBytes });
    const spliced = withPayload(changed.split('.')[1]!);
    expect(await verifyEmbedSessionRecipientBindingV2({ binding: spliced, expected, contentRoot })).toBeNull();
  });

  it('refuses a statement signed with another key, and one signed the previous way', async () => {
    const permissionKeyHash = await deriveApiTokenPermissionKeyHashV1(contentRoot);
    const foreign = await signEmbedSessionRecipientBindingV2({ payload, contentRoot: new Uint8Array(32).fill(42), randomBytes });
    const [, encoded, ownKey] = binding.split('.') as [string, string, string];
    const [, , foreignKey, foreignSignature] = foreign.split('.') as [string, string, string, string];
    for (const forged of [foreign, `v2.${encoded}.${ownKey}.${foreignSignature}`, `v2.${encoded}.${foreignKey}.${binding.split('.')[3]}`]) {
      expect(await verifyEmbedSessionRecipientBindingV2({ binding: forged, expected, contentRoot })).toBeNull();
      expect(await verifyEmbedSessionRecipientBindingV2({ binding: forged, expected, permissionKeyHash })).toBeNull();
    }
    const pair = deriveEd25519KeyPair(deriveApiTokenPermissionSigningSeedV1(contentRoot));
    const signature = encodeBase64(signEd25519Message(new TextEncoder().encode(`happier:api-token-permission:v2\0${encoded}`), pair.secretKey), 'base64url');
    const previous = `v2.${encoded}.${signature}`;
    expect(EmbedSessionRecipientStateV1Schema.safeParse({ publicKey: payload.recipientPublicKey, binding: previous }).success).toBe(false);
    expect(await verifyEmbedSessionRecipientBindingV2({ binding: previous, expected, contentRoot })).toBeNull();
    expect(await verifyEmbedSessionRecipientBindingV2({ binding: previous, expected, permissionKeyHash: encodeBase64(pair.publicKey, 'base64url') })).toBeNull();
  });

  it('continues with new rules and the computers they name, and only from its own statement', async () => {
    const [laptop] = payload.computers;
    const computers = [{ ...laptop!, machineId: 'server' }, laptop!];
    const read = (renewed: string | null) => verifyEmbedSessionRecipientBindingV2({ binding: renewed, expected, contentRoot });
    expect(await renewEmbedSessionRecipientBindingV2({ binding, expected, contentRoot, randomBytes, computers })).toBe(binding);
    const grant = { ...payload.grant, targets: { sessions: ['given'], machines: ['laptop'] } };
    // A named Session can run on either computer.
    expect(await read(await renewEmbedSessionRecipientBindingV2({ binding, expected, contentRoot, randomBytes, computers, grant })))
      .toEqual({ ...payload, grant, computers: [laptop, computers[0]] });
    expect(await renewEmbedSessionRecipientBindingV2({ binding, expected: { ...expected, tokenId: 'b3c8a1de-5b2f-4c61-9a53-0f3de6a6c002' }, contentRoot, randomBytes, computers })).toBeNull();
    expect(await renewEmbedSessionRecipientBindingV2({ binding, expected, contentRoot: new Uint8Array(32).fill(42), randomBytes, computers })).toBeNull();
  });

  it('keeps the mark of an Embed when its rules change, and continues only from rules its owner signed', async () => {
    const chosen = payload.grant;
    const embed = await signEmbedSessionRecipientBindingV2({ payload: { ...payload, grant: { ...chosen, followsApprovalSettings: true } }, contentRoot, randomBytes });
    const row = (grant: typeof chosen) => ({ grant, embedConfig: { v: 1 }, embedSessionRecipient: { binding: embed } });
    expect(isApiTokenStatementCurrentV2(row(chosen))).toBe(true);
    expect(isApiTokenStatementCurrentV2({ ...row(chosen), embedConfig: null }), 'an ordinary token never has the mark').toBe(false);
    const grant = { ...chosen, permissionModes: null };
    const renew = (shown: typeof chosen) => renewEmbedSessionRecipientBindingV2({ binding: embed, expected, contentRoot, randomBytes,
      computers: payload.computers, grant, editedFrom: row(shown) });
    const stated = (await verifyEmbedSessionRecipientBindingV2({ binding: await renew(chosen), expected, contentRoot }))!;
    expect(stated.grant).toEqual({ ...grant, followsApprovalSettings: true });
    expect(readChosenApiTokenGrantV2(stated)).toEqual(grant);
    expect(await renew({ ...chosen, actions: null }), 'the Home shows wider rules').toBeNull();
  });

  it('refuses another Account secret, and a signature made for another label', async () => {
    expect(await verifyEmbedSessionRecipientBindingV2({ binding, expected, contentRoot: new Uint8Array(32).fill(42) })).toBeNull();
    const relabelled = Buffer.from(decodeBase64(binding.split('.')[1]!, 'base64url')).toString().replace('"v":2', '"v":3');
    expect(await verifyEmbedSessionRecipientBindingV2({ expected, contentRoot,
      binding: withPayload(encodeBase64(Buffer.from(relabelled), 'base64url')) })).toBeNull();
  });
});
