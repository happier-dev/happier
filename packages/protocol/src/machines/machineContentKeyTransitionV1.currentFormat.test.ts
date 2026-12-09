import { describe, expect, it, vi } from 'vitest';

import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '../crypto/keyDerivation.js';
import { createAccountPqEnrollmentSigningInput, createAccountPqPossessionSigningInput } from '../crypto/accountPqEnrollment.js';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '../crypto/accountMlDsa65.js';
import { deriveEd25519KeyPair, signEd25519Message } from '../crypto/ed25519.js';
import { projectVerifiedOtherResourceRecipientV1 } from '../teams/resourceRecipientKeyPreparationV1.js';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '../crypto/xWingDraft11.js';
import { openEncryptedDataKeyEnvelopeV1, readEncryptedDataKeyEnvelopeV1Tag } from '../crypto/encryptedDataKeyEnvelopeV1.js';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import type { AccountScopedContentCryptoMaterial } from '../crypto/accountScopedCipher.js';
import {
  MachineContentKeyPreparationErrorV1,
  prepareMachineContentKeyV1,
  type MachineContentKeyTransitionInputV1,
  type MachinePublishedRowV1,
} from './machineContentKeyTransitionV1.js';

vi.mock('../crypto/pqcWriterActivation.js', () => ({ pqcWriterActivationEnabled: true }));

const seed = new Uint8Array(32).fill(21);
const contentRoot = deriveAccountContentRootV2(seed);
const homeId = 'srv_00000000-0000-4000-8000-000000000001';
let counter = 0;
const randomBytes = (length: number) => new Uint8Array(length).fill(++counter % 251);

/** A Machine whose content was sealed with the Account secret and has no own data key: it always needs conversion. */
const accountSealedRow: MachinePublishedRowV1 = {
  id: 'machine', managedMachineRef: null, kind: 'persistent', metadata: 'sealed-metadata', metadataVersion: 2,
  daemonState: null, daemonStateVersion: 3, dataEncryptionKey: null,
};

async function prepareRecipient() {
  const keys = deriveEd25519KeyPair(seed);
  const signingSeed = deriveAccountSigningSeedV2(seed);
  const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
  const binding = { v: 1 as const, homeId, accountId: 'owner', ed25519Pk: encodeBase64(keys.publicKey, 'base64url'),
    predecessorInstallations: [], mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url'),
    xWingDraft11Pk: encodeBase64(recipient.publicKey, 'base64url') };
  const proof = { binding, incumbentSignature: encodeBase64(signEd25519Message(createAccountPqEnrollmentSigningInput(binding), keys.secretKey), 'base64url'),
    possessionSignature: encodeBase64(await signAccountMlDsa65(createAccountPqPossessionSigningInput(binding), signingSeed, randomBytes), 'base64url') };
  return { signedXWingRecipient: proof, recipientEd25519Pk: binding.ed25519Pk };
}

async function convert(material: AccountScopedContentCryptoMaterial, wrongLocator = false) {
  const recipient = await prepareRecipient();
  let submitted: MachineContentKeyTransitionInputV1 | null = null;
  const opened = await prepareMachineContentKeyV1({
    machineId: 'machine', custodianAccountId: 'owner', targetMode: 'e2ee', material, randomBytes,
    observe: async () => accountSealedRow,
    accountRecipient: { homeId, read: async () => wrongLocator
      ? { ...recipient, recipientEd25519Pk: encodeBase64(new Uint8Array(32).fill(22), 'base64url') } : recipient },
    open: row => ({ encryptionMode: 'e2ee' as const, encryptionKey: new Uint8Array(32).fill(9), row }),
    decodeStored: () => ({ host: 'devbox' }),
    encodeStored: () => 'resealed',
    transition: async input => {
      submitted = input;
      return { kind: 'committed', machine: { ...accountSealedRow, metadata: input.next.metadata, daemonState: input.next.daemonState,
        dataEncryptionKey: input.next.dataEncryptionKey, metadataVersion: 3, daemonStateVersion: 4 } };
    },
  });
  return { opened, submitted: submitted as MachineContentKeyTransitionInputV1 | null };
}

describe('ordinary Machine conversion with the PQC writers switched on', () => {
  it('builds the owner proposal in the current format from the admitted content root', async () => {
    const { submitted } = await convert({ type: 'legacy', secret: new Uint8Array(32).fill(5), contentRoot });
    const envelope = decodeBase64(submitted!.next.dataEncryptionKey);
    expect(readEncryptedDataKeyEnvelopeV1Tag(envelope)).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
    const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
    expect(openEncryptedDataKeyEnvelopeV1({ envelope, purpose: 'machine', recipient, kem: await loadXWingDraft11() })).toHaveLength(32);
  });

  it('converts for a rotated custodian that holds only the current content root', async () => {
    const { submitted } = await convert({ type: 'contentRoot', contentRoot });
    const envelope = decodeBase64(submitted!.next.dataEncryptionKey);
    expect(readEncryptedDataKeyEnvelopeV1Tag(envelope)).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
  });

  it('names the Account X-Wing key of the sealing root, so the Home can refuse an earlier generation', async () => {
    const { submitted } = await convert({ type: 'contentRoot', contentRoot });
    const proof = await prepareRecipient();
    expect(submitted!.recipientContentPublicKeyFingerprint)
      .toBe(projectVerifiedOtherResourceRecipientV1(proof.signedXWingRecipient.binding).bindingFingerprint);
  });

  it('refuses a signed proof with a different independently admitted locator', async () => {
    await expect(convert({ type: 'contentRoot', contentRoot }, true))
      .rejects.toMatchObject({ constructor: MachineContentKeyPreparationErrorV1, code: 'encryption_material_unavailable' });
  });

  it('surfaces the typed refusal when no current content root is held', async () => {
    await expect(convert({ type: 'legacy', secret: new Uint8Array(32).fill(5) }))
      .rejects.toMatchObject({ constructor: MachineContentKeyPreparationErrorV1, code: 'encryption_material_unavailable' });
  });
});
