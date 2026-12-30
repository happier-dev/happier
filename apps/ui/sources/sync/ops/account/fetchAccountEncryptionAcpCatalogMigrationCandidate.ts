import { openAccountScopedStoredContentWithHistory } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { rethrowHomeDomainReadRefusal } from '@/sync/api/home/homeDomainHttpFailure';
import type { AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { readAcpCatalogRow } from '@/sync/api/account/apiAcpCatalog';
import type { ServerFetch } from '@/sync/http/client';
import { ACP_CATALOG_ACCOUNT_CIPHER_KIND_V1, openAcpCatalogContentV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import type { AccountEncryptionAcpCatalogMigrationCandidate } from './buildAccountEncryptionAcpCatalogDirective';

/** Census does not initialize or transfer source Settings during an Account conversion. */
export async function fetchAccountEncryptionAcpCatalogMigrationCandidate(params: Readonly<{
  storage: AccountScopedStorageContext; request: ServerFetch; assertCurrent(): void;
}>): Promise<AccountEncryptionAcpCatalogMigrationCandidate | undefined> {
  const row = await readAcpCatalogRow(params).catch(rethrowHomeDomainReadRefusal);
  if (row.status === 'absent') return undefined;
  if (row.status === 'deleted') return { revision: row.revision, record: null };
  if (row.status !== 'present') throw new Error('ACP catalog migration census is unavailable');
  const { mode, material, readPredecessorHistory } = params.storage;
  const opened = await openAccountScopedStoredContentWithHistory({ kind: ACP_CATALOG_ACCOUNT_CIPHER_KIND_V1,
    mode, content: row.content, readPredecessorHistory }, predecessorHistory =>
    openAcpCatalogContentV1({ mode, material, content: row.content, predecessorHistory, admission: 'migration' }));
  if (opened.status !== 'opened') throw new Error('ACP catalog migration census is incomplete or unavailable');
  return { revision: row.revision, record: opened.record, migrationSource: opened.migrationSource };
}
