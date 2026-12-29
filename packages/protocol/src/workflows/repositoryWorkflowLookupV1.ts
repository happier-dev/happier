import { createRecoverySelectedResealHistoryReader } from '../auth/recoveryHistoryV1.js';
import type { ReadAccountScopedPredecessorHistory } from '../crypto/accountScopedCipher.js';
import { deriveRepositoryWorkflowLookupKeyV1 } from '../crypto/keyDerivation.js';
import type { WorkflowRunRepositorySummariesRequestV1 } from './actionsV1.js';
import type { WorkflowAcceptedRepositorySourceV1 } from './workflowDefinitionRefV1.js';
import type { WorkflowRunAccountEncryptionV1 } from './workflowRunDataKeyV1.js';

export type RepositoryWorkflowLookupSourceV1 = Readonly<{
  projectIdentity: string;
  branch: string | null;
  normalizedRef: string;
}>;

export function projectRepositoryWorkflowLookupSourceV1(
  source: Pick<WorkflowAcceptedRepositorySourceV1, 'branch' | 'checkout' | 'workflow'>,
): RepositoryWorkflowLookupSourceV1 | undefined {
  if (!source.branch || !source.checkout) return undefined;
  return { projectIdentity: source.checkout.projectKey, branch: source.branch, normalizedRef: source.workflow };
}

export function deriveAdmittedRepositoryWorkflowLookupKeyV1(
  scope: Readonly<{ homeId: string | null | undefined; accountId: string }>,
  source: RepositoryWorkflowLookupSourceV1,
  encryption: WorkflowRunAccountEncryptionV1,
): string | undefined {
  if (!scope.homeId) return undefined;
  return deriveRepositoryWorkflowLookupKeyV1({ ...source, accountId: scope.accountId, homeId: scope.homeId },
    { mode: encryption.witness.mode, contentRoot: encryption.material?.material.contentRoot });
}

type RepositoryWorkflowLookupAccountV1 = Readonly<{ mode: 'plain' }> | Readonly<{
  mode: 'e2ee';
  contentRoot?: Uint8Array;
  readPredecessorHistory?: ReadAccountScopedPredecessorHistory;
}>;

/** Prepare an opaque summary request on the authorized Account key holder. */
export async function prepareRepositoryWorkflowRunSummariesV1(
  scope: Readonly<{ homeId: string; accountId: string }>,
  sources: readonly RepositoryWorkflowLookupSourceV1[],
  account: RepositoryWorkflowLookupAccountV1,
): Promise<WorkflowRunRepositorySummariesRequestV1> {
  const byCurrentKey = new Map<string, RepositoryWorkflowLookupSourceV1>();
  for (const source of sources) {
    const key = deriveRepositoryWorkflowLookupKeyV1({ ...scope, ...source }, account);
    if (key) byCurrentKey.set(key, source);
  }
  const repositoryWorkflowLookupKeys = [...byCurrentKey.keys()];
  if (byCurrentKey.size === 0 || account.mode === 'plain' || !account.readPredecessorHistory) return { repositoryWorkflowLookupKeys };

  const history = createRecoverySelectedResealHistoryReader(account.readPredecessorHistory);
  try {
    const selected = await history.read();
    if (!selected?.predecessorContentRoots.length) return { repositoryWorkflowLookupKeys };
    const repositoryPredecessorKeys: NonNullable<WorkflowRunRepositorySummariesRequestV1['repositoryPredecessorKeys']> = {};
    for (const [current, source] of byCurrentKey) {
      const earlier = new Set<string>();
      for (const contentRoot of selected.predecessorContentRoots) {
        const key = deriveRepositoryWorkflowLookupKeyV1({ ...scope, ...source }, { mode: 'e2ee', contentRoot });
        if (key && key !== current) earlier.add(key);
      }
      if (earlier.size > 0) repositoryPredecessorKeys[current] = [...earlier];
    }
    return { repositoryWorkflowLookupKeys, repositoryPredecessorKeys };
  } finally {
    history.dispose();
  }
}
