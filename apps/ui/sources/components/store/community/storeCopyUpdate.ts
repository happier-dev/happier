import { classifyStoreCopyReadFailureV1, evaluateStoreCopyUpdateV1, hashRegistryCopyContentV1, type RegistryCopyLineageV1 } from '@happier-dev/protocol/registries';
import { WORKFLOW_STORE_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WorkflowActionOutputSchemasV1, type WorkflowActionInputSchemasV1, type WorkflowStoreApplyResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import type { z } from '@happier-dev/protocol/zodRuntimePolicy';
import type { WorkflowStoreUpdateCheckResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowStoreVersionInputV1 } from '@happier-dev/protocol/workflows/workflowStoreActionsV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';

export type StoreCopyUpdateCheckResult = WorkflowStoreUpdateCheckResultV1;
export function updateStoreCopyStatusForSavedWorkflow(input: Readonly<{
  checked: StoreCopyUpdateCheckResult;
  lineage: RegistryCopyLineageV1;
  definition: WorkflowDefinitionV1;
}>): StoreCopyUpdateCheckResult {
  const { checked, lineage, definition } = input;
  if (checked.state !== 'update_available' && checked.state !== 'needs_choice') return checked;
  const { latestTitle, memberContentChanged } = checked;
  return { ...evaluateStoreCopyUpdateV1({
    lineage, currentContentHash: hashRegistryCopyContentV1(definition), memberContentChanged: memberContentChanged === true,
    upstream: { kind: 'available', latestVersion: checked.latestVersion },
  }), ...(latestTitle === undefined ? {} : { latestTitle }), ...(memberContentChanged ? { memberContentChanged } : {}) };
}


export async function checkStoreCopyUpdate(input: Readonly<{ kind: 'workflow'; definitionId: string; lineage: RegistryCopyLineageV1;
  definition: WorkflowDefinitionV1; recipient: ServerAccountScopeLifetime; signal?: AbortSignal }>): Promise<StoreCopyUpdateCheckResult | null> {
  const { recipient, signal, lineage, definition, ...request } = input;
  const id = WORKFLOW_STORE_ACTION_IDS_V1.check;
  const unavailable = (cause: unknown) => evaluateStoreCopyUpdateV1({
    lineage, currentContentHash: hashRegistryCopyContentV1(definition),
    upstream: classifyStoreCopyReadFailureV1(cause),
  });
  try {
    const result = await scopedHomeActionExecutor(recipient.scope)(id, request, { surface: 'ui', authority: 'present_user', signal });
    return result.ok ? WorkflowActionOutputSchemasV1[id].parse(result.result) : unavailable(result);
  } catch (cause) {
    return unavailable(cause);
  }
}
export async function readStoreCopyWorkflowVersion(input: WorkflowStoreVersionInputV1 & Readonly<{
  recipient: ServerAccountScopeLifetime; signal?: AbortSignal }>) {
  const { recipient, signal, ...request } = input;
  const id = WORKFLOW_STORE_ACTION_IDS_V1.version;
  const result = await scopedHomeActionExecutor(recipient.scope)(id, request, { surface: 'ui', authority: 'present_user', signal });
  requireActionSuccess(result, id);
  return WorkflowActionOutputSchemasV1[id].parse(result.result);
}
export async function applyStoreCopyWorkflowUpdate(input: z.infer<(typeof WorkflowActionInputSchemasV1)[typeof WORKFLOW_STORE_ACTION_IDS_V1.apply]>
  & Readonly<{ recipient: ServerAccountScopeLifetime; signal?: AbortSignal }>): Promise<z.infer<typeof WorkflowStoreApplyResultV1Schema>> {
  const { recipient, signal, ...request } = input;
  const id = WORKFLOW_STORE_ACTION_IDS_V1.apply;
  const result = await scopedHomeActionExecutor(recipient.scope)(id, request, { surface: 'ui', authority: 'present_user', signal });
  requireActionSuccess(result, id);
  return WorkflowActionOutputSchemasV1[id].parse(result.result);
}
