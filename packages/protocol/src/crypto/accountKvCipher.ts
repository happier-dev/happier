import nacl from 'tweetnacl';
import {
  assertAccountScopedLegacyWriteMaterial,
  openAccountScopedJsonFrameV2,
  resolveAccountContentSecretKey,
  resolveAccountScopedCipherKeyV2,
  sealAccountScopedJsonFrameV2,
  type AccountScopedContentCryptoMaterial,
  type AdmittedAccountWritePolicy,
} from './accountScopedCipher.js';
import { ACCOUNT_SCOPED_BLOB_V2_PREFIX, ACCOUNT_SCOPED_RAW_KV_KIND_BYTE, readAccountScopedCiphertextKindByte } from './accountScopedCipherEnvelope.js';
import { decodeBase64, encodeBase64 } from './base64.js';
import { parseSerializedJsonValue } from './serializedJsonValue.js';
import { serializeSessionDataKeyValue, type SessionDataKeyOpenResult } from './sessionDataKeyBundleV0.js';
import { StoredJsonContentEnvelopeSchema } from '../storage/storedJsonContentEnvelope.js';
import type { RecoverySelectedResealHistory } from '../auth/recoveryHistoryV1.js';

/** Platform adapters implement AES-GCM V0; selection and legacy reads live here. */
export type AccountKvDataKeyCipher = Readonly<{
  seal: (value: unknown) => Promise<string>;
  open: (encoded: string) => Promise<SessionDataKeyOpenResult>;
}>;
export type AccountKvCipher = Readonly<{
  seal: (value: unknown) => Promise<string>;
  /** Ciphertext for a higher-level wire envelope, without a second KV transport wrapper. */
  sealEncrypted: (value: unknown) => Promise<string>;
  open: (encoded: string) => Promise<Readonly<{ value: unknown }>>;
}>;

export class AccountKvCipherError extends Error {
  constructor(readonly code: 'account_stored_json_mode_mismatch' | 'account_kv_content_unreadable'
    | 'account_stored_json_encryption_material_unavailable') {
    super(code === 'account_stored_json_mode_mismatch'
      ? 'Stored Account content does not match its authoritative encryption mode'
      : code === 'account_stored_json_encryption_material_unavailable'
        ? 'Account encryption material is unavailable for encrypted content'
        : 'The encrypted Account KV record could not be opened');
    this.name = 'AccountKvCipherError';
  }
}

