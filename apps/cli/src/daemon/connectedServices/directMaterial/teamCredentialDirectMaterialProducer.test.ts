import { describe, expect, it, vi } from 'vitest';

import { computeTeamCredentialSourceMemberKeyV1 } from '@happier-dev/protocol/teams';
import { createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { materializeTeamCredentialDirectMaterialV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';

import { prepareTeamCredentialDirectMaterial } from './teamCredentialDirectMaterialProducer';

const sourceAccount = Object.freeze({
  service: Object.freeze({ pluginId: 'plugin.acme', localId: 'service' }),
  accountId: 'source-account',
});
const sourceMember = Object.freeze({
  kind: 'connected_account' as const,
  service: sourceAccount.service,
  connectedAccountId: sourceAccount.accountId,
});
const snapshot = Object.freeze({
  currentness: Object.freeze({
    sourceMember,
    sourceVersion: 'canonical-source-version',
    isCurrent: vi.fn(async () => true),
  }),
  material: Object.freeze({
    kind: 'qualified_connected_account' as const,
    credential: Object.freeze({ v: 1 as const, values: Object.freeze({ token: 'source-token' }) }),
    configuration: Object.freeze({
      values: Object.freeze({ endpoint: 'https://example.test' }),
      secretValues: Object.freeze({ clientSecret: 'resolved-secret' }),
    }),
    authenticationModeId: 'token',
  }),
});
function current(overrides: Record<string, unknown> = {}) {
  return Object.freeze({
    sourceAccount,
    sourceMember,
    sourceCredentialIncarnation: 'credential-incarnation-1',
    publishedSourceVersion: null,
    expectedResourceRevision: 7,
    expectedStoredSourceVersion: null,
    recipientMode: 'plain' as const,
    recipientContentPublicKeyFingerprint: null,
    ...overrides,
  });
}

function input(overrides: Record<string, unknown> = {}) {
  const expected = current();
  return {
    sourceSnapshot: snapshot,
    expected,
    homeServerIdentityId: 'home-1',
    teamId: 'team-1',
    resourceId: 'resource-1',
    recipientAccountId: 'recipient-1',
    ...overrides,
  };
}

describe('prepareTeamCredentialDirectMaterial', () => {
  it('uses the canonical source snapshot version and forwards exact CAS/binding inputs', async () => {
    const params = input();
    const result = await prepareTeamCredentialDirectMaterial(params);
    const expectedVersion = snapshot.currentness.sourceVersion;
    expect(result).toMatchObject({ ok: true, item: {
      recipientAccountId: 'recipient-1',
      sourceMemberKey: computeTeamCredentialSourceMemberKeyV1(sourceMember),
      sourceVersion: expectedVersion,
      expectedResourceRevision: 7,
      expectedStoredSourceVersion: null,
      expectedPublishedSourceVersion: null,
      recipientMode: 'plain',
      recipientContentPublicKeyFingerprint: null,
    } });
  });

  it('seals to the signed current recipient only when the independently admitted locator matches', async () => {
    const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(11));
    const signingSeed = new Uint8Array(32).fill(12);
    const encode = (bytes: Uint8Array) => encodeBase64(bytes, 'base64url');
    const ed25519Pk = encode(new Uint8Array(32).fill(13));
    const homeId = 'srv_team_direct';
    const binding = {
      v: 2 as const, homeId, accountId: 'recipient-1', ed25519Pk,
      mlDsa65Pk: encode(await deriveAccountMlDsa65PublicKey(signingSeed)),
      xWingDraft11Pk: encode(recipient.publicKey),
      previousBindingDigest: encode(new Uint8Array(32).fill(14)),
      historyDigest: encode(new Uint8Array(32).fill(15)),
      expectedPasswordRevision: null, passwordEnvelopeDigest: null,
    };
    const signingInput = createAccountRecoveryRotationPossessionSigningInputV1(binding);
    const signedXWingRecipient = {
      binding, possessionSignature: encode(await signAccountMlDsa65(signingInput, signingSeed, length => new Uint8Array(length).fill(17))),
    };
    const prepared = {
      ...input(),
      homeServerIdentityId: homeId,
      expected: { ...current(), recipientMode: 'e2ee' as const, signedXWingRecipient,
        recipientEd25519Pk: ed25519Pk, recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(signingInput) },
    };
    const result = await prepareTeamCredentialDirectMaterial(prepared);
    expect(result).toMatchObject({ ok: true, item: { stored: { t: 'encrypted-other' } } });
    if (!result.ok) throw new Error('Expected X-Wing preparation');
    expect(materializeTeamCredentialDirectMaterialV1({
      stored: result.item.stored, recipientMode: 'e2ee',
      expected: {
        ...prepared, resourceRevision: prepared.expected.expectedResourceRevision,
        sourceMemberKey: result.item.sourceMemberKey, sourceVersion: result.item.sourceVersion,
      },
      other: { recipient, kem: await loadXWingDraft11() },
    })?.material).toEqual(snapshot.material);
    await expect(prepareTeamCredentialDirectMaterial({
      ...prepared, expected: { ...prepared.expected, recipientEd25519Pk: encode(new Uint8Array(32).fill(16)) },
    })).resolves.toEqual({ ok: false, reason: 'recipient_unavailable' });
  });

  it('returns a typed cancellation before sealing', async () => {
    const controller = new AbortController();
    controller.abort(new Error('stop'));
    const params = input({ signal: controller.signal });
    await expect(prepareTeamCredentialDirectMaterial(params)).resolves.toEqual({
      ok: false,
      reason: 'cancelled',
    });
  });
});
