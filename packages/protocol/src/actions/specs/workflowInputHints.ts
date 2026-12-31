import { WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1, WORKFLOW_RUN_HANDOVER_ACTION_ID_V1, type WorkflowActionIdV1 } from '../actionIds.js';
import type { PreNormalizedActionSpec } from './definition.js';
import { ARTIFACT_OWNER_INPUT_HINT } from './artifactOwnerInputHint.js';

type WorkflowInputHints = NonNullable<PreNormalizedActionSpec['inputHints']>;
type Field = WorkflowInputHints['fields'][number];

export const WORKFLOW_AUTOMATION_REMOVAL_WARNING: string = 'Past runs stay for 30 days or forever according to your history setting, unless your Home has a shorter limit.';
export const WORKFLOW_MAY_STILL_START_REMOVAL_WARNING = `This Home won’t start this workflow after you delete it. The service that would run it can’t be told, because this device can’t open the workflow any more. ${WORKFLOW_AUTOMATION_REMOVAL_WARNING}`;

const runRevision = {
  path: 'expectedRevision', title: 'Observed Run revision', widget: 'number', required: true,
  description: 'Use run.revision from the current workflow.run.get response. A stale revision is refused; reread before deciding again.',
} as const satisfies Field;
const definitionId = {
  path: 'definitionId', title: 'Saved workflow', widget: 'select', optionsSourceId: 'workflows.references.available', required: true,
  description: 'Use the saved definitionId returned by workflow.definition.list or workflow.definition.get.',
} as const satisfies Field;
const definitionRevision = {
  path: 'expectedRevision', title: 'Observed definition revision', widget: 'json', required: true,
  description: 'Use the complete {headerVersion,bodyVersion} revision returned by workflow.definition.get for this definition. A stale revision is refused; reread before editing.',
} as const satisfies Field;
const definition = {
  path: 'definition', title: 'Authored Workflow definition', widget: 'json', required: true,
  description: 'Use the ordinary Workflow authored grammar accepted by workflow.validate, including blocks, declared inputs and defaults.',
} as const satisfies Field;
const repositoryWorkflow = {
  path: 'workflow', title: 'Repository Workflow reference', widget: 'text',
  description: 'Select a Project checkout and use the repo reference returned by workflow.definition.list.',
} as const satisfies Field;
const yamlDocument = {
  path: 'yaml', title: 'Workflow document YAML', widget: 'textarea',
  description: 'Supply the full versioned Workflow document as YAML.',
} as const satisfies Field;
const invocation = {
  path: 'invocation', title: 'Exact invocation reference', widget: 'json', required: true,
  description: 'Use {recordId} with the exact invocation record id from the current Run invocation history; do not substitute a block id or another attempt.',
} as const satisfies Field;
const contentRevision = {
  path: 'expectedContentRevision', title: 'Observed invocation content revision', widget: 'text', required: true,
  description: 'Use the decimal-string content revision from workflow.run.invocations.get for this exact invocation. It is distinct from the Run revision.',
} as const satisfies Field;
const reviewFields = [invocation, contentRevision] as const;

const RUN_FILTER_FIELDS = [
  { path: 'starter', title: 'Started by', widget: 'select', options: [{ value: 'current_account', label: 'You' }] },
  { path: 'attention', title: 'Needs attention', widget: 'select', options: [{ value: 'required', label: 'Only Runs that need you' }] },
] as const satisfies readonly Field[];