/** Persisted Account mode selects representation, never the writer's credential kind. */
export function createAccountKvCipher(params: Readonly<{
  mode: 'plain' | 'e2ee';
  material: AccountScopedContentCryptoMaterial | null;
  dataKeyCipher: (key: Uint8Array) => AccountKvDataKeyCipher;
  /** Opening requires no write authorization. Sealing encrypted rows does. */
  writePolicy?: AdmittedAccountWritePolicy;
  randomBytes?: (length: number) => Uint8Array;
  /** Read-only recovery material owned by this open; cleared before it returns. */
  readPredecessorHistory?: () => Promise<RecoverySelectedResealHistory | null>;
}>): AccountKvCipher {
  // Plain Accounts do not even construct a key-bearing platform adapter.
  const material = params.mode === 'e2ee' ? params.material : null;
  if (params.mode === 'e2ee' && !material) {
    throw new AccountKvCipherError('account_stored_json_encryption_material_unavailable');
  }
  let aes: AccountKvDataKeyCipher | undefined;
  let v2Key: Uint8Array | undefined;
  function readAes() {
    if (!material || material.type === 'contentRoot') throw new AccountKvCipherError('account_kv_content_unreadable');
    return aes ??= params.dataKeyCipher(resolveAccountContentSecretKey(material));
  }
  const readV2Key = () => v2Key ??= resolveAccountScopedCipherKeyV2(material!, 'raw_kv');
  async function openWithHistory(
    open: (history: RecoverySelectedResealHistory) => Promise<Readonly<{ value: unknown }> | null> | Readonly<{ value: unknown }> | null,
  ): Promise<Readonly<{ value: unknown }>> {
    const history = await params.readPredecessorHistory?.();
    if (history) {
      try {
        const opened = await open(history);
        if (opened) return opened;
      } finally {
        history.legacyContentKey.fill(0);
        history.legacySecretboxKey?.fill(0);
        for (const root of history.predecessorContentRoots) root.fill(0);
      }
    }
    throw new AccountKvCipherError('account_kv_content_unreadable');
  }
  async function openV2(ciphertext: string): Promise<Readonly<{ value: unknown }>> {
    if (!material) throw new AccountKvCipherError('account_stored_json_mode_mismatch');
    const opened = openAccountScopedJsonFrameV2('raw_kv', ciphertext, readV2Key);
    if (opened) return opened;
    if (readAccountScopedCiphertextKindByte(ciphertext, 'canonical') !== ACCOUNT_SCOPED_RAW_KV_KIND_BYTE) {
      throw new AccountKvCipherError('account_kv_content_unreadable');
    }
    return await openWithHistory(({ predecessorContentRoots }) => {
      for (const contentRoot of predecessorContentRoots) {
        const key = resolveAccountScopedCipherKeyV2({ type: 'contentRoot', contentRoot }, 'raw_kv');
        try {
          const previous = openAccountScopedJsonFrameV2('raw_kv', ciphertext, () => key);
          if (previous) return previous;
        } finally { key.fill(0); }
      }
      return null;
    });
  }
  const switched = params.writePolicy?.writeRule === 'current';
  async function sealEncrypted(value: unknown): Promise<string> {
    if (!material) throw new AccountKvCipherError('account_stored_json_mode_mismatch');
    if (!params.writePolicy) throw new AccountKvCipherError('account_stored_json_encryption_material_unavailable');
    if (!switched) {
      assertAccountScopedLegacyWriteMaterial(material);
      return await readAes().seal(value);
    }
    return sealAccountScopedJsonFrameV2({
      kind: 'raw_kv', key: readV2Key(), serialized: serializeSessionDataKeyValue(value),
      randomBytes: params.randomBytes ?? nacl.randomBytes,
    });
  }
  return {
    sealEncrypted,
    seal: async value => {
      if (!material) return encodeBase64(new TextEncoder().encode(JSON.stringify({ t: 'plain', v: value })));
      const ciphertext = await sealEncrypted(value);
      // UserKVStore's transport encodes stored bytes in Base64.
      return switched ? encodeBase64(new TextEncoder().encode(JSON.stringify({ t: 'encrypted', c: ciphertext }))) : ciphertext;
    },
    open: async encoded => {
      if (encoded.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)) return openV2(encoded);
      let bytes: Uint8Array;
      try { bytes = decodeBase64(encoded); }
      catch { throw new AccountKvCipherError(params.mode === 'plain' ? 'account_stored_json_mode_mismatch' : 'account_kv_content_unreadable'); }
      let json: unknown;
      let isJson = false;
      try { json = JSON.parse(new TextDecoder().decode(bytes)); isJson = true; }
      catch { /* Released raw ciphertext has no JSON envelope. */ }
      const envelope = isJson ? StoredJsonContentEnvelopeSchema.safeParse(json) : null;
      if (isJson && !envelope?.success) throw new AccountKvCipherError('account_kv_content_unreadable');
      const content = envelope?.success ? envelope.data : null;
      if ((content?.t === 'plain' ? 'plain' : 'e2ee') !== params.mode) {
        throw new AccountKvCipherError('account_stored_json_mode_mismatch');
      }
      if (content?.t === 'plain') return { value: content.v };
      const ciphertext = content?.t === 'encrypted' ? content.c : encoded;
      if (ciphertext.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)) return openV2(ciphertext);
      if (material && material.type !== 'contentRoot') {
        const opened = await readAes().open(ciphertext);
        if (opened.status === 'authenticated') return { value: opened.value };
      }
      // A legacy nonce may start with zero too. Only authentication decides which
      // cipher opened it; a failed AES attempt never authorizes plaintext fallback.
      const openSecretbox = (secret: Uint8Array) => {
        try {
          const bundle = content?.t === 'encrypted' ? decodeBase64(content.c) : bytes;
          const plaintext = nacl.secretbox.open(bundle.subarray(nacl.secretbox.nonceLength),
            bundle.subarray(0, nacl.secretbox.nonceLength), secret);
          if (plaintext) return { value: parseSerializedJsonValue(new TextDecoder().decode(plaintext)) };
        } catch { /* Authentication or JSON failure preserves the stored row. */ }
        return null;
      };
      if (material?.type === 'legacy') {
        const opened = openSecretbox(material.secret);
        if (opened) return opened;
      }
      return await openWithHistory(async history => {
        const opened = await params.dataKeyCipher(history.legacyContentKey).open(ciphertext);
        if (opened.status === 'authenticated') return { value: opened.value };
        return history.legacySecretboxKey ? openSecretbox(history.legacySecretboxKey) : null;
      });
    },
  };
}

/** Raw KV transports use this only for a positively identified read outage. */
export class AccountKvReadUnavailableError extends Error {
  readonly code = 'account_kv_unavailable';
  constructor() {
    super('Account KV read is unavailable');
    this.name = 'AccountKvReadUnavailableError';
  }
}

export type AccountKvEncodedSnapshot = Readonly<{ value: string | null; version: number }>;
export type AccountKvJsonSnapshot = Readonly<{ value: unknown; version: number; tombstone?: true }>;

/** Opening a stored row preserves its observed revision and never mutates storage. */
export async function openAccountKvJsonRow(params: Readonly<{
  row: AccountKvEncodedSnapshot;
  cipher: Pick<AccountKvCipher, 'open'>;
  requireCurrent: () => void;
}>): Promise<AccountKvJsonSnapshot> {
  params.requireCurrent();
  if (params.row.value === null) return { value: null, version: params.row.version, tombstone: true };
  const opened = await params.cipher.open(params.row.value);
  params.requireCurrent();
  return { value: opened.value, version: params.row.version };
}
