import type { RecoveryContentHistory } from '../auth/recoveryHistoryV1.js';
import { openEncryptedDataKeyEnvelopeV1 } from './encryptedDataKeyEnvelopeV1.js';
import {
  ENCRYPTED_DATA_KEY_OTHER_TAG,
  ENCRYPTED_DATA_KEY_SELF_TAG,
  readEncryptedDataKeyEnvelopeV1Tag,
} from './encryptedDataKeyEnvelopeFormatV1.js';
import { deriveAccountXWingSeedV1, deriveDataKeyReadSelfWrappingKeyV1, type DataKeyReadBindingV1, type EncryptedDataKeyPurpose } from './keyDerivation.js';
import type { XWingBoxDigest, XWingDraft11Recipient } from './xWingBoxV1.js';
import type { XWingDraft11KeygenKem } from './xWingDraft11.js';

type Predecessor =
  | Readonly<{ kind: 'legacy'; key: Uint8Array }>
  | Readonly<{ kind: 'root'; key: Uint8Array; index: number }>;

/** The shared fallback order, after the reader has tried current custody and borrowed its admitted history. */
export function* accountDataKeyPredecessorsV1(
  history: Partial<RecoveryContentHistory> | null | undefined,
): Generator<Predecessor> {
  if (history?.legacyContentKey) yield { kind: 'legacy', key: history.legacyContentKey };
  for (const [index, key] of (history?.predecessorContentRoots ?? []).entries()) {
    yield { kind: 'root', key, index };
  }
}

/** Open rooted envelopes within one read. The caller owns the root and finishes the read in finally. */
export function createAccountDataKeyRootOpenerV1(kem: XWingDraft11KeygenKem, digest?: XWingBoxDigest) {
  let recipients: Map<object, XWingDraft11Recipient> | undefined = new Map();
  return {
    open(envelope: Uint8Array, input: DataKeyReadBindingV1 | Exclude<EncryptedDataKeyPurpose, 'library-item'>,
      root: Uint8Array, identity: object = root): Uint8Array | null {
      const binding = typeof input === 'string' ? { purpose: input } : input;
      const tag = readEncryptedDataKeyEnvelopeV1Tag(envelope);
      if (tag === ENCRYPTED_DATA_KEY_SELF_TAG) {
        if (root.byteLength !== 32) return null;
        const selfWrappingKey = deriveDataKeyReadSelfWrappingKeyV1(root, binding);
        try {
          return openEncryptedDataKeyEnvelopeV1({ envelope, selfWrappingKey });
        } finally { selfWrappingKey.fill(0); }
      }
      const { purpose } = binding;
      if (tag !== ENCRYPTED_DATA_KEY_OTHER_TAG || purpose === 'library-item' || purpose === 'library-item-unbound') return null;
      let recipient = recipients?.get(identity);
      if (!recipient) {
        const seed = deriveAccountXWingSeedV1(root);
        try {
          recipient = kem.keygen(seed);
          recipients?.set(identity, recipient);
        } finally { seed.fill(0); }
      }
      try {
        return openEncryptedDataKeyEnvelopeV1({ envelope, purpose, recipient, kem, digest });
      } finally {
        if (!recipients) recipient.secretKey.fill(0);
      }
    },
    dispose(): void {
      for (const recipient of recipients?.values() ?? []) recipient.secretKey.fill(0);
      recipients = undefined;
    },
  };
}
