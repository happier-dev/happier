import { randomBytes } from 'node:crypto';
import { x25519 } from '@noble/curves/ed25519';
import nacl from 'tweetnacl';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { sealSavedSecretResourceRecipientEnvelopesV1 } from '../account/settings/savedSecretResourceContentV1.js';
import type { SavedSecretResourceEnvelopeCensusRecipientV1 } from '../account/settings/savedSecretCatalogV1.js';
import { sealArtifactRecipientKeyEnvelopesV1 } from '../artifacts/artifactRecipientKeyPreparationV1.js';
import { signAccountContentKeyBindingV1 } from '../crypto/accountContentKeyBindingV1.js';
import * as accountMlDsa65 from '../crypto/accountMlDsa65.js';
import { createAccountPqCurrentBindingSigningInput } from '../crypto/accountPqCurrentBinding.js';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '../crypto/accountPqEnrollment.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '../crypto/encryptedDataKeyEnvelopeV1.js';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '../crypto/keyDerivation.js';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '../crypto/xWingDraft11.js';
import { computeContentPublicKeyFingerprint } from '../machines/identity/contentPublicKeyFingerprint.js';
import type { ResourceRecipientCensusRowV1 } from './resourceGrantAccessV1.js';
import { prepareOwedResourceRecipientKeysV1, summarizeResourceRecipientReadinessV1, sealResourceRecipientKeyEnvelopesV1 } from './resourceRecipientKeyPreparationV1.js';

const homeId = 'srv_recipient-preparation';
const dataKey = new Uint8Array(32).fill(11);
const provenanceDataKey = new Uint8Array(32).fill(22);
const audienceSize = 20;
const schedulingAudienceSize = 50;

async function createRecipient(index: number) {
  const accountId = `member-${index}`;
  const recoverySecret = new Uint8Array(32).fill(index + 40);
  const proof = await createFirstAccountPqEnrollmentFromRecoverySecretV1({ accountId, homeId, recoverySecret, randomBytes });
  const fingerprint = computeContentPublicKeyFingerprint(createAccountPqCurrentBindingSigningInput(proof.binding));
  const xWingSeed = deriveAccountXWingSeedV1(deriveAccountContentRootV2(recoverySecret));
  const recipient = await createXWingDraft11Recipient(xWingSeed);
  const kem = await loadXWingDraft11();
  const seal = (purpose: 'discussion' | 'artifact' | 'artifact-provenance', key: Uint8Array) =>
    encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'other', purpose, dataKey: key, recipientPublicKey: recipient.publicKey, kem, randomBytes }));
  const legacySigningKey = nacl.sign.keyPair.fromSeed(recoverySecret);
  const legacyPublicKey = x25519.getPublicKey(recoverySecret);
  const row = {
    recipientAccountId: accountId,
    signedXWingRecipient: proof,
    recipientEd25519Pk: proof.binding.ed25519Pk,
    contentPublicKeyFingerprint: fingerprint,
    recipientContentPublicKeyFingerprint: fingerprint,
    contentKey: {
      status: 'available',
      accountSigningPublicKey: Buffer.from(legacySigningKey.publicKey).toString('hex'),
      contentPublicKey: encodeBase64(legacyPublicKey),
      contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
        accountSigningSecretKey: legacySigningKey.secretKey, contentPublicKey: legacyPublicKey,
      })),
    },
    encryptedDataKey: seal('discussion', dataKey),
  } satisfies ResourceRecipientCensusRowV1;
  return {
    row,
    proof,
    artifactRow: { ...row, encryptedDataKey: seal('artifact', dataKey), encryptedProvenanceDataKey: seal('artifact-provenance', provenanceDataKey) },
    open: (envelope: string, purpose: 'discussion' | 'artifact' | 'artifact-provenance') =>
      openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(envelope), recipient, purpose, kem }),
  };
}

