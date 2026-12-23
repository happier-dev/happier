import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { SHARED_SAVED_SECRET_REF_V1_PREFIX } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { WorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { workflowDefinitionInvocationBlocksV1, type WorkflowActionLeafV1, type WorkflowDefinitionV1, type WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { walkWorkflowBlocks } from './workflowDefinitionTraversal';

export function readAuthoredActionLeaf(definition: WorkflowDefinitionV1, blockId: string): WorkflowActionLeafV1 | undefined {
  for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))) {
    if (block.kind === 'action' && block.id === blockId) return block;
  }
  return undefined;
}

/**
 * Says that this plugin step's Saved Secrets and where they go were written into its Workflow, so whoever ran it chose
 * neither. The step reads it from its accepted Run, and so does an approved Ask of that step.
 */
export function readWorkflowStepSecretsFact(step: Readonly<{
  source: WorkflowAcceptedSnapshotV1['source'] | undefined;
  authoredDefinition: WorkflowDefinitionV1;
  path: WorkflowProgressEnvelopeV1['invocationPath'];
  /** The qualified plugin Action and the input it is about to run with. */
  actionId: string;
  input: unknown;
}>): Pick<ActionExecutorContext, 'admittedWorkflowStepSecrets'> {
  const { source, path } = step;
  // Children keep no authorship here, and an inline Workflow is its starter's own request. Another person can't start
  // an unapproved Project file or save a definition with a Saved Secret in it (`workflowChangesAccount`).
  if (path.scope.some(entry => entry.kind === 'workflow')
    || source?.kind !== 'repo' && !(source && 'savedBy' in source && source.savedBy)) return {};
  const sent = listStrings(step.input);
  if (!sent.some(isSharedSavedSecretRef)) return {};
  const written = listStrings(readAuthoredActionLeaf(step.authoredDefinition, path.blockId)?.input);
  const writtenSites = new Set([null, ...written.map(readWebSite)]);
  // A path or body may come from the Run or an earlier step; the scheme and host of every address may not.
  if (sent.some(value => isSharedSavedSecretRef(value) ? !written.includes(value) : !writtenSites.has(readWebSite(value)))) return {};
  return { admittedWorkflowStepSecrets: { actionId: step.actionId,
    savedByAccountId: source.kind === 'repo' ? null : source.savedBy!.accountId } };
}

function isSharedSavedSecretRef(value: string): boolean {
  return value.startsWith(SHARED_SAVED_SECRET_REF_V1_PREFIX);
}

/** The scheme and host a text addresses, or null when it isn't a web address. */
function readWebSite(value: string): string | null {
  const url = URL.canParse(value) ? new URL(value) : null;
  return url?.host ? `${url.protocol}//${url.host}` : null;
}

function listStrings(value: unknown): readonly string[] {
  if (typeof value === 'string') return [value];
  return value !== null && typeof value === 'object' ? Object.values(value).flatMap(listStrings) : [];
}