const administrativeFields: Readonly<Partial<Record<WorkflowActionIdV1, readonly Field[]>>> = {
  'workflow.validate': [{ ...definition, required: false }, repositoryWorkflow, { path: 'inputs', title: 'Declared Workflow inputs', widget: 'json',
    description: 'Values keyed by declared input names; validation does not save a definition or start a Run.' }],
  'workflow.activity.list': RUN_FILTER_FIELDS,
  [WORKFLOW_RUN_HANDOVER_ACTION_ID_V1]: [
    { path: 'recipientSessionId', title: 'Recipient Session', widget: 'text', required: true,
      description: 'The Session that receives the result' },
    { path: 'expectedRecipientSessionId', title: 'Current recipient Session', widget: 'text', required: true,
      description: 'The Session that receives it now. At first that is the Session that started the Workflow.' },
  ],
  'workflow.run.list': [
    { path: 'sourceArtifactId', title: 'Saved definition source', widget: 'text', description: 'Filter by the accepted saved definition identity; use workflow.definition.list to discover it.' },
    { path: 'targetSessionId', title: 'Destination Session', widget: 'text', description: 'Filter Runs that write into this Session; this does not change their execution placement.' },
    { path: 'repositoryWorkflows', title: 'Repository Workflow sources', widget: 'json', description: 'Filter membership history by repository project, branch and Workflow file.' },
    ...RUN_FILTER_FIELDS,
  ],
  'workflow.run.summaries': [
    { path: 'sourceArtifactIds', title: 'Saved definition sources', widget: 'json', description: 'Choose saved-definition summaries with recent, or triggered Workflow summaries with automationIds. These are separate strict input alternatives.' },
    { path: 'automationIds', title: 'Triggered Workflow sources', widget: 'json', description: 'Use this alternative alone for triggered Workflow occurrence summaries; do not combine it with sourceArtifactIds or recent.' },
  ],
  'workflow.run.get': [
    { path: 'includeTriggerEventValues', title: 'Include accepted trigger values', widget: 'boolean',
      description: 'Open only the Event fields sealed for this authorized Run. Requires the same Run content access as other inputs.' },
  ],
  'workflow.run.read_state.set': [{ path: 'failedAt', title: 'Observed failure time', widget: 'text', required: true,
    description: 'Retain the exact failure timestamp and Run revision shown by the owner; this acknowledges that failure without clearing a newer one.' }],
  'workflow.run.pause': [runRevision],
  'workflow.run.cancel': [runRevision],
  'workflow.run.delete': [runRevision],
  'workflow.run.resume': [runRevision, { path: 'invocations', title: 'Reviewed recovery choices', widget: 'json',
    description: 'For mode recover, supply the canonical recovery choices from the held invocations: reattach, continue or restore_workspace. Boundary resume has no invocation choices.' }],
  'workflow.run.invocations.get': [{ path: 'invocationId', title: 'Invocation history record', widget: 'text', required: true,
    description: 'Use a record id from workflow.run.invocations.list, including a superseded attempt when that is the record you intend to inspect.' }],
  'workflow.run.invocations.retry': [runRevision, invocation,
    { path: 'causalInvocationIds', title: 'Reviewed causal records', widget: 'json', required: true, description: 'Retain the exact causal invocation history records used to make the retry decision.' },
    { path: 'input', title: 'Retry input', widget: 'json', required: true, description: 'Use the canonical Workflow recovery input: original, or replacement authored input. Preserve the selected same_conversation or fresh_agent recovery choice.' },
  ],
  'workflow.run.invocations.publish_draft': [...reviewFields,
    { path: 'value', title: 'Private draft result', widget: 'json', required: true, description: 'The result must satisfy this invocation’s frozen result contract. Publishing it does not complete or advance the review.' }],
  'workflow.run.invocations.complete_review': [...reviewFields,
    { path: 'value', title: 'Reviewed result', widget: 'json', description: 'With mode use_result, omit to accept the current stored draft, or supply a value matching the invocation’s frozen result contract. Supply the choice id as the value when answering a human wait with choices.' },
    { path: 'note', title: 'Reason', widget: 'textarea', description: 'With mode use_result, include a reason when the selected wait choice requires one.' },
    { path: 'followUp', title: 'Reviewed follow-up', widget: 'json', description: 'Optional canonical Workflow follow-up when accepting a result. Generate mode uses the held invocation instead.' }],
  'workflow.definition.create': [
    { path: 'definitionId', title: 'New definition id', widget: 'text', required: true, description: 'Allocate a UUID for this new Artifact; reuse it only to reconcile the same create after an uncertain response.' }, definition,
    ARTIFACT_OWNER_INPUT_HINT],
  'workflow.definition.update': [
    { path: 'title', title: 'Workflow title', widget: 'text',
      description: 'With a repository definition update, omit to keep the current title. Full YAML supplies its own authored details.' },
    { path: 'description', title: 'Workflow description', widget: 'textarea',
      description: 'With a repository definition update, omit to keep the current description. Full YAML supplies its own authored details.' },
    { ...definitionId, required: false }, { ...definitionRevision, required: false }, { ...definition, required: false },
    repositoryWorkflow, { path: 'expectedHash', title: 'Observed repository file digest', widget: 'text',
      description: 'For a repository update, use the SHA-256 digest returned by workflow.definition.get for this checkout file.' },
    yamlDocument,
  ],
  'workflow.definition.edit': [definitionId, definitionRevision,
    { path: 'ops', title: 'Canonical Workflow edit operations', widget: 'json', required: true, description: 'An ordered batch from the ordinary editor’s Workflow edit-operation schema. Prefer this for partial changes; update replaces the whole definition.' }],
  'workflow.definition.delete': [definitionId],
  'workflow.definition.import': [{ path: 'json', title: 'Workflow document JSON', widget: 'textarea',
    description: 'Supply the serialized Workflow document returned by workflow.definition.export.' }, yamlDocument],
  'workflow.definition.export': [{ ...definitionId, required: false },
    { path: 'workflow', title: 'Catalog Workflow reference', widget: 'text',
      description: 'Use a built-in or plugin Workflow reference from the Run start source options to read its portable definition.' },
    { path: 'draft', title: 'Unsaved Workflow definition', widget: 'json',
      description: 'Supply the current definition from workflow.authoring.draft.get to export without saving. Supply exactly one of definitionId, workflow, or draft.' },
    { path: 'title', title: 'Draft title', widget: 'text', description: 'Optional title to carry with an unsaved draft.' },
    { path: 'description', title: 'Draft description', widget: 'textarea', description: 'Optional description to carry with an unsaved draft.' },
    { path: 'format', title: 'Additional export format', widget: 'select', options: [{ value: 'yaml', label: 'YAML' }],
      description: 'Include YAML for a repository copy. The response includes JSON by default.' }],
  [WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1]: [
    { path: 'discussion', title: 'Source Discussion address', widget: 'json', description: 'For Discussion capture, supply the qualified Home and Discussion containing the selected messages.' },
    { path: 'messageIds', title: 'Selected message ids', widget: 'json', description: 'For Discussion capture, select exact messages from this Discussion.' },
    { path: 'choices', title: 'Reviewed capture choices', widget: 'json',
      description: 'Choose input, step, or exclude for an exact message or item. A choice can replace dependencies and the instruction. Discussion choices also support fixed or per-run participants.' },
    { path: 'kind', title: 'Capture source', widget: 'select', options: [{ value: 'session', label: 'Session' }, { value: 'review', label: 'Review evidence' }] },
    { path: 'session', title: 'Source Session address', widget: 'json', description: 'For Session capture, supply the qualified Home and Session.' },
    { path: 'itemIds', title: 'Selected Session work ids', widget: 'json', description: 'Use the ids returned by the source read. Omit itemIds and name to list the Session work.' },
    { path: 'name', title: 'Draft name', widget: 'text', description: 'Name the unsaved draft when selecting Session items.' },
    { path: 'reviewId', title: 'Review id', widget: 'text', description: 'For Review capture, select the authorized Review in this Home.' },
    { path: 'roundOrdinal', title: 'Review round', widget: 'number' },
    { path: 'reviewerId', title: 'Reviewer id', widget: 'text' },
    { path: 'scenarios', title: 'Selected scenarios', widget: 'json', description: 'For Review capture, supply scenarioId, targetId, attempt and row when present.' },
  ],
  'workflow.trigger.remove': [
    { path: 'automationId', title: 'Saved Workflow trigger set', widget: 'text', required: true, description: 'Use automationId from workflow.trigger.list; this identifies the saved trigger set, not a Workflow Run.' },
    { path: 'triggerId', title: 'Child trigger to remove', widget: 'text', description: `Supply a child trigger id to remove only it. Omit to delete the entire Account trigger set and its saved recipe. ${WORKFLOW_AUTOMATION_REMOVAL_WARNING}` },
    { path: 'mayStillStart', title: 'Delete it even though the service that runs it can’t be told', widget: 'boolean', description: 'Set true only after the person was told that its private Broker can’t be told, for a Workflow signed for one that this device can no longer open.' },
  ],
  'workflow.trigger.run_now': [
    { path: 'automationId', title: 'Saved Workflow trigger set', widget: 'text', required: true, description: 'Use automationId from workflow.trigger.list. Admits a manual occurrence of that retained Workflow without editing or converting it.' },
    { path: 'idempotencyKey', title: 'Manual occurrence identity', widget: 'text', description: 'Reuse the same key only to reconcile this same requested occurrence after an uncertain response.' },
  ],
};

