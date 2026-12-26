import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { QualifiedConnectedAccountCredentialPayloadV1Schema, type QualifiedConnectedAccountCredentialPayloadV1 } from './qualifiedConnectedAccountCredentialPayloadV1.js';
export {
  QualifiedConnectedAccountCredentialPayloadV1Schema,
  QualifiedConnectedAccountCredentialValuesV1Schema,
  type QualifiedConnectedAccountCredentialPayloadV1,
} from './qualifiedConnectedAccountCredentialPayloadV1.js';
export { QualifiedConnectedAccountCredentialKeyV1Schema } from './qualifiedConnectedAccountCredentialKeyV1.js';

import {
  openAccountScopedBlobCiphertext,
  openAccountScopedBlobCiphertextWithHistory,
  sealAccountScopedBlobCiphertext,
  type AccountScopedBlobKind,
  type AccountScopedContentCryptoMaterial,
  type AdmittedAccountWritePolicy,
} from '../crypto/accountScopedCipher.js';
import {
  StoredJsonContentEnvelopeSchema,
  type StoredJsonContentEnvelope,
} from '../storage/storedJsonContentEnvelope.js';

export type QualifiedConnectedAccountContentKind =
  | 'attempt'
  | 'credential'
  | 'configuration';

export class QualifiedConnectedAccountCredentialSecretUnavailableError extends Error {
  readonly code = 'connected_account_credential_secret_unavailable' as const;
  constructor() {
    super('A Connected Account credential secret is unavailable');
    this.name = 'QualifiedConnectedAccountCredentialSecretUnavailableError';
  }
}

/**
 * The one late resolution of referenced credential secrets. Readers that hand
 * credential values to a consumer call this; writers keep the unresolved
 * payload so a re-seal never copies resource bytes back into the credential.
 */
export async function resolveQualifiedConnectedAccountCredentialValuesV1(
  payload: QualifiedConnectedAccountCredentialPayloadV1,
  readSecret: (reference: string) => Promise<string | null>,
): Promise<Readonly<{ v: 1; values: Readonly<Record<string, string>> }>> {
  const refs = Object.entries(payload.secretRefs ?? {});
  if (refs.length === 0) return { v: 1, values: payload.values };
  const values: Record<string, string> = { ...payload.values };
  for (const [key, reference] of refs) {
    const value = await readSecret(reference);
    if (typeof value !== 'string') throw new QualifiedConnectedAccountCredentialSecretUnavailableError();
    values[key] = value;
  }
  return { v: 1, values: QualifiedConnectedAccountCredentialPayloadV1Schema.parse({ v: 1, values }).values };
}

const accountScopedBlobKindByContent = {
  attempt: 'qualified_connected_account_attempt_transaction',
  configuration: 'qualified_connected_account_configuration',
  credential: 'connected_service_credential',
} as const satisfies Record<QualifiedConnectedAccountContentKind, AccountScopedBlobKind>;

type SealParams =
  | Readonly<{
      kind: QualifiedConnectedAccountContentKind;
      accountMode: 'plain';
      payload: unknown;
      randomBytes: (length: number) => Uint8Array;
    }>
  | Readonly<{
      kind: QualifiedConnectedAccountContentKind;
      accountMode: 'e2ee';
      material: AccountScopedContentCryptoMaterial;
      writePolicy: AdmittedAccountWritePolicy;
      payload: unknown;
      randomBytes: (length: number) => Uint8Array;
    }>;

type OpenParams =
  | Readonly<{
      kind: QualifiedConnectedAccountContentKind;
      accountMode: 'plain';
      envelope: StoredJsonContentEnvelope;
    }>
  | Readonly<{
      kind: QualifiedConnectedAccountContentKind;
      accountMode: 'e2ee';
      material: AccountScopedContentCryptoMaterial;
      envelope: StoredJsonContentEnvelope;
    }>;

export function sealQualifiedConnectedAccountContentEnvelope(
  params: SealParams,
): StoredJsonContentEnvelope {
  if (params.accountMode === 'plain') {
    return StoredJsonContentEnvelopeSchema.parse({
      t: 'plain',
      v: params.payload,
    });
  }
  const ciphertext = sealAccountScopedBlobCiphertext({
    ...params,
    kind: accountScopedBlobKindByContent[params.kind],
  });
  return StoredJsonContentEnvelopeSchema.parse({
    t: 'encrypted',
    c: ciphertext,
  });
}

export async function openQualifiedConnectedAccountContentEnvelopeResultWithHistory(
  params: OpenParams & Pick<Parameters<typeof openAccountScopedBlobCiphertextWithHistory>[0], 'readPredecessorHistory'>,
): Promise<ReturnType<typeof openQualifiedConnectedAccountContentEnvelopeResult>> {
  if (!params.readPredecessorHistory || params.accountMode === 'plain') return openQualifiedConnectedAccountContentEnvelopeResult(params);
  const envelope = StoredJsonContentEnvelopeSchema.parse(params.envelope);
  if (envelope.t !== 'encrypted') return { status: 'unavailable' };
  const opened = await openAccountScopedBlobCiphertextWithHistory({
    kind: accountScopedBlobKindByContent[params.kind],
    material: params.material,
    ciphertext: envelope.c,
    readPredecessorHistory: params.readPredecessorHistory,
  });
  return opened ? { status: 'opened', value: opened.value } : { status: 'unavailable' };
}

export function openQualifiedConnectedAccountContentEnvelope(
  params: OpenParams,
): unknown | null {
  const result = openQualifiedConnectedAccountContentEnvelopeResult(params);
  return result.status === 'opened' ? result.value ?? null : null;
}

/** Distinguishes a successfully decoded null draft from unavailable ciphertext. */
export function openQualifiedConnectedAccountContentEnvelopeResult(
  params: OpenParams,
): Readonly<{ status: 'opened'; value: unknown }> | Readonly<{ status: 'unavailable' }> {
  const envelope = StoredJsonContentEnvelopeSchema.parse(params.envelope);
  if (params.accountMode === 'plain') {
    return envelope.t === 'plain' ? { status: 'opened', value: envelope.v } : { status: 'unavailable' };
  }
  if (envelope.t !== 'encrypted') return { status: 'unavailable' };
  const opened = openAccountScopedBlobCiphertext({
    kind: accountScopedBlobKindByContent[params.kind],
    material: params.material,
    ciphertext: envelope.c,
  });
  return opened ? { status: 'opened', value: opened.value } : { status: 'unavailable' };
}
