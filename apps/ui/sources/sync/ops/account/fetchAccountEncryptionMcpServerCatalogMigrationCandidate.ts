import { openAccountScopedStoredContentWithHistory } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { rethrowHomeDomainReadRefusal } from '@/sync/api/home/homeDomainHttpFailure';
import type { AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { fetchMcpServerCatalogRowV1 } from '@/sync/api/account/apiMcpServerCatalog';
import { MCP_SERVER_CATALOG_ACCOUNT_CIPHER_KIND_V1, openMcpServerCatalogContentV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import type { AccountEncryptionMcpServerCatalogMigrationCandidate } from './buildAccountEncryptionMcpServerCatalogDirective';

/** Conversion opens the actual complete row, never a cached partial display projection. */
export async function fetchAccountEncryptionMcpServerCatalogMigrationCandidate(input: Readonly<{
  storage: AccountScopedStorageContext;
  request(path: string, init?: RequestInit): Promise<Response>; assertCurrent?: () => void;
}>): Promise<AccountEncryptionMcpServerCatalogMigrationCandidate | undefined> {
  const row = await fetchMcpServerCatalogRowV1(input).catch(rethrowHomeDomainReadRefusal);
  if (row.status === 'absent') return undefined;
  if (row.status === 'deleted') return { revision: row.revision, catalog: null };
  if (row.status !== 'present') throw new Error('MCP catalog migration inventory is unavailable');
  const { mode, material, readPredecessorHistory } = input.storage;
  const opened = await openAccountScopedStoredContentWithHistory({ kind: MCP_SERVER_CATALOG_ACCOUNT_CIPHER_KIND_V1,
    mode, content: row.content, readPredecessorHistory }, predecessorHistory =>
    openMcpServerCatalogContentV1({ mode, material, content: row.content, predecessorHistory, admission: 'migration' }));
  if (opened.status !== 'opened') throw new Error('MCP catalog migration inventory is incomplete or unavailable');
  return { revision: row.revision, catalog: opened.catalog, migrationSource: opened.migrationSource };
}