function getWorkflowAdministrativeFields(actionId: WorkflowActionIdV1): readonly Field[] {
  return administrativeFields[actionId] ?? [];
}

/** Authored Workflow semantics supplement the catalog's schema-derived operands. */
/** A tool's start may leave the new Run's id out. */
export function getWorkflowRunStartToolInputHints(title: string): WorkflowInputHints {
  const hints = getWorkflowInputHints('workflow.run.start', title);
  return { ...hints, fields: hints.fields.map(field => field.path === 'runId' ? { ...field, required: false,
    description: 'Leave it out for a new start; the result names the Run. To repeat a start whose response was lost, give the UUID it was sent with.' } : field) };
}

export function getWorkflowInputHints(actionId: WorkflowActionIdV1, title: string): WorkflowInputHints {
  return { title, fields: actionId === 'workflow.definition.list'
      ? [
        { path: 'cursor', title: 'Next page cursor', widget: 'text', description: 'Use the previous response nextCursor to continue the saved workflow library.' },
        { path: 'limit', title: 'Page size preference', widget: 'number' },
        { path: 'includeRepo', title: 'Include repository Workflows', widget: 'boolean',
          description: 'Include files from the selected Project checkout on the first saved-library page.' },
        { path: 'repositoryOnly', title: 'Only repository Workflows', widget: 'boolean',
          description: 'List files from the selected Project checkout without the saved library. Use this on its own.' },
      ]
      : actionId === 'workflow.definition.get'
        ? [{ ...definitionId, required: false }, repositoryWorkflow]
      : actionId === 'workflow.trigger.list'
        // Keep the union's authored selection semantics at this owner;
        // shared catalog derivation supplies uncovered structural operands.
        ? [
          { path: 'workflow', title: 'Workflow', widget: 'select', optionsSourceId: 'workflows.references.available',
            description: 'List triggers for this Workflow.' },
          { path: 'scope', title: 'Account scope', widget: 'select', options: [
            { value: 'account_inline', label: 'Inline workflows' },
            { value: 'account_all', label: 'All workflows' },
            { value: 'account_source_unavailable', label: 'Unavailable saved workflows' },
          ] },
          { path: 'review', title: 'Review retained Workflow', widget: 'boolean' },
          { path: 'automationId', title: 'Workflow trigger set', widget: 'text',
            requiredWhen: { op: 'eq', path: 'review', value: true } },
        ]
      : actionId === 'workflow.trigger.add'
      ? [{ path: 'workflow', title: 'Workflow', widget: 'select', optionsSourceId: 'workflows.references.available' }]
      : actionId === 'workflow.trigger.update'
        ? [
          { path: 'automationId', title: 'Workflow trigger set', widget: 'text', required: true },
          { path: 'expectedRevision', title: 'Reviewed revision', widget: 'number', required: true },
          { path: 'triggerId', title: 'Trigger', widget: 'text' },
          { path: 'patch', title: 'Changes', widget: 'json', required: true,
            description: 'For a reviewed legacy conversion, include the reviewed target and project, and optionally enabled.' },
          { path: 'confirmLegacyConversion', title: 'Store reviewed workflow without end-to-end encryption', widget: 'boolean', required: true,
            visibleWhen: { op: 'eq', path: 'confirmLegacyConversion', value: true } },
        ]
      : actionId === 'workflow.run.start'
        ? [
          { path: 'runId', title: 'New Run id', widget: 'text', required: true,
            description: 'Allocate a UUID for this new start; reuse it to reconcile a lost response.' },
          { path: 'source.kind', title: 'Source', widget: 'select', options: [
            { value: 'saved', label: 'Saved workflow' }, { value: 'catalog', label: 'Built-in workflow' },
            { value: 'inline', label: 'Written here' }, { value: 'repo', label: 'Repository Workflow' },
          ] },
          { path: 'source.workflow', title: 'Workflow reference', widget: 'select', optionsSourceId: 'workflows.references.available',
            description: 'For a repository start, use the repo reference returned by the selected checkout catalog.' },
          { path: 'source.replay.runId', title: 'Source Run id', widget: 'text',
            description: 'The readable Run to repeat or use as the source of a replay. Run again preserves the accepted graph and participants.' },
          { path: 'source.replay.intent', title: 'Continuation', widget: 'select',
            options: [{ value: 'another_round', label: 'Another round' }],
            description: 'Omit for ordinary Run again. Another round retains accepted inputs and supplies authorized outcomes to the declared previousRoundContext input. For from_occurrence, include source.replay.fromOccurrencePath and source.replay.sourceAttemptId.' },
          { path: 'inputs', title: 'Workflow inputs', widget: 'json',
            description: 'Values keyed by declared workflow input names. Resolve input choices with action.options.resolve using a workflow consumer and the declared input name as fieldPath. Machine/workspace routing comes from Action context, not this object. Another round inherits the completed Run inputs; it never substitutes current picker defaults.' },
          { path: 'executionTarget', title: 'Step execution kind', widget: 'json',
            description: 'Optional leaf execution kind: session or detached_run. This does not select a Machine or directory; a Session caller inherits those from its authenticated context.' },
        ]
      : actionId === 'workflow.run.invocations.list'
        ? [{ path: 'includeContent', title: 'Include invocation content', widget: 'boolean',
          description: 'Open progress and output beside each history row in the same page. Not available with parentRecordId.' }]
      : getWorkflowAdministrativeFields(actionId) };
}

