import type { WorkflowRunAcceptedContextV1 } from './actionsV1.js';
import type { BuiltinWorkflowIdV1 } from './builtins/catalog.js';
import type { WorkflowDefinitionMetadataV1, WorkflowDefinitionSavedByV1 } from './workflowDefinitionV1.js';
import type { WorkflowDefinitionV1 } from './workflowV1.js';
import { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN } from './workflowStarterOriginV1.js';
import { workflowDefinitionDisplayTitleV1 } from './workflowStepLabel.js';

/** Information only, from the immutable accepted source; no current-definition lookup. */
export function readWorkflowRunSourceSavedByV1(context: Readonly<{
  source: WorkflowRunAcceptedContextV1['source'];
}> | null | undefined): WorkflowDefinitionSavedByV1 | null {
  const source = context?.source;
  const savedBy = source?.kind === 'saved' || source?.kind === 'automation' ? source.savedBy : null;
  return savedBy ? { kind: savedBy.kind, accountId: savedBy.accountId } : null;
}

/** Portable names for built-ins started without host-authored display metadata. */
export const BUILTIN_WORKFLOW_TITLES_V1 = Object.freeze({
  'builtin:keep-going': 'Keep going until done',
  [IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN]: 'Improve through Experiments',
  'builtin:review-and-converge': 'Review changes',
  'builtin:plan-with-a-panel': 'Panel',
  'builtin:open-a-pull-request': 'Open a pull request',
  'builtin:fresh-opinions': 'Fresh opinions',
  'builtin:parallel-implementations': 'Parallel implementations',
  'builtin:answer-and-review': 'Answer + review',
  'builtin:debate': 'Debate',
  'builtin:repository-review': 'Repository review',
  'builtin:review-pull-request': 'Review a pull request',
} satisfies Readonly<Record<BuiltinWorkflowIdV1, string>>);

/** Display only: never add inferred metadata to the frozen accepted/replay context. */
export function readWorkflowRunDisplayMetadataV1(context: Readonly<{
  source: WorkflowRunAcceptedContextV1['source'];
  metadata?: WorkflowDefinitionMetadataV1 | null;
}>, readDefinition?: () => Pick<WorkflowDefinitionV1, 'blocks'> | Readonly<{ displayTitle: string | null }>): WorkflowDefinitionMetadataV1 | null {
  if (context.metadata) return context.metadata;
  const ref = context.source.kind === 'catalog' ? context.source.ref : null;
  if (ref !== null && Object.hasOwn(BUILTIN_WORKFLOW_TITLES_V1, ref)) {
    return { title: BUILTIN_WORKFLOW_TITLES_V1[ref as BuiltinWorkflowIdV1] };
  }
  if (readDefinition) {
    const definition = readDefinition();
    const title = 'displayTitle' in definition ? definition.displayTitle : workflowDefinitionDisplayTitleV1(definition.blocks);
    if (title) return { title };
  }
  return null;
}