describe('PQ recipient envelope preparation', () => {
  let audience: Awaited<ReturnType<typeof createRecipient>>[];
  let schedulingAudience: Awaited<ReturnType<typeof createRecipient>>[];
  beforeAll(async () => {
    schedulingAudience = await Promise.all(Array.from({ length: schedulingAudienceSize }, (_, index) => createRecipient(index)));
    audience = schedulingAudience.slice(0, audienceSize);
  });
  afterEach(() => { vi.restoreAllMocks(); });

  describe.each([
    { purpose: 'discussion' as const, select: (member: Awaited<ReturnType<typeof createRecipient>>) => member.row,
      seal: (params: Omit<Parameters<typeof sealResourceRecipientKeyEnvelopesV1>[0], 'admits' | 'actor'>) =>
        sealResourceRecipientKeyEnvelopesV1({ ...params, actor: { accountId: 'owner' }, admits: () => true }) },
    { purpose: 'artifact' as const, select: (member: Awaited<ReturnType<typeof createRecipient>>) => member.artifactRow,
      seal: (params: Omit<Parameters<typeof sealArtifactRecipientKeyEnvelopesV1>[0], 'admits' | 'actor'>) =>
        sealArtifactRecipientKeyEnvelopesV1({ ...params, contentPurpose: 'artifact', actor: { accountId: 'owner' }, admits: () => true, provenanceDataKey }) },
  ])('$purpose', ({ purpose, select, seal }) => {
    const params = { dataKey, homeId, purpose, randomBytes };

    it('does no verification on an unchanged audience and verifies only the newly owed recipient', async () => {
      const current = audience.map(select);
      const possession = vi.spyOn(accountMlDsa65, 'verifyAccountMlDsa65');
      const incumbent = vi.spyOn(nacl.sign.detached, 'verify');
      await expect(seal({ ...params, recipients: current })).resolves.toEqual([]);
      expect.soft(possession).toHaveBeenCalledTimes(0);
      expect.soft(incumbent).toHaveBeenCalledTimes(0);
      possession.mockClear();
      incumbent.mockClear();

      const added = audience.at(-1)!;
      const owed = { ...select(added), encryptedDataKey: null, recipientContentPublicKeyFingerprint: null };
      const prepared = await seal({ ...params, recipients: [...current.slice(0, -1), owed] });
      expect(prepared.map(row => row.recipientAccountId)).toEqual([added.row.recipientAccountId]);
      expect(added.open(prepared[0]!.encryptedDataKey, purpose)).toEqual(dataKey);
      expect.soft(possession).toHaveBeenCalledTimes(1);
      expect.soft(incumbent).toHaveBeenCalledTimes(1);
    });

    it('withholds output for prepared rows with inconsistent or absent proofs and still refuses an inconsistent owed row', async () => {
      const [member, other] = audience;
      const proof = member!.proof;
      const inconsistent = { ...select(member!), signedXWingRecipient: { ...proof,
        possessionSignature: encodeBase64(new Uint8Array(decodeBase64(proof.possessionSignature, 'base64url').length), 'base64url'),
      } };
      const missing = { ...select(other!), signedXWingRecipient: undefined };
      const verification = vi.spyOn(accountMlDsa65, 'verifyAccountMlDsa65');

      await expect.soft(seal({ ...params, recipients: [inconsistent, missing] })).resolves.toEqual([]);
      expect.soft(verification).toHaveBeenCalledTimes(0);
      verification.mockClear();

      await expect(seal({ ...params, recipients: [{ ...inconsistent, encryptedDataKey: null }] }))
        .rejects.toMatchObject({ code: 'recipient_key_unavailable', reason: 'encryption_inconsistent' });
      expect(verification).toHaveBeenCalledTimes(1);
      const owed = [{ ...missing, encryptedDataKey: null }, { ...select(member!), encryptedDataKey: null }];
      const prepared = await seal({ ...params, recipients: owed });
      expect(prepared.map(row => row.recipientAccountId)).toEqual([member!.row.recipientAccountId]);
      expect(member!.open(prepared[0]!.encryptedDataKey, purpose)).toEqual(dataKey);
      expect(summarizeResourceRecipientReadinessV1('e2ee', owed).unavailableCounts.encryption_setup_required).toBe(1);
    });

    it('fully verifies every recipient when replacing current envelopes', async () => {
      const replacement = new Uint8Array(32).fill(33);
      const selected = audience.slice(0, 3);
      const possession = vi.spyOn(accountMlDsa65, 'verifyAccountMlDsa65');
      const incumbent = vi.spyOn(nacl.sign.detached, 'verify');
      const prepared = await seal({ ...params, dataKey: replacement, recipients: selected.map(select), replaceExisting: true });

      expect(prepared.map(row => row.recipientAccountId)).toEqual(selected.map(member => member.row.recipientAccountId));
      expect(prepared.map((row, index) => selected[index]!.open(row.encryptedDataKey, purpose)))
        .toEqual(selected.map(() => replacement));
      expect(possession).toHaveBeenCalledTimes(selected.length);
      expect(incumbent).toHaveBeenCalledTimes(selected.length);
    });
  });

  it.each(['discussion', 'artifact', 'saved-secret'] as const)('lets other work run while preparing %s recipients', async purpose => {
    const recipients = schedulingAudience.map(({ row }) => row);
    const saveRecipients = recipients.map((row): SavedSecretResourceEnvelopeCensusRecipientV1 => ({
      account: { kind: 'account', accountId: row.recipientAccountId, firstName: 'Member', lastName: null, username: null, avatarUrl: null },
      readiness: { status: 'unavailable', reason: 'encryption_setup_required' },
      envelopeStatus: 'stale',
      signedXWingRecipient: row.signedXWingRecipient,
      recipientEd25519Pk: row.recipientEd25519Pk,
    }));
    const verify = vi.spyOn(accountMlDsa65, 'verifyAccountMlDsa65');
    const params = { homeId, actor: { accountId: 'owner' }, admits: () => true, randomBytes, replaceExisting: true };
    const start = performance.now();
    let lastSample = start;
    let longestTurn = 0;
    let samples = 0;
    const sample = () => {
      const now = performance.now();
      longestTurn = Math.max(longestTurn, now - lastSample);
      lastSample = now;
    };
    const timer = setInterval(() => {
      samples++;
      sample();
    }, 0);
    try {
      const prepared = purpose === 'saved-secret'
        ? await sealSavedSecretResourceRecipientEnvelopesV1({ ...params, purpose, resourceDataKey: dataKey, recipients: saveRecipients })
        : purpose === 'artifact'
          ? await sealArtifactRecipientKeyEnvelopesV1({ ...params, contentPurpose: purpose, dataKey, recipients, provenanceDataKey })
          : await sealResourceRecipientKeyEnvelopesV1({ ...params, purpose, dataKey, recipients });
      sample();
      if (process.env.HAPPIER_MEASURE_CRYPTO_YIELD === '1') {
        console.info(`${purpose}: ${recipients.length} recipients, longest turn ${longestTurn.toFixed(1)} ms, elapsed ${(lastSample - start).toFixed(1)} ms`);
      }
      expect(prepared.map(entry => entry.recipientAccountId)).toEqual(recipients.map(row => row.recipientAccountId));
      expect(verify).toHaveBeenCalledTimes(recipients.length);
      expect(samples).toBeGreaterThan(0);
    } finally {
      clearInterval(timer);
    }
  });

  it('verifies each proof once across all items in an owed repair pass', async () => {
    const selected = audience.slice(0, 2);
    const items = [1, 2, 3].map(value => ({ dataKey: new Uint8Array(32).fill(value),
      recipients: selected.map(member => ({ ...structuredClone(member.row), encryptedDataKey: null })) }));
    const incumbent = vi.spyOn(nacl.sign.detached, 'verify');
    await prepareOwedResourceRecipientKeysV1({
      readOwedPage: async () => ({ items, nextCursor: null }),
      prepare: async (item, verifyRecipient) => {
        const prepared = await sealResourceRecipientKeyEnvelopesV1({ ...item, verifyRecipient, homeId,
          randomBytes, actor: { accountId: 'owner' }, admits: () => true, purpose: 'discussion' });
        expect(prepared.map((row, i) => selected[i]!.open(row.encryptedDataKey, 'discussion')))
          .toEqual(selected.map(() => item.dataKey));
      },
    });
    expect(incumbent).toHaveBeenCalledTimes(2);
  });

  it('refreshes an Artifact wrap for a rotated recipient and skips a recipient without a key', async () => {
    const [member] = audience;
    const { artifactRow, open } = member!;
    const rotated = { ...artifactRow, recipientContentPublicKeyFingerprint: `content-public-key-sha256:${'0'.repeat(64)}` };
    const plain: ResourceRecipientCensusRowV1 = {
      recipientAccountId: 'plain', contentKey: { status: 'unavailable', reason: 'plain_account' },
      contentPublicKeyFingerprint: null, recipientContentPublicKeyFingerprint: null, encryptedDataKey: null,
    };
    const prepared = await sealArtifactRecipientKeyEnvelopesV1({ dataKey, homeId, randomBytes, contentPurpose: 'artifact',
      actor: { accountId: 'owner' }, admits: () => true, recipients: [plain, rotated] });

    expect(prepared.map(row => row.recipientAccountId)).toEqual([rotated.recipientAccountId]);
    expect(prepared[0]!.recipientContentPublicKeyFingerprint).toBe(rotated.contentPublicKeyFingerprint);
    expect(open(prepared[0]!.encryptedDataKey, 'artifact')).toEqual(dataKey);
  });

  it('verifies a provenance-only Artifact recipient before retaining its existing content wrap', async () => {
    const [member] = audience;
    const { artifactRow, proof, open } = member!;
    const row = { ...artifactRow, encryptedProvenanceDataKey: null };
    const params = { dataKey, provenanceDataKey, homeId, randomBytes, actor: { accountId: 'owner' }, admits: () => true };
    const verification = vi.spyOn(nacl.sign.detached, 'verify');
    const [prepared] = await sealArtifactRecipientKeyEnvelopesV1({ ...params, contentPurpose: 'artifact', recipients: [row] });

    expect(prepared?.encryptedDataKey).toBe(artifactRow.encryptedDataKey);
    expect(open(prepared!.encryptedProvenanceDataKey!, 'artifact-provenance')).toEqual(provenanceDataKey);
    expect(verification).toHaveBeenCalledTimes(1);
    const inconsistent = { ...row, signedXWingRecipient: { ...proof,
      incumbentSignature: encodeBase64(new Uint8Array(nacl.sign.signatureLength), 'base64url'),
    } };
    await expect(sealArtifactRecipientKeyEnvelopesV1({ ...params, contentPurpose: 'artifact', recipients: [inconsistent] }))
      .rejects.toMatchObject({ code: 'recipient_key_unavailable', reason: 'encryption_inconsistent' });
  });
});
