import type { AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { fetchProjectTrustMigrationInventory } from '@/sync/api/account/apiProjectTrust';
import type { AccountEncryptionProjectTrustMigrationCandidate } from './buildAccountEncryptionProjectTrustDirective';

/** Full census at the captured Home: no cached grant or custodian Account substitutes for the requester. */
export async function fetchAccountEncryptionProjectTrustMigrationCandidates(params: Readonly<{
  storage: AccountScopedStorageContext; request(path: string, init?: RequestInit): Promise<Response>;
}>): Promise<readonly AccountEncryptionProjectTrustMigrationCandidate[]> {
  return fetchProjectTrustMigrationInventory({ ...params.storage, request: params.request });
}
