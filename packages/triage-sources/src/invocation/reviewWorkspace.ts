import { isPluginError } from '@happier-dev/plugin-sdk';
import {
  isPluginActionApprovalRequestCreated,
  type ActionsService,
  type PluginActionInputById,
  type PluginActionResultById,
} from '@happier-dev/plugin-sdk/actions';

/** Project transport failure and policy deferral to the same unavailable SCM outcome. */
export async function executeTriageReviewWorkspaceActionV1(input: Readonly<{
  actions: Pick<ActionsService, 'execute'>;
  request: PluginActionInputById['scm.reviewWorkspace.materializePrepared'];
  signal?: AbortSignal;
}>): Promise<PluginActionResultById['scm.reviewWorkspace.materializePrepared'] | null> {
  try {
    const options = input.signal === undefined ? undefined : { signal: input.signal };
    const result = await input.actions.execute('scm.reviewWorkspace.materializePrepared', input.request, options);
    input.signal?.throwIfAborted();
    return isPluginActionApprovalRequestCreated(result) ? null : result;
  } catch (error) {
    input.signal?.throwIfAborted();
    if (error instanceof Error && error.name === 'AbortError') throw error;
    if (isPluginError(error)) throw error;
    return null;
  }
}
