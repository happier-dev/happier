import type { AccountScopedContentCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { openQualifiedConnectedAccountContentEnvelopeResultWithHistory, sealQualifiedConnectedAccountContentEnvelope,
  type QualifiedConnectedAccountContentKind } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';

import { requireAccountEncryptionCredentials } from '@/api/client/encryptionKey';
import type { StoredCredentials } from '@/persistence';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';

export { resolveCliAccountScopedCryptoMaterial as resolveConnectedAccountCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';

/**
 * Required only once the persisted Account mode is `e2ee`. Missing material for an
 * E2EE Account fails closed instead of falling back to a plain representation.
 */
export function requireConnectedAccountCryptoMaterial(
  credentials: StoredCredentials,
  material: AccountScopedContentCryptoMaterial | null,
): AccountScopedContentCryptoMaterial {
  if (material) return material;
  requireAccountEncryptionCredentials(credentials);
  throw new Error(
    'Account encryption credentials unexpectedly resolved without crypto material',
  );
}

/** Asks Home for the fresh Account mode, write policy and material once, then seals with them. */
export async function admitConnectedAccountContentSeal(input: Readonly<{
  credentials: StoredCredentials;
  kind: QualifiedConnectedAccountContentKind;
  accountMode: 'plain' | 'e2ee';
  randomBytes: (length: number) => Uint8Array;
  signal?: AbortSignal;
  serverBaseUrl?: string;
}>) {
  const { credentials, kind, accountMode, randomBytes, signal, serverBaseUrl } = input;
  if (accountMode === 'plain') {
    return (payload: unknown) => sealQualifiedConnectedAccountContentEnvelope({ kind, accountMode, payload, randomBytes });
  }
  const admitted = await resolveCliAccountContentStorageContext({ credentials, signal, serverBaseUrl });
  if (admitted.mode !== 'e2ee') throw new Error('connected_account_storage_mode_mismatch');
  return (payload: unknown) => sealQualifiedConnectedAccountContentEnvelope({
    kind,
    accountMode,
    material: admitted.material,
    payload,
    randomBytes,
    writePolicy: admitted.admittedWritePolicy,
  });
}

export async function sealConnectedAccountCredentialForWrite(input: Readonly<{
  credentials: StoredCredentials;
  payload: unknown;
  randomBytes: (length: number) => Uint8Array;
  signal?: AbortSignal;
  serverBaseUrl?: string;
}>) {
  return sealConnectedAccountContentForWrite({ ...input, accountMode: 'e2ee', kind: 'credential' });
}

export async function sealConnectedAccountContentForWrite({ payload, ...input }:
  Parameters<typeof admitConnectedAccountContentSeal>[0] & Readonly<{ payload: unknown }>) {
  return (await admitConnectedAccountContentSeal(input))(payload);
}

export async function openConnectedAccountContent(input: Readonly<{
  credentials: StoredCredentials;
  kind: QualifiedConnectedAccountContentKind;
  accountMode: 'plain' | 'e2ee';
  envelope: Parameters<typeof openQualifiedConnectedAccountContentEnvelopeResultWithHistory>[0]['envelope'];
  signal?: AbortSignal;
  serverBaseUrl?: string;
}>) {
  const { credentials, kind, accountMode, envelope, signal } = input;
  if (accountMode === 'plain') return openQualifiedConnectedAccountContentEnvelopeResultWithHistory({ kind, accountMode, envelope });
  const encryption = credentials.encryption;
  const needsHistory = encryption && encryption.type !== 'dataKey' && encryption.recoveryLocator;
  const serverBaseUrl = input.serverBaseUrl ?? resolveServerHttpBaseUrl();
  return openQualifiedConnectedAccountContentEnvelopeResultWithHistory({
    kind, accountMode, envelope,
    material: requireConnectedAccountCryptoMaterial(credentials, resolveCliAccountScopedCryptoMaterial(credentials)),
    ...(needsHistory ? { readPredecessorHistory: async () => {
      const admitted = await resolveCliAccountContentStorageContext({ credentials, signal, serverBaseUrl, usage: 'identity' });
      if (admitted.mode !== 'e2ee') throw new Error('connected_account_storage_mode_mismatch');
      return await admitted.readPredecessorHistory?.() ?? null;
    } } : {}),
  });
}
