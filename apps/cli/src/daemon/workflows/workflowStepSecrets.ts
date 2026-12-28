import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { listNamedComputerIdsV1 } from '@happier-dev/protocol/actions/agentStartActions';
import { SHARED_SAVED_SECRET_REF_V1_PREFIX } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { WorkflowActionFieldBindingV1 } from '@happier-dev/protocol/workflows/workflowActionFieldBindingV1';
import { readWorkflowActionFieldTextEncodingV1, renderWorkflowActionTextV1, type WorkflowActionTextEncodingV1 } from '@happier-dev/protocol/workflows/workflowActionTextV1';
import type { WorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { workflowDefinitionInvocationBlocksV1, type WorkflowActionLeafV1, type WorkflowDefinitionV1, type WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { readRecord, readRecordListProperty } from '@happier-dev/protocol/inputs/inputRecords';
import { walkWorkflowBlocks } from './workflowDefinitionTraversal';
import { MACHINE_SERVICES_HTTP_REQUEST_ACTION_ID } from './workflowSecretActionIds';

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
  readInputSchema: () => unknown;
}>): Pick<ActionExecutorContext, 'admittedWorkflowStepSecrets'> {
  const { source, path } = step;
  // Children keep no authorship here, and an inline Workflow is its starter's own request. Another person can't start
  // an unapproved Project file or save a definition with a Saved Secret in it (`workflowChangesAccount`).
  if (path.scope.some(entry => entry.kind === 'workflow')
    || source?.kind !== 'repo' && !(source && 'savedBy' in source && source.savedBy)) return {};
  const authoredInput = readAuthoredActionLeaf(step.authoredDefinition, path.blockId)?.input;
  const usesAuthoredSecrets = step.actionId === MACHINE_SERVICES_HTTP_REQUEST_ACTION_ID
    ? usesAuthoredHttpRequestSecrets(step.input, authoredInput, step.readInputSchema())
    : usesAuthoredSecretsAndSites(step.input, authoredInput);
  if (!usesAuthoredSecrets) return {};
  return { admittedWorkflowStepSecrets: { actionId: step.actionId,
    savedByAccountId: source.kind === 'repo' ? null : source.savedBy!.accountId } };
}

/** The HTTP Action sends selected secrets as headers to one destination. */
function usesAuthoredHttpRequestSecrets(input: unknown, authored: WorkflowActionLeafV1['input'] | undefined, inputSchema: unknown): boolean {
  const request = readRecord(input);
  const selectedRefs = readHttpHeaderSecretRefs(request.headers);
  if (selectedRefs.length === 0 || typeof request.destination !== 'string') return false;
  const site = readWebSite(request.destination);
  const destination = readAuthoredHttpField(authored?.destination, readWorkflowActionFieldTextEncodingV1(inputSchema, 'destination'));
  if (!site || typeof destination !== 'string' || site !== readWebSite(destination)) return false;
  const writtenRefs = readHttpHeaderSecretRefs(readAuthoredHttpField(authored?.headers, 'json'));
  return selectedRefs.every(ref => writtenRefs.includes(ref));
}

function readHttpHeaderSecretRefs(headers: unknown): readonly string[] {
  return readRecordListProperty({ headers }, 'headers')
    .map(header => readRecord(header.secret).ref)
    .filter((ref): ref is string => typeof ref === 'string' && isSharedSavedSecretRef(ref));
}

function readAuthoredHttpField(binding: WorkflowActionFieldBindingV1 | undefined, encoding: WorkflowActionTextEncodingV1) {
  if (binding?.kind === 'literal') return binding.value;
  if (binding?.kind === 'list') return binding.items.flatMap(item => item.kind === 'literal' ? [item.value] : []);
  if (binding?.kind !== 'text') return undefined;
  const rendered = renderWorkflowActionTextV1(binding.document, encoding, index => {
    const reference = binding.input[index];
    // Keep a dynamic JSON slot parseable without supplying a field name or secret reference.
    return reference?.kind === 'literal' ? reference.value : encoding === 'json' ? '' : undefined;
  });
  return rendered.ok ? rendered.value : undefined;
}

function usesAuthoredSecretsAndSites(input: unknown, authored: unknown): boolean {
  const sent = listStrings(input);
  if (!sent.some(isSharedSavedSecretRef)) return false;
  const written = listStrings(authored);
  const writtenSites = new Set([null, ...written.map(readWebSite)]);
  return sent.every(value => isSharedSavedSecretRef(value) ? written.includes(value) : writtenSites.has(readWebSite(value)));
}

/** Says that a computer this step names came with the Run's inputs, and no Workflow in the Run names it. */
export function readWorkflowStepComputerFact(step: Readonly<{
  definition: WorkflowDefinitionV1;
  frozenChildren: Readonly<Record<string, WorkflowDefinitionV1>>;
  runInputs: unknown;
  /** The input the step is about to run with. */
  input: unknown;
}>): Pick<ActionExecutorContext, 'workflowStepComputerFromRun'> {
  const named = listNamedComputerIdsV1(step.input);
  if (!named.length) return {};
  // The Action's own schema trims an id, so spaces around it make no other computer.
  const chosen = listStrings(step.runInputs).map(value => value.trim());
  if (!named.some(id => chosen.includes(id))) return {};
  // A step's frozen `execution` also holds what the start chose, such as another model.
  const written = listStrings([step.definition, step.frozenChildren], 'execution').map(value => value.trim());
  return named.some(id => chosen.includes(id) && !written.includes(id)) ? { workflowStepComputerFromRun: true } : {};
}

function isSharedSavedSecretRef(value: string): boolean {
  return value.startsWith(SHARED_SAVED_SECRET_REF_V1_PREFIX);
}

/** The scheme and host a text addresses, or null when it isn't a web address. */
function readWebSite(value: string): string | null {
  const url = URL.canParse(value) ? new URL(value) : null;
  return url?.host ? `${url.protocol}//${url.host}` : null;
}

function listStrings(value: unknown, skippedKey?: string): readonly string[] {
  if (typeof value === 'string') return [value];
  return value !== null && typeof value === 'object'
    ? Object.entries(value).flatMap(([key, nested]) => key === skippedKey ? [] : listStrings(nested, skippedKey)) : [];
}
