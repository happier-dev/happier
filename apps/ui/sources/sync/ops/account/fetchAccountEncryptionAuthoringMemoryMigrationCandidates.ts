import { createApiAuthoringMemoryTransport } from '@/sync/api/account/apiAuthoringMemory';
import { rethrowHomeDomainReadRefusal } from '@/sync/api/home/homeDomainHttpFailure';
import { openAuthoringMemoryContent } from '@/sync/encryption/authoringMemoryEncryption';
import type { AccountEncryptionAuthoringMemoryMigrationCandidate } from './buildAccountEncryptionAuthoringMemoryDirective';

/** Reads the complete census at the captured Home rather than a local projection. */
export async function fetchAccountEncryptionAuthoringMemoryMigrationCandidates(params: Readonly<{
  storage: Parameters<typeof openAuthoringMemoryContent>[0];
  request(path: string, init?: RequestInit): Promise<Response>;
}>): Promise<readonly AccountEncryptionAuthoringMemoryMigrationCandidate[]> {
  const { rows } = await createApiAuthoringMemoryTransport({ request: params.request }).list().catch(rethrowHomeDomainReadRefusal);
  return Promise.all(rows.flatMap(row => row.content === null ? [] : [openAuthoringMemoryContent(params.storage, row.key, row.content)
    .then(value => ({ key: row.key, revision: row.revision, value }))]));
}
