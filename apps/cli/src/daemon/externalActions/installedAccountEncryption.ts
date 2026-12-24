import { projectExternalActionAccountMaterialV2 } from '@happier-dev/protocol/actions/externalActionEncryption';

import { readAccountMadeSessionDataKey } from '@/api/session/limitedApiTokenSessionKey';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { readAccountE2eeCustody, type StoredCredentials } from '@/persistence';
import type { ResolveExternalActionEncryption } from './executeExternalAction';

type InstalledAccountEncryption = Required<Pick<NonNullable<Awaited<ReturnType<ResolveExternalActionEncryption>>>,
  'material' | 'accountContentEncryption' | 'readOwnSessionDataKey'>>;

/** What this Machine's signed-in Account can open: sealed requests, and content its own assistant was allowed to relay. */
export function projectInstalledAccountEncryption(credentials: StoredCredentials): InstalledAccountEncryption | null {
  const material = resolveCliAccountScopedCryptoMaterial(credentials, 'read');
  return material && { material: projectExternalActionAccountMaterialV2(material),
    accountContentEncryption: readAccountE2eeCustody(credentials) === 'active' ? credentials.encryption : null,
    readOwnSessionDataKey: (sessionId, signal) => readAccountMadeSessionDataKey(credentials, sessionId, signal) };
}
