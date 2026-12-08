import { describe, expect, it, vi } from 'vitest';

import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { deriveAccountXWingSeedV1 } from '../crypto/keyDerivation.js';
import { createXWingDraft11Recipient } from '../crypto/xWingDraft11.js';
import { openEncryptedDataKeyEnvelopeV1, readEncryptedDataKeyEnvelopeV1Tag } from '../crypto/encryptedDataKeyEnvelopeV1.js';
import { ENCRYPTED_DATA_KEY_SELF_TAG } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import type { AccountScopedContentCryptoMaterial } from '../crypto/accountScopedCipher.js';
import {
  MachineContentKeyPreparationErrorV1,
  prepareMachineContentKeyV1,
  type MachineContentKeyTransitionInputV1,
  type MachinePublishedRowV1,
} from './machineContentKeyTransitionV1.js';

vi.mock('../crypto/pqcWriterActivation.js', () => ({ pqcWriterActivationEnabled: true }));

const contentRoot = new Uint8Array(32).fill(21);
let counter = 0;
const randomBytes = (length: number) => new Uint8Array(length).fill(++counter % 251);

/** A Machine whose content was sealed with the Account secret and has no own data key: it always needs conversion. */
const accountSealedRow: MachinePublishedRowV1 = {
  id: 'machine', managedMachineRef: null, kind: 'persistent', metadata: 'sealed-metadata', metadataVersion: 2,
  daemonState: null, daemonStateVersion: 3, dataEncryptionKey: null,
};

async function convert(material: AccountScopedContentCryptoMaterial) {
  let submitted: MachineContentKeyTransitionInputV1 | null = null;
  const opened = await prepareMachineContentKeyV1({
    machineId: 'machine', custodianAccountId: 'owner', targetMode: 'e2ee', material, randomBytes,
    observe: async () => accountSealedRow,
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
    expect(readEncryptedDataKeyEnvelopeV1Tag(envelope)).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
    expect(openEncryptedDataKeyEnvelopeV1({ envelope, purpose: 'machine', contentRoot })).toHaveLength(32);
  });

  it('converts for a rotated custodian that holds only the current content root', async () => {
    const { submitted } = await convert({ type: 'contentRoot', contentRoot });
    const envelope = decodeBase64(submitted!.next.dataEncryptionKey);
    expect(readEncryptedDataKeyEnvelopeV1Tag(envelope)).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
  });

  it('names the Account X-Wing key of the sealing root, so the Home can refuse an earlier generation', async () => {
    const { submitted } = await convert({ type: 'contentRoot', contentRoot });
    const { publicKey } = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
    expect(submitted!.accountXWingPk).toBe(encodeBase64(publicKey, 'base64url'));
  });

  it('surfaces the typed refusal when no current content root is held', async () => {
    await expect(convert({ type: 'legacy', secret: new Uint8Array(32).fill(5) }))
      .rejects.toMatchObject({ constructor: MachineContentKeyPreparationErrorV1, code: 'encryption_material_unavailable' });
  });
});
