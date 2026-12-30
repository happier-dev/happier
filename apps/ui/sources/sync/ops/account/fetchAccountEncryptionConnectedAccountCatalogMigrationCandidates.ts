import { openAccountScopedStoredContentWithHistory } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { homeDomainReadResponseError } from '@/sync/api/home/homeDomainHttpFailure';
import type { AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1, ConnectedAccountCatalogRowReadResponseV1Schema,
  connectedAccountCatalogCipherKindV1, openConnectedAccountCatalogContentV1, type ConnectedAccountCatalogKeyV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import type { AccountEncryptionConnectedAccountCatalogMigrationCandidates } from './buildAccountEncryptionConnectedAccountCatalogDirectives';

/** Read both actual captured Home rows; display projections cannot authorize conversion. */
export async function fetchAccountEncryptionConnectedAccountCatalogMigrationCandidates(params: Readonly<{
  storage: AccountScopedStorageContext; request(path: string, init?: RequestInit): Promise<Response>;
  assertCurrent?: () => void;
}>): Promise<AccountEncryptionConnectedAccountCatalogMigrationCandidates> {
  params.assertCurrent?.();
  const read = async (key: ConnectedAccountCatalogKeyV1) => {
    const response = await params.request(`${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/${key}`, { method: 'GET' });
    params.assertCurrent?.();
    if (!response.ok) throw await homeDomainReadResponseError(response, 'Connected catalog migration census is unavailable');
    const row = ConnectedAccountCatalogRowReadResponseV1Schema.parse(await response.json());
    params.assertCurrent?.();
    if (row.status === 'absent') return undefined;
    if (row.status === 'deleted') return { revision: row.revision, migrationSource: null };
    if (row.status !== 'present') throw new Error(row.status);
    const { mode, material, readPredecessorHistory } = params.storage;
    const opened = await openAccountScopedStoredContentWithHistory({ kind: connectedAccountCatalogCipherKindV1(key),
      mode, content: row.content, readPredecessorHistory }, predecessorHistory =>
      openConnectedAccountCatalogContentV1({ key, mode, material, content: row.content, predecessorHistory, admission: 'migration' }));
    if (opened.status !== 'opened') throw new Error(opened.status === 'partial'
      ? 'Connected catalog migration census is incomplete' : opened.reason);
    return { revision: row.revision, migrationSource: opened.migrationSource };
  };
  const [connectedConfigurations, connectedPurposes] = await Promise.all([read('configurations'), read('purposes')]);
  params.assertCurrent?.();
  return { ...(connectedConfigurations ? { connectedConfigurations } : {}),
    ...(connectedPurposes ? { connectedPurposes } : {}) };
}
