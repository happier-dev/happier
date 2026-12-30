import { openAccountScopedStoredContentWithHistory } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { homeDomainReadResponseError } from '@/sync/api/home/homeDomainHttpFailure';
import type { AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, ProviderConnectionsRowReadResponseV1Schema,
  PROVIDER_CONNECTIONS_ACCOUNT_CIPHER_KIND_V1, openProviderConnectionsContentV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import type { AccountEncryptionProviderConnectionsMigrationCandidate } from './buildAccountEncryptionProviderConnectionsDirective';

/** Read the actual captured Home row; cached display content cannot authorize conversion. */
export async function fetchAccountEncryptionProviderConnectionsMigrationCandidate(params: Readonly<{
  storage: AccountScopedStorageContext; request(path: string, init?: RequestInit): Promise<Response>;
}>): Promise<AccountEncryptionProviderConnectionsMigrationCandidate | undefined> {
  const response = await params.request(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, { method: 'GET' });
  if (!response.ok) throw await homeDomainReadResponseError(response, 'Provider catalog migration census is unavailable');
  const row = ProviderConnectionsRowReadResponseV1Schema.parse(await response.json());
  if (row.status === 'absent') return undefined;
  if (row.status === 'deleted') return { revision: row.revision, catalog: null };
  if (row.status !== 'present') throw new Error(row.status);
  const { mode, material, readPredecessorHistory } = params.storage;
  const opened = await openAccountScopedStoredContentWithHistory({ kind: PROVIDER_CONNECTIONS_ACCOUNT_CIPHER_KIND_V1,
    mode, content: row.content, readPredecessorHistory }, predecessorHistory =>
    openProviderConnectionsContentV1({ mode, material, content: row.content, predecessorHistory, admission: 'migration' }));
  if (opened.status !== 'opened') throw new Error(opened.status === 'partial' ? 'Provider catalog migration census is incomplete' : opened.reason);
  return { revision: row.revision, catalog: opened.catalog, migrationSource: opened.migrationSource };
}
