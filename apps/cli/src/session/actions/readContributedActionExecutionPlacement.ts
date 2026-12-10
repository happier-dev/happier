import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { ActionSpecGetResultSchema } from '@happier-dev/protocol/actions/specs/catalog';
import type { ActionExecutionPlacement } from '@happier-dev/protocol/actions/metadata';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { ActionExecuteResult } from '@happier-dev/protocol';
import type { ActionDefinitionV1 } from '@happier-dev/protocol/actions/actionDefinitionV1';

/** Reads the incumbent descriptor projection; it does not interpret executable declarations. */
export async function readContributedActionExecutionPlacement(input: unknown,
  readSpec: (request: Readonly<{ id: string }>) => Promise<ActionExecuteResult>): Promise<
  | null
  | Readonly<{ ok: true; placement: ActionExecutionPlacement; definition: ActionDefinitionV1 }>
  | Readonly<{ ok: false; failure: ActionExecuteResult }>
> {
  const invocation = ActionInvokeInputSchema.safeParse(input);
  if (!invocation.success) return null;
  const id = formatQualifiedPluginActionId(invocation.data.action);
  const outcome = await readSpec({ id });
  if (!outcome.ok) return { ok: false, failure: outcome };
  const descriptor = ActionSpecGetResultSchema.safeParse(outcome.result);
  if (!descriptor.success || descriptor.data.actionSpec.id !== id || !descriptor.data.actionSpec.executionPlacement) {
    return { ok: false, failure: { ok: false, errorCode: 'plugin_action_execution_placement_unavailable',
      error: 'plugin_action_execution_placement_unavailable' } };
  }
  return { ok: true, placement: descriptor.data.actionSpec.executionPlacement, definition: descriptor.data.actionSpec };
}
