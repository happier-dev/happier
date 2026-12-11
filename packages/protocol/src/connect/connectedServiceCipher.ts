import {
  openAccountScopedBlobCiphertext,
  sealAccountScopedBlobCiphertext,
  type AccountScopedContentCryptoMaterial,
  type AccountScopedCryptoMaterial,
  type AccountScopedOpenResult,
  type AdmittedAccountWritePolicy,
} from '../crypto/accountScopedCipher.js';
import type { SealedConnectedServiceCredentialV1 } from './connectedServiceSchemas.js';

export function sealConnectedServiceCredentialCiphertext(params: Readonly<{
  material: AccountScopedContentCryptoMaterial;
  payload: unknown;
  randomBytes: (length: number) => Uint8Array;
  writePolicy: AdmittedAccountWritePolicy;
}>): string {
  return sealAccountScopedBlobCiphertext({
    ...params,
    kind: 'connected_service_credential',
  });
}

export function openConnectedServiceCredentialCiphertext(params: Readonly<{
  material: AccountScopedContentCryptoMaterial;
  ciphertext: string;
}>): AccountScopedOpenResult {
  return openAccountScopedBlobCiphertext({
    kind: 'connected_service_credential',
    material: params.material,
    ciphertext: params.ciphertext,
  });
}

/** Authenticate the selected credential before preparing a replacement at its revision. */
export function prepareConnectedServiceCredentialReseal(params: Readonly<{
  snapshot: Readonly<{ credentialRevision: string; sealed: SealedConnectedServiceCredentialV1 }> | null;
  material: AccountScopedCryptoMaterial;
  randomBytes: (length: number) => Uint8Array;
  writePolicy: AdmittedAccountWritePolicy;
}>):
    | Readonly<{ status: 'inactive' | 'current' | 'unreadable' }>
    | Readonly<{ status: 'replace'; expectedCredentialRevision: string; sealed: SealedConnectedServiceCredentialV1 }> {
  if (params.writePolicy.writeRule !== 'current') return { status: 'inactive' };
  const { snapshot } = params;
  if (!snapshot) return { status: 'current' };

  const opened = openConnectedServiceCredentialCiphertext({ material: params.material, ciphertext: snapshot.sealed.ciphertext });
  if (!opened || opened.format !== snapshot.sealed.format) return { status: 'unreadable' };
  if (opened.format === 'account_scoped_v2') return { status: 'current' };

  return {
    status: 'replace',
    expectedCredentialRevision: snapshot.credentialRevision,
    sealed: {
      format: 'account_scoped_v2',
      ciphertext: sealConnectedServiceCredentialCiphertext({ ...params, payload: opened.value }),
    },
  };
}

export function openConnectedServiceQuotaSnapshotCiphertext(params: Readonly<{
  material: AccountScopedCryptoMaterial;
  ciphertext: string;
}>): AccountScopedOpenResult {
  return openAccountScopedBlobCiphertext({
    kind: 'connected_service_quota_snapshot',
    material: params.material,
    ciphertext: params.ciphertext,
  });
}
