import type { WorkflowCoordinatorInvocation, WorkflowCoordinatorStore } from './coordinator';
import { isRetainedWorkflowSessionReviewFailure } from './reviewSessionStep';
import { WorkflowInputResolutionError, type WorkflowJsonValue } from './input';

/** A persisted selector is expanded only for an actual result consumer. */
export async function materializeWorkflowContainerResult(
  record: WorkflowCoordinatorInvocation,
  store: Pick<WorkflowCoordinatorStore, 'listCurrentMembers' | 'readByLogicalInvocation'>,
  resolveWorkflowOutput?: (record: WorkflowCoordinatorInvocation) => Promise<WorkflowJsonValue>,
  projectLeaf?: (record: WorkflowCoordinatorInvocation) => WorkflowJsonValue | undefined,
): Promise<WorkflowJsonValue | undefined> {
  const value = projectLeaf ? projectLeaf(record) : record.result;
  if (value !== undefined) return value;
  if (record.lifecycle !== 'completed' || !record.containerResult) return undefined;
  if (record.blockKind === 'workflow') {
    if (!resolveWorkflowOutput) throw new WorkflowInputResolutionError('missing_reference');
    return await resolveWorkflowOutput(record);
  }
  const children = await store.listCurrentMembers(record.key, true);
  const rows = await Promise.all(children.map((index) => store.readByLogicalInvocation(index.id)));
  if (rows.some((row) => !row)) throw new WorkflowInputResolutionError('missing_reference');
  const valueOf = async (row: WorkflowCoordinatorInvocation): Promise<WorkflowJsonValue | undefined> =>
    row.lifecycle === 'completed' || isRetainedWorkflowSessionReviewFailure(row)
      ? await materializeWorkflowContainerResult(row, store, resolveWorkflowOutput, projectLeaf) : undefined;
  if (record.container?.kind === 'parallel' || record.container?.kind === 'loop') {
    return await Promise.all(rows.map(async (row) => {
      if (!row) throw new WorkflowInputResolutionError('missing_reference');
      if (record.container?.kind === 'parallel') {
        if (row.frame?.source.kind !== 'branch') throw new WorkflowInputResolutionError('invalid_reference_scope');
        return row.lifecycle === 'completed'
          ? { branchId: row.frame.source.branchId, status: 'completed', results: await valueOf(row) ?? {} }
          : { branchId: row.frame.source.branchId, status: 'failed', reason: row.reason ?? row.lifecycle };
      }
      if (record.container?.kind === 'loop' && record.container.mode === 'items') {
        if (row.frame?.source.kind !== 'item') throw new WorkflowInputResolutionError('invalid_reference_scope');
        const index = Number(row.frame.source.index);
        return row.lifecycle === 'completed'
          ? { index, status: 'completed', results: await valueOf(row) ?? {} }
          : { index, status: 'failed', reason: row.reason ?? row.lifecycle };
      }
      return await valueOf(row) ?? null;
    }));
  }
  const values = await Promise.all(rows.map(async (row) => {
    if (!row) throw new WorkflowInputResolutionError('missing_reference');
    return await valueOf(row);
  }));
  const result: Record<string, WorkflowJsonValue> = {};
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    const value = values[i];
    if (value === undefined) continue;
    result[row.blockId] = value;
    // Branch exports belong to the containing lexical list as well as the
    // parallel collection; neither is a second persisted result copy.
    if (row.container?.kind === 'parallel' && Array.isArray(value)) {
      for (const outcome of value) {
        if (outcome && typeof outcome === 'object' && !Array.isArray(outcome)
          && typeof outcome.branchId === 'string' && outcome.status === 'completed' && outcome.results !== undefined) {
          result[outcome.branchId] = outcome.results;
        }
      }
    }
  }
  return result;
}
