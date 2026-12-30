import { WorkspaceExecutionConfigStorageUnavailableV1Schema } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigRowV1';
import { createWorkspaceExecutionConfigApiV1 } from '@/sync/api/workspaces/workspaceExecutionConfig';
import { withHomeDomainReadRefusal } from '@/sync/api/home/homeDomainHttpFailure';
import { createStoredWorkspaceExecutionConfigContentReaderV1, WorkspaceExecutionConfigContentErrorV1 } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigClientV1';
import type { AccountEncryptionWorkspaceExecutionConfigMigrationCandidate } from './buildAccountEncryptionWorkspaceExecutionConfigDirective';

/** The transition consumes the complete Home census, including unavailable-row failures. */
export async function fetchAccountEncryptionWorkspaceExecutionConfigMigrationCandidates(params: Readonly<{
  storage: Parameters<typeof createStoredWorkspaceExecutionConfigContentReaderV1>[0];
  request(path: string, init?: RequestInit): Promise<Response>;
}>): Promise<readonly AccountEncryptionWorkspaceExecutionConfigMigrationCandidate[]> {
  if (params.storage.mode === 'e2ee' && !params.storage.material) throw new WorkspaceExecutionConfigContentErrorV1('locked');
  const { rows } = await createWorkspaceExecutionConfigApiV1({
    request: withHomeDomainReadRefusal(params.request, 'Workspace execution configuration census is unavailable',
      { routeSchema: WorkspaceExecutionConfigStorageUnavailableV1Schema }),
  }).list();
  const reader = createStoredWorkspaceExecutionConfigContentReaderV1(params.storage);
  try {
    return await Promise.all(rows.flatMap(row => row.content === null ? [] : [
      reader.open(row.rowId, row.content).then(value => ({ rowId: row.rowId, revision: row.revision, value })),
    ]));
  } finally {
    reader.dispose();
  }
}
