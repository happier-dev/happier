import { sessionAllowedReceipt } from '../executor/sessionAllowedOutcome.js';
import { workflowChangesAccount } from './accountChangingInput.js';
import { lazyActionSpecArray, lazyActionSpecRecord } from '../lazyActionSpecValue.js';
import { redactObservationInputPaths } from './observationRedaction.js';
import { actionInputServerId, type ApprovalPresentationContext, type PreNormalizedActionSpec } from './definition.js';
import { phrase } from './approvalPhrase.js';
import type { ActionExecuteFailure, ActionExecutorContext } from '../executor/types.js';
import type { ApprovalActionReference } from '../actionApprovalPresentation.js';
import type { ActionInputHints } from '../actionInputHints.js';
import { zodSchemaToJsonSchemaObject } from '../actionInputJsonSchema.js';
import { deriveActionInputHints } from '../schemaInputHints.js';
import { actionCliDerivedDefault, type ActionCliBindContext } from '../actionCliProjection.js';
import { ApprovalProfileIdV1Schema, EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '../approvalProfileIdV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { z } from '../../zodRuntimePolicy.js';
import { WorkflowActionInputSchemasV1, WorkflowActionOutputSchemasV1, WorkflowRunStartRequestV1Schema, workflowActionAddressesRepositoryV1, workflowRunSummariesRequireAccountContentV1, type WorkflowActionIdV1 } from '../../workflows/actionsV1.js';
import { WorkflowTriggerUpdateRequestV1Schema, type WorkflowTriggerWriteResultV1Schema } from '../../workflows/triggers/workflowTriggerActionsV1.js';
import { walkWorkflowBlocks, workflowChildLists, type WorkflowStepSelectionV1 } from '../../workflows/workflowV1.js';
import { WORKFLOW_ACTION_IDS_V1, WORKFLOW_ACTIVITY_LIST_ACTION_ID_V1, WORKFLOW_DANGER_ACTION_IDS, WORKFLOW_READ_ACTION_IDS,
  WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1, WORKFLOW_DEFINITION_CREATE_ACTION_ID_V1, WORKFLOW_DEFINITION_GET_ACTION_ID_V1, WORKFLOW_DEFINITION_LIST_ACTION_ID_V1,
  WORKFLOW_DEFINITION_UPDATE_ACTION_ID_V1, WORKFLOW_DEFINITION_DELETE_ACTION_ID_V1, WORKFLOW_RUN_CANCEL_ACTION_ID_V1,
  WORKFLOW_RUN_SUMMARY_ACTION_ID_V1,
  WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1,
  WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1,
  WORKFLOW_RUN_START_ACTION_ID_V1, WORKFLOW_RUN_EDIT_ACTION_ID_V1, WORKFLOW_RUN_UPDATE_ACTION_ID_V1, WORKFLOW_RUN_HANDOVER_ACTION_ID_V1,
  WORKFLOW_RUN_RESUME_ACTION_ID_V1, WORKFLOW_RUN_INVOCATIONS_RETRY_ACTION_ID_V1,
  WORKFLOW_VALIDATE_ACTION_ID_V1, WORKFLOW_STORE_ACTION_IDS_V1 } from '../actionIds.js';
import { isPrivateSearchConsoleEnrollmentInputV1 } from '../presentUserApprovalAuthority.js';
import { getWorkflowInputHints, getWorkflowRunStartToolInputHints, WORKFLOW_AUTOMATION_REMOVAL_WARNING, WORKFLOW_MAY_STILL_START_REMOVAL_WARNING } from './workflowInputHints.js';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_LIST_ACTION_ID, WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID, WORKFLOW_TRIGGER_REMOVE_ACTION_ID } from '../workflowTriggerActionIds.js';

function readWorkflowStartBlockTechnicalPaths(input: unknown): readonly string[] {
  const definition = readRecord(readRecord(readRecord(input).source).definition);
  if (!Array.isArray(definition.blocks)) return [];
  const paths = new Set<string>();
  const pending: { blocks: readonly unknown[]; path: string }[] = [{ blocks: definition.blocks, path: 'source.definition.blocks.[]' }];
  while (pending.length > 0) {
    const { blocks, path } = pending.pop()!;
    paths.add(`${path}.id`);
    paths.add(`${path}.kind`);
    paths.add(`${path}.execution.profileId`);
    for (const block of blocks) {
      for (const children of workflowChildLists(block, true)) {
        const childPath = children.path.map(member => typeof member === 'number' ? '[]' : member).join('.');
        pending.push({ blocks: children.blocks, path: `${path}.${childPath}.[]` });
      }
    }
  }
  return [...paths];
}

function editsScheduleSpendingLimit(actionId: WorkflowActionIdV1, input: unknown): boolean {
  const request = readRecord(input);
  const target = actionId === WORKFLOW_TRIGGER_UPDATE_ACTION_ID ? readRecord(request.patch) : request;
  return target.spendingLimit !== undefined;
}

export function isMountedScheduleChange(input: unknown): boolean {
  const request = WorkflowTriggerUpdateRequestV1Schema.safeParse(input);
  if (!request.success) return false;
  const { automationId: _automationId, triggerId, expectedRevision: _expectedRevision, patch, ...otherRequest } = request.data;
  const { enabled, trigger, display, cloudGrowth, ...otherPatch } = patch;
  // The press covers stopping a schedule or changing its once schedule and display together.
  // Changes to authority, executable definitions and credentials have their own review.
  if (Object.keys(otherRequest).length || Object.keys(otherPatch).length) return false;
  if (enabled === false) return trigger === undefined && display === undefined && cloudGrowth === undefined;
  return enabled === true && triggerId !== undefined && trigger?.kind === 'schedule' && trigger.schedule.kind === 'once'
    && (cloudGrowth === undefined || cloudGrowth.jobKind === 'social_publish');
}

/** Spec guidance names authored step-selection fields through the schema's own keys. */
type WorkflowStepSelectionFieldV1 = keyof WorkflowStepSelectionV1;


export { WORKFLOW_DANGER_ACTION_IDS, WORKFLOW_READ_ACTION_IDS } from '../actionIds.js';

export const WORKFLOW_ACTION_TITLES: Readonly<Record<WorkflowActionIdV1, string>> = {
  [WORKFLOW_STORE_ACTION_IDS_V1.adopt]: 'Copy a Store Workflow',
  [WORKFLOW_STORE_ACTION_IDS_V1.version]: 'Read an exact Store Workflow version',
  [WORKFLOW_STORE_ACTION_IDS_V1.check]: 'Check a Store Workflow copy for updates',
  [WORKFLOW_STORE_ACTION_IDS_V1.apply]: 'Update a Store Workflow copy',
  'workflow.validate': 'Validate workflow',
  'workflow.run.start': 'Start workflow run',
  [WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1]: 'Find replacement Browser locators',
  [WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1]: 'Accept replacement Browser locators',
  [WORKFLOW_ACTIVITY_LIST_ACTION_ID_V1]: 'List workflow activity',
  'workflow.run.list': 'List workflow Runs',
  'workflow.run.summaries': 'Summarize workflow Runs',
  'workflow.run.get': 'Get workflow Run',
  'workflow.run.read_state.set': 'Mark workflow failure seen',
  'workflow.run.wait': 'Wait for workflow Run',
  [WORKFLOW_RUN_EDIT_ACTION_ID_V1]: 'Edit workflow Run',
  'workflow.run.pause': 'Pause workflow Run',
  'workflow.run.resume': 'Resume workflow Run',
  [WORKFLOW_RUN_UPDATE_ACTION_ID_V1]: 'Change steps in this Run',
  'workflow.run.cancel': 'Cancel workflow Run',
  [WORKFLOW_RUN_HANDOVER_ACTION_ID_V1]: 'Hand over a Workflow result',
  'workflow.run.invocations.list': 'List workflow invocations',
  'workflow.run.invocations.get': 'Get workflow invocation',
  'workflow.run.invocations.retry': 'Retry workflow invocation',
  'workflow.run.invocations.publish_draft': 'Publish workflow draft result',
  'workflow.run.invocations.complete_review': 'Complete workflow review',
  'workflow.run.delete': 'Delete workflow Run history',
  'workflow.definition.list': 'List workflow definitions',
  'workflow.definition.get': 'Get workflow definition',
  'workflow.definition.create': 'Create workflow definition',
  'workflow.definition.update': 'Update workflow definition',
  'workflow.definition.edit': 'Edit workflow definition',
  'workflow.definition.delete': 'Delete workflow definition',
  'workflow.definition.import': 'Import workflow document',
  'workflow.definition.export': 'Export workflow document',
  'workflow.definition.capture': 'Prepare an editable pattern',
  'workflow.subjects.list': 'List saved health checks',
  'workflow.trigger.list': 'List workflow triggers',
  'workflow.trigger.add': 'Add workflow trigger',
  'workflow.trigger.update': 'Update workflow trigger',
  'workflow.trigger.remove': 'Remove workflow trigger',
  'workflow.trigger.run_now': 'Run saved Workflow now',
};

const workflowPersonDescriptions = {
  [WORKFLOW_STORE_ACTION_IDS_V1.adopt]: 'Copy a selected Store Workflow and its bundled items into your Account. During setup, your edited draft becomes the root and the Store publication supplies its bundled Workflows and Prompts. Automations stay off.',
  [WORKFLOW_STORE_ACTION_IDS_V1.version]: 'Read details from the chosen version of a Workflow in the Store.',
  [WORKFLOW_STORE_ACTION_IDS_V1.check]: 'See whether a copy of a Store Workflow has an update available.',
  [WORKFLOW_STORE_ACTION_IDS_V1.apply]: 'Apply the selected Store Workflow version. A locally edited copy may need your choice before replacement.',
  'workflow.validate': 'Check a Workflow definition or repository file for errors without saving or starting a Run.',
  'workflow.run.start': 'Start the selected saved, catalog, inline or repository Workflow.',
  [WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1]: 'Start a fresh Session to verify replacement locators for failed Browser steps.',
  [WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1]: 'Apply verified replacements to the selected Workflow steps and rerun after all definition writes succeed.',
  [WORKFLOW_ACTIVITY_LIST_ACTION_ID_V1]: 'See recent Run summaries for this Home without opening private Workflow content.',
  'workflow.run.list': 'See started Workflow Runs and their current progress for this Home.',
  'workflow.run.summaries': 'Read a summary of the selected Workflow Runs.',
  'workflow.run.get': 'Read the current state and recorded results of one Workflow Run.',
  'workflow.run.read_state.set': 'Mark the selected Workflow failure as seen.',
  'workflow.run.wait': 'Wait for a Workflow Run to reach its next reported outcome.',
  [WORKFLOW_RUN_EDIT_ACTION_ID_V1]: 'Change how many agents this Workflow Run can start. Active agents finish their work.',
  'workflow.run.pause': 'Pause the selected Workflow Run.',
  'workflow.run.resume': 'Resume the selected paused Workflow Run.',
  [WORKFLOW_RUN_UPDATE_ACTION_ID_V1]: 'Change settings for pieces that have yet to begin a step in the selected Run.',
  'workflow.run.cancel': 'Request cancellation of the selected Workflow Run.',
  [WORKFLOW_RUN_HANDOVER_ACTION_ID_V1]: 'Send the result of this Workflow to another Session of yours.',
  'workflow.run.invocations.list': 'See step invocations recorded for the selected Workflow Run.',
  'workflow.run.invocations.get': 'Read the state and results of one Workflow step invocation.',
  'workflow.run.invocations.retry': 'Retry the selected Workflow step using its original or newly supplied input.',
  'workflow.run.invocations.publish_draft': 'Publish a validated draft result for this step while keeping the step open for review.',
  'workflow.run.invocations.complete_review': 'Submit the selected answer or decision to resolve the waiting Workflow review.',
  'workflow.run.delete': 'Delete the saved history of the selected Workflow Run.',
  'workflow.definition.list': 'See saved and plugin Workflows, with repository Workflows when a Project checkout is selected.',
  'workflow.definition.get': 'Read a saved Workflow or its selected repository version and current setup.',
  'workflow.definition.create': 'Save a new Workflow definition without starting it.',
  'workflow.definition.update': 'Replace an existing saved or repository Workflow definition after checking its current revision.',
  'workflow.definition.edit': 'Apply selected changes to a Workflow definition without replacing the whole definition.',
  'workflow.definition.delete': 'Delete the Workflow and its triggers. Its past Automation Runs are removed during retention cleanup.',
  'workflow.definition.import': 'Import JSON or YAML as an unsaved Workflow definition.',
  'workflow.definition.export': 'Export a Workflow definition or draft, including YAML when requested.',
  [WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1]: 'Draft a Workflow from selected Session work, Discussion messages, or Review evidence.',
  'workflow.subjects.list': 'See saved health checks you can use in a Workflow.',
  'workflow.trigger.list': 'See triggers and trigger sets saved for the selected Workflow.',
  'workflow.trigger.add': 'Save a new trigger for a Workflow.',
  'workflow.trigger.update': 'Change the conditions or options of a saved Workflow trigger.',
  'workflow.trigger.remove': 'Remove a trigger or an entire set. Removing the set affects its Run history during retention cleanup.',
  'workflow.trigger.run_now': 'Start a Run of the selected saved Workflow now.',
} satisfies Record<WorkflowActionIdV1, string>;

export const WORKFLOW_TRIGGER_VOICE_ARGS_EXAMPLES: Readonly<Partial<Record<WorkflowActionIdV1, string>>> = {
  'workflow.run.list': '{"targetSessionId":"session_123"}',
  'workflow.run.start': '{"source":{"kind":"inline","definition":{"version":1,"blocks":[{"kind":"step","id":"review","name":"Review","document":{"text":"Review the changes","references":[],"attachments":[]}}]},"replay":{"runId":"11111111-1111-4111-8111-111111111111","intent":"another_round"}}}',
  'workflow.trigger.list': '{"workflow":"builtin:review-and-converge"}',
  'workflow.trigger.add': '{"workflow":"builtin:review-and-converge","project":{"machineId":"machine_123","directory":"/workspace/project"},"trigger":{"kind":"schedule","enabled":true,"schedule":{"kind":"cron","scheduleExpr":"0 9 * * *","everyMs":null,"timezone":"UTC"}}}',
  'workflow.trigger.update': '{"automationId":"automation_123","triggerId":"trigger_123","expectedRevision":1,"patch":{"enabled":false}}',
  'workflow.trigger.remove': '{"automationId":"automation_123","triggerId":"trigger_123"}',
  'workflow.trigger.run_now': '{"automationId":"automation_123"}',
};

export const WORKFLOW_ACTION_DESCRIPTIONS: Readonly<Partial<Record<WorkflowActionIdV1, string>>> = {
  [WORKFLOW_RUN_HANDOVER_ACTION_ID_V1]: 'Send the result of this Workflow to another Session of yours. A Workflow started by a Run cannot be handed over because it reports to that Run.',
  [WORKFLOW_STORE_ACTION_IDS_V1.adopt]: 'Copy a pinned Store Workflow publication into the requester Account. With setup, save the caller’s edited draft as the root and copy bundled Workflows and Prompts from the pinned publication. Automation recipes stay inert.',
  [WORKFLOW_STORE_ACTION_IDS_V1.apply]: 'Apply an exact Store version. The saved Workflow owns its definition, metadata and Store lineage. replace_unedited compares that saved definition with its accepted Store base and returns needs_choice for local edits; expectedRevision rejects a concurrently changed copy; replace_confirmed explicitly replaces them; copy_separate keeps the existing copy and creates a separate updated Workflow. Automation recipes stay inert.',
  [WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1]: 'Set kind to session with an exact Session address to list recorded work. Send itemIds, name, and any choices with the same address for an unsaved draft and its open inputs. For a Discussion, select authorized message ids and use choices for unlinked messages. Workflow-backed exchanges reuse their authored definition and provenance. For Review evidence, set kind to review and select the Review, round, reviewer, and exact scenario attempts. Capture returns unsaved drafts for the ordinary editor.',
  'workflow.run.start': `Start a Workflow from a built-in or plugin catalog, a saved or inline definition, or a YAML file in the selected Project checkout. Set source.kind to repo and source.workflow to the repo reference from workflow.definition.list. The first start and a changed digest require review of the exact file. A Session caller supplies the origin Session and its Machine/workspace through authenticated Action context. inputs contains only declared workflow input values; machineId and directory inside inputs do not select a run target. executionTarget selects the leaf execution kind, not the Machine/workspace. For an inline definition, choose who runs on defaults or a step execution: ${'agentTarget' satisfies WorkflowStepSelectionFieldV1} with optional ${'modelSelection' satisfies WorkflowStepSelectionFieldV1}, or ${'roleId' satisfies WorkflowStepSelectionFieldV1} for a Role. Set effort with ${'sessionConfigOptionOverrides' satisfies WorkflowStepSelectionFieldV1}, for example {v:1,updatedAt:0,overrides:{reasoning_effort:{value:"low",updatedAt:0}}}. ${'engine' satisfies WorkflowStepSelectionFieldV1} only binds that choice to a declared input or the current item, for example {kind:"input",name:"reviewer"}; it never carries a literal Agent, model or effort. A step document is a composer document object, for example {text:"Review the changes",references:[],attachments:[]}, not a string. Validate the definition with ${'workflow.validate' satisfies WorkflowActionIdV1} before starting. The CLI, Agent, MCP and Voice can omit runId for a new start and read it from the result. Reuse a runId only to retry a start whose response is uncertain. To let a Team read this Run, set source.visibleTeamId to that Team's id. On an encrypted Account, a Run whose Team can't be confirmed opens only for the person who started it. Run again uses source.replay.runId to reopen the accepted graph, runtime and participants; Another round adds source.replay.intent="another_round" and the owner reads authorized prior outcomes into its declared previousRoundContext input. Another round retains all accepted inputs and participants; unavailable context or targets requires repair before starting. It uses the ordinary start approval; contained Actions keep their own approval and authority. To re-run from a specific occurrence, set source.replay.intent="from_occurrence" and give the Run id, exact invocation path and physical attempt id. Use the same source.sourceArtifactId with the edited source.definition or supply the exact newer saved source.replay.targetRevision. Replay requires source Run read access and destination Workflow Use access. An unavailable source key returns waiting_for_keys, an invalid occurrence returns invalid_input, and a stale target revision or an unchanged inline graph returns currentness_conflict. The source Run remains available in history.`,
  'workflow.trigger.remove': `Remove one trigger by automationId and triggerId; the last child removal leaves a Manual set. Omit triggerId to delete the whole Account trigger set, including an empty Manual set. ${WORKFLOW_AUTOMATION_REMOVAL_WARNING}`,
  'workflow.definition.delete': `Delete the saved Workflow definition and its Automation trigger sets. ${WORKFLOW_AUTOMATION_REMOVAL_WARNING}`,
  'workflow.definition.list': 'List saved Workflows in this Home Account and available plugin Workflows. Set repositoryOnly to true to list Workflow files from the selected Project checkout. Set includeRepo to true to include them on the first saved-library page. Follow nextCursor for the remaining saved Workflows. Use workflow.definition.get for the selected definition.',
  'workflow.definition.get': 'Use definitionId from workflow.definition.list for a saved definition, metadata, revision and destinations. Use the workflow repo reference from the selected checkout catalog for the YAML, parsed document, digest and consent status.',
  'workflow.definition.update': 'Replace a saved Workflow with its observed revision and complete definition. For repository Workflows, use the repo reference, observed expectedHash and either the complete definition or YAML. The result carries the written digest and its consent status.',
  'workflow.definition.import': 'Parse a versioned Workflow document from one JSON or YAML operand. The result is an unsaved definition.',
  'workflow.definition.export': 'Export a saved definition, a built-in or plugin catalog definition, or a draft. Request format yaml to include YAML for export into a Project checkout.',
  'workflow.validate': 'Validate an authored definition or a repo reference in the selected Project checkout. Validation leaves the Workflow and consent unchanged.',
  'workflow.definition.create': 'Save an authored workflow definition without running it. Supply a UUID definitionId for the new Artifact; reuse that UUID only to rejoin the same create. For named starter templates, first execute workflow.starters.list and workflow.starters.resolve. Block kinds describe workflow syntax; eligible trigger events come from workflow.events.list.',
  'workflow.trigger.add': 'Save a trigger for a Workflow. For a Bot’s weekly Memory upkeep, list its trigger sets with workflow.trigger.list using lifetimeSession.sessionId. Find the set with the inline memory-upkeep-in-session definition from workflow.starters.list. To turn an existing schedule on or off, use workflow.trigger.update with its automationId, triggerId, current expectedRevision, and patch.enabled. To turn it on when absent, save the starter’s inline definition and schedule with lifetimeSession.sessionId set to the Bot. When the person asks you to draft an Automation in chat, set trigger.enabled to false. Use the returned trigger set for review. The person can turn on the reviewed trigger with workflow.trigger.update using its current revision.',
  [WORKFLOW_ACTIVITY_LIST_ACTION_ID_V1]: 'Read recent public Run summaries in this Home Account without opening private Workflow content. Live Session, Machine and Run observations belong to an open Events view in the observing UI; this Account read explicitly reports that live coverage as unavailable. Open a selected retained cause through workflow.run.get. workflow.events.list remains the declaration catalog.',
  'workflow.run.list': 'List started workflow Runs and their progress in this Home Account. Run history can be empty while saved definitions exist; use workflow.definition.list for the workflow library. Use execution.run.list for agent execution runs.',
  'workflow.definition.edit': 'Prefer this typed operation batch for partial workflow changes; workflow.definition.update replaces the whole definition.',
  'workflow.run.invocations.publish_draft': "Publish a private draft value validated against the invocation's exact frozen result contract. Prose does not publish a result. Publication does not complete or advance the invocation. Resolve a held review explicitly through workflow.run.invocations.complete_review and its ordinary Action approval policy.",
  'workflow.run.invocations.complete_review': 'Use the stored or supplied validated result, withdraw a human wait without an answer, or request generation on a held invocation, using its exact content revision. Human-wait choice IDs are supplied as the value and may require a note.',
};

export const WorkflowInvocationRetryCliInputV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(z.omit(WorkflowActionInputSchemasV1[
  'workflow.run.invocations.retry'
], { input: true }), {
  retryInput: WorkflowActionInputSchemasV1['workflow.run.invocations.retry'].shape.input,
})));

export function bindWorkflowInvocationRetryCliInputV1(value: unknown): unknown {
  const { retryInput, ...rest } = readRecord(value);
  return { ...rest, input: retryInput };
}

/** The requester can supply a prior Run id when retrying, or allocate one for a new start. */
const WorkflowRunStartToolInputV1Schema = lazyZodSchema(() => z.extend(WorkflowRunStartRequestV1Schema, {
  runId: z.optional(WorkflowRunStartRequestV1Schema.shape.runId),
}));

const WorkflowRunStartCliWholeInputV1Schema = lazyZodSchema(() => z.extend(WorkflowRunStartRequestV1Schema, {
  runId: z._default(WorkflowRunStartRequestV1Schema.shape.runId, () => globalThis.crypto.randomUUID()),
}));

function bindWorkflowRunStartToolInputV1(value: unknown): unknown {
  const start = readRecord(value);
  return { ...start, runId: start.runId ?? globalThis.crypto.randomUUID() };
}

function bindWorkflowRunStartCliInputV1(value: unknown, context: ActionCliBindContext): unknown {
  const start = readRecord(value);
  return start.runId !== undefined || context.canonicalInput?.runId !== undefined ? start
    : { ...start, runId: actionCliDerivedDefault(globalThis.crypto.randomUUID()) };
}

function removesWholeTriggerSet(input: unknown): boolean {
  return typeof readRecord(input).triggerId !== 'string';
}

/**
 * The Workflow operands an approval names: a Workflow (saved definition id or catalog reference) by its title, an
 * existing Run by its Workflow and start time. A create allocates the new definition's id and a start the new Run's
 * id: neither names anything yet, so they stay as written.
 */
function workflowApprovalReferenceForField(actionId: WorkflowActionIdV1) {
  return (path: string, value: unknown): ApprovalActionReference | undefined => {
    if (actionId === 'workflow.run.start' && (path === 'source.definition.defaults.approvalProfileId'
      || (path.startsWith('source.definition.') && path.endsWith('.execution.approvalProfileId')))) {
      if (value === null) return { kind: 'approvalProfile', id: null, unset: 'accountSettings' };
      const profile = ApprovalProfileIdV1Schema.safeParse(value);
      if (profile.success) return { kind: 'approvalProfile', id: profile.data };
    }
    if (typeof value !== 'string' || !value.trim()) return undefined;
    if ((path === 'definitionId' && actionId !== 'workflow.definition.create')
      || path === 'source.definitionId' || path === 'workflow' || path === 'source.workflow') return { kind: 'workflow', id: value };
    if ((path === 'runId' && actionId !== 'workflow.run.start') || path === 'source.replay.runId') return { kind: 'workflowRun', id: value };
    return undefined;
  };
}

/** What a yes to this trigger covers from then on, said only when that is what gets saved. */
function describeTriggerStandingApproval(actionId: WorkflowActionIdV1, request: Readonly<Record<string, unknown>>,
  context?: ApprovalPresentationContext): string | null {
  const values = { ...request, ...readRecord(request.patch) };
  const trigger = readRecord(values.trigger);
  // "Ask me before it changes something" on the trigger can still ask at the deploy.
  if (trigger.defaultApprovalProfileId === EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID) return null;
  const named = values.actionApproval === 'automatic';
  // Nothing named: a new deploy trigger starts on Automatic when the deploy is its Workflow's only Action.
  if (!named && !(actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID && values.actionApproval === undefined
    && trigger.kind === 'pluginEvent' && values.deployment)) return null;
  const disabled = trigger.enabled === false || values.enabled === false;
  const target = readRecord(values.target);
  const { blocks } = readRecord(target.definition);
  const steps = target.kind === 'inline' && Array.isArray(blocks)
    ? walkWorkflowBlocks(blocks).map(readRecord).filter(block => block.kind === 'action' || block.kind === 'workflow') : undefined;
  if (steps && !steps.some(step => step.kind === 'workflow')) {
    if (steps.length === 1 && steps[0]?.actionId === 'deployments.deploy') {
      const environment = readRecord(readRecord(steps[0].input).environmentId);
      const id = environment.kind === 'input' ? readRecord(values.inputs)[String(environment.name)] : environment.value;
      if (typeof id === 'string') {
        return disabled
          ? phrase(context, 'Approving means this trigger deploys to Environment {environmentId} without asking again once you switch it on.', { environmentId: id })
          : phrase(context, 'Approving means this trigger deploys to Environment {environmentId} without asking again.', { environmentId: id });
      }
      return disabled
        ? phrase(context, 'Approving means this trigger deploys to the Environment in this Workflow without asking again once you switch it on.')
        : phrase(context, 'Approving means this trigger deploys to the Environment in this Workflow without asking again.');
    }
    if (!named) return null;
  }
  if (named) {
    return disabled
      ? phrase(context, 'Approving means this trigger runs these Actions without asking again once you switch it on.')
      : phrase(context, 'Approving means this trigger runs these Actions without asking again.');
  }
  return disabled
    ? phrase(context, "Approving means this trigger deploys to the Environment in this Workflow without asking again once you switch it on, if deploying is the Workflow's only Action.")
    : phrase(context, "Approving means this trigger deploys to the Environment in this Workflow without asking again, if deploying is the Workflow's only Action.");
}

export function projectSessionAllowedWorkflowStart(receipt: unknown): 'done' | undefined {
  return readRecord(receipt).admission === 'created' ? 'done' : undefined;
}

function projectSavedWorkflowTrigger(receipt: Pick<z.output<typeof WorkflowTriggerWriteResultV1Schema>,
  'postWriteFailure' | 'brokerPermissionWithdrawal' | 'databaseFindingAlertsInactive'>): 'done' | 'partly' {
  return receipt.postWriteFailure || receipt.brokerPermissionWithdrawal === 'not_withdrawn' || receipt.databaseFindingAlertsInactive
    ? 'partly'
    : 'done';
}

function projectUnconfirmedWorkflowCreate(result: ActionExecuteFailure): 'unknown' | undefined {
  return result.effectAttempted === true && result.errorCode === 'workflow_outcome_unresolved' ? 'unknown' : undefined;
}

const projectWorkflowDefinitionCreated = sessionAllowedReceipt(
  WorkflowActionOutputSchemasV1[WORKFLOW_DEFINITION_CREATE_ACTION_ID_V1], receipt => receipt.createdByRequest ? 'done' : undefined);
const projectWorkflowTriggerAdded = sessionAllowedReceipt(
  WorkflowActionOutputSchemasV1[WORKFLOW_TRIGGER_ADD_ACTION_ID], receipt =>
    receipt.createdByRequest ? projectSavedWorkflowTrigger(receipt) : undefined);

const workflowSessionAllowedOutcomes: Partial<Record<WorkflowActionIdV1, PreNormalizedActionSpec['sessionAllowedOutcome']>> = {
  [WORKFLOW_RUN_START_ACTION_ID_V1]: sessionAllowedReceipt(
    WorkflowActionOutputSchemasV1[WORKFLOW_RUN_START_ACTION_ID_V1], projectSessionAllowedWorkflowStart),
  'workflow.run.pause': sessionAllowedReceipt(WorkflowActionOutputSchemasV1['workflow.run.pause'], receipt =>
    receipt.run.state === 'paused' ? 'done' : undefined),
  [WORKFLOW_RUN_RESUME_ACTION_ID_V1]: sessionAllowedReceipt(
    WorkflowActionOutputSchemasV1[WORKFLOW_RUN_RESUME_ACTION_ID_V1], (receipt, input) =>
      receipt.intent === 'resumed' && (receipt.createdByRequest
        || (readRecord(input).mode === 'boundary' && receipt.run.state === 'queued')) ? 'done' : undefined),
  [WORKFLOW_RUN_INVOCATIONS_RETRY_ACTION_ID_V1]: sessionAllowedReceipt(
    WorkflowActionOutputSchemasV1[WORKFLOW_RUN_INVOCATIONS_RETRY_ACTION_ID_V1], receipt =>
      receipt.disposition === 'accepted' && receipt.createdByRequest ? 'done' : undefined),
  [WORKFLOW_RUN_CANCEL_ACTION_ID_V1]: sessionAllowedReceipt(
    WorkflowActionOutputSchemasV1[WORKFLOW_RUN_CANCEL_ACTION_ID_V1], receipt => {
      if (receipt.intent !== 'cancelled' || ('run' in receipt && receipt.run.state !== 'cancelled')) return;
      return 'onStop' in receipt && receipt.onStop && receipt.onStop.status !== 'confirmed' ? 'partly' : 'done';
    }),
  [WORKFLOW_DEFINITION_CREATE_ACTION_ID_V1]: (result, input) => result.ok
    ? projectWorkflowDefinitionCreated(result, input)
    : result.workflowScheduleRecovery?.createdByRequest ? 'partly' : projectUnconfirmedWorkflowCreate(result),
  [WORKFLOW_DEFINITION_UPDATE_ACTION_ID_V1]: sessionAllowedReceipt(
    WorkflowActionOutputSchemasV1[WORKFLOW_DEFINITION_UPDATE_ACTION_ID_V1], () => 'done'),
  'workflow.definition.edit': sessionAllowedReceipt(WorkflowActionOutputSchemasV1['workflow.definition.edit'], () => 'done'),
  [WORKFLOW_DEFINITION_DELETE_ACTION_ID_V1]: sessionAllowedReceipt(
    WorkflowActionOutputSchemasV1[WORKFLOW_DEFINITION_DELETE_ACTION_ID_V1], receipt => receipt.postWriteFailure ? 'partly' : 'done'),
  [WORKFLOW_TRIGGER_ADD_ACTION_ID]: (result, input) => result.ok
    ? projectWorkflowTriggerAdded(result, input) : projectUnconfirmedWorkflowCreate(result),
  [WORKFLOW_TRIGGER_UPDATE_ACTION_ID]: sessionAllowedReceipt(
    WorkflowActionOutputSchemasV1[WORKFLOW_TRIGGER_UPDATE_ACTION_ID], projectSavedWorkflowTrigger),
  [WORKFLOW_TRIGGER_REMOVE_ACTION_ID]: sessionAllowedReceipt(
    WorkflowActionOutputSchemasV1[WORKFLOW_TRIGGER_REMOVE_ACTION_ID], (receipt, input) =>
      'deleted' in receipt || typeof readRecord(input).expectedRevision === 'number'
        ? projectSavedWorkflowTrigger(receipt)
        : undefined),
};

export const WORKFLOW_ACTION_SPECS_V1: readonly PreNormalizedActionSpec[] = lazyActionSpecArray(() => WORKFLOW_ACTION_IDS_V1.map((actionId): PreNormalizedActionSpec => {
  // Voice reaches the canonical Workflow Action owner and uses the shared Ask policy.
  const voice = true;
  const voiceArgsExample = WORKFLOW_TRIGGER_VOICE_ARGS_EXAMPLES[actionId];
  const isTriggerWrite = actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID || actionId === WORKFLOW_TRIGGER_UPDATE_ACTION_ID;
  const sideEffectClass = WORKFLOW_DANGER_ACTION_IDS.has(actionId)
    ? 'danger' as const
    : WORKFLOW_READ_ACTION_IDS.has(actionId)
      ? 'read' as const
      : 'write' as const;
  const commandPath = actionId.split('.');
  const deletesRetainedContent = actionId === 'workflow.run.delete' || actionId === 'workflow.definition.delete';
  const repositoryScopedDefinition = actionId === WORKFLOW_DEFINITION_LIST_ACTION_ID_V1 || actionId === WORKFLOW_DEFINITION_GET_ACTION_ID_V1
    || actionId === WORKFLOW_DEFINITION_UPDATE_ACTION_ID_V1 || actionId === WORKFLOW_VALIDATE_ACTION_ID_V1;
  const inputHints = { ...getWorkflowInputHints(actionId, WORKFLOW_ACTION_TITLES[actionId]),
    description: workflowPersonDescriptions[actionId] };
  const sessionAllowedOutcome = workflowSessionAllowedOutcomes[actionId];
  return {
    ...(sessionAllowedOutcome === undefined ? {} : { sessionAllowedOutcome }),
    returnsContent: actionId === WORKFLOW_DEFINITION_GET_ACTION_ID_V1 ? 'files' : 'none',
    id: actionId,
    ...(actionId === WORKFLOW_ACTIVITY_LIST_ACTION_ID_V1 ? {
      requesterAccountContentDemandForInput: () => false,
    } : actionId === WORKFLOW_TRIGGER_LIST_ACTION_ID ? {
      // These selected reviews open private retained definitions.
      requesterAccountContentDemandForInput: (input: unknown) => {
        const request = readRecord(input);
        return request.healthSource !== undefined || request.fixedReadReview !== undefined;
      },
    } : actionId === WORKFLOW_DEFINITION_CREATE_ACTION_ID_V1 || actionId === WORKFLOW_TRIGGER_UPDATE_ACTION_ID
      || actionId === WORKFLOW_RUN_HANDOVER_ACTION_ID_V1 ? {
      requesterAccountContentDemandForInput: () => true,
    } : actionId === 'workflow.run.list' ? {
      requesterAccountContentDemandForInput: (input: unknown) => readRecord(input).projection === undefined
        || readRecord(input).repositoryWorkflows !== undefined,
    } : actionId === WORKFLOW_RUN_SUMMARY_ACTION_ID_V1 ? {
      requesterAccountContentDemandForInput: workflowRunSummariesRequireAccountContentV1,
    } : actionId === 'workflow.run.resume' ? {
      requesterAccountContentDemandForInput: (input: unknown, context: ActionExecutorContext) =>
        readRecord(input).mode === 'recover' || context.authority !== 'present_user'
        || context.externalActionTarget?.kind === 'machine' && Boolean(context.externalActionTarget.project),
    } : actionId === 'workflow.run.invocations.list' ? {
      requesterAccountContentDemandForInput: (input: unknown, context: ActionExecutorContext) => readRecord(input).includeContent === true || readRecord(input).includeDefinitionRevisions === true
        || context.externalActionTarget?.kind === 'machine' && Boolean(context.externalActionTarget.project),
    } : actionId === 'workflow.run.pause' || actionId === 'workflow.run.cancel' || actionId === 'workflow.run.delete' ? {
      requesterAccountContentDemandForInput: (_input: unknown, context: ActionExecutorContext) =>
        context.externalActionTarget?.kind === 'machine' && Boolean(context.externalActionTarget.project),
    } : actionId === WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1 || actionId === WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1
      || actionId === WORKFLOW_RUN_EDIT_ACTION_ID_V1 || actionId === 'workflow.run.start' || actionId === 'workflow.run.get' || actionId === 'workflow.run.wait'
      || actionId === WORKFLOW_RUN_UPDATE_ACTION_ID_V1
      || actionId === 'workflow.run.invocations.get' || actionId === 'workflow.run.invocations.retry'
      || actionId === 'workflow.run.invocations.publish_draft' || actionId === 'workflow.run.invocations.complete_review' ? {
        requesterAccountContentDemandForInput: () => true,
      } : {}),
    ...(actionId === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID ? { agentMachineReach: 'drive' as const } : {}),
    ...(actionId === 'workflow.run.cancel' ? { allowsUnreadSettings: true as const } : {}),
    ...(actionId === WORKFLOW_RUN_HANDOVER_ACTION_ID_V1 ? { requiredAuthority: 'account_automation' as const, sessionAllowedOutcome: false as const } : {}),
    executionPlacement: actionId === 'workflow.run.start' || actionId === WORKFLOW_RUN_EDIT_ACTION_ID_V1 ? 'machine' : 'account',
    ...(actionId === WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1 ? {
      sessionTarget: { field: 'session.sessionId', cardinality: 'one' },
      invocationServerIdForInput: actionInputServerId(WorkflowActionInputSchemasV1[actionId], input =>
        'kind' in input && input.kind === 'session' ? input.session.serverId : undefined),
      originalExecution: { daemonIngressSurfaces: ['cli', 'ui'] as const },
    } : {}),
    ...(actionId === WORKFLOW_RUN_START_ACTION_ID_V1 ? {
      approvalNarrowing: { narrow: (original: unknown, chosen: unknown) => {
        const { inputs: _proposed, ...fixed } = readRecord(original);
        const { inputs: _chosen, ...chosenFixed } = readRecord(chosen);
        // The reviewed source and every execution operand stay bound. Only
        // the Run owner opens that exact source and admits the input values.
        return sameStrictJsonValue(fixed, chosenFixed) ? chosen : null;
      } },
    } : {}),
    // Every Action a Run's step executes opens that Run's own ancestry first (readActionWorkflowInvocationContextV1).
    // A detached Review step reads its Project rows and keeps its Review record under the Run's own signed start.
    ...(actionId === 'workflow.run.start' ? { executionChildEffects: ['workflow.run.get', 'workflow.run.invocations.list', 'review.start'] as const } : {}),
    ...(actionId === WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1 ? {
      executionChildEffects: [WORKFLOW_DEFINITION_GET_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1] as const,
    } : actionId === WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1 ? {
      executionChildEffects: [WORKFLOW_DEFINITION_GET_ACTION_ID_V1, WORKFLOW_DEFINITION_UPDATE_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1] as const,
    } : {}),
    ...(repositoryScopedDefinition ? {
        executionPlacementForInput: (input: unknown) => workflowActionAddressesRepositoryV1(actionId, input) ? 'machine' : 'account',
        requesterAccountContentDemandForInput: (input: unknown) => workflowActionAddressesRepositoryV1(actionId, input),
      } : {}),
    ...(actionId === WORKFLOW_DEFINITION_UPDATE_ACTION_ID_V1 ? {
      safetyForInput: (input: unknown) => workflowActionAddressesRepositoryV1(actionId, input) ? 'danger' : undefined,
    } : {}),
    ...(actionId === WORKFLOW_RUN_EDIT_ACTION_ID_V1 ? {
      originalExecution: { daemonIngressSurfaces: ['cli', 'ui'] as const },
    } : {}),
    ...(actionId === 'workflow.run.start' || repositoryScopedDefinition ? {
      originalExecution: { daemonIngressSurfaces: ['cli', 'ui'] as const },
      machineRuntimeDemandForInput: (input: unknown, context: ActionExecutorContext) =>
        context.externalActionTarget?.kind === 'machine' && (workflowActionAddressesRepositoryV1(actionId, input)
          // A Run starts on the computer it names; a preset picks its own after this.
          || actionId === 'workflow.run.start' && context.externalActionTarget.project?.sessionPlacement?.kind !== 'preset')
          ? { target: context.externalActionTarget, ...(context.serverId ? { serverId: context.serverId } : {}),
            // One review: the person agrees to the Run, never also to waking its computer.
            ...(actionId === 'workflow.run.start' ? { activation: 'accepted-input' as const } : {}) }
          : null,
    } : {}),
    approvalPolicy: {
      uiConfirmation: deletesRetainedContent ? 'policy' : 'direct',
      ...(actionId === 'workflow.run.invocations.complete_review'
        ? { agentDefault: 'authority' as const, requiredSurfaces: ['voice'] as const } : {}),
      ...(actionId === 'workflow.run.pause' || actionId === 'workflow.run.cancel'
        ? { agentDefault: 'authority' as const, directSurfaces: ['mcp'] as const } : {}),
      ...(actionId === 'workflow.run.resume'
        ? { agentDefaultForInput: (input: unknown) => readRecord(input).mode === 'recover' } : {}),
      ...(isTriggerWrite ? {
        uiConfirmationForInput: (input: unknown) => isPrivateSearchConsoleEnrollmentInputV1(actionId, input),
        deciderRequirementForInput: (input: unknown) => editsScheduleSpendingLimit(actionId, input) ? 'person' : undefined,
      } : {}),
      ...(actionId === WORKFLOW_TRIGGER_UPDATE_ACTION_ID ? { mountedHostedUiDirect: isMountedScheduleChange } : {}),
      // Removing a child leaves the Habit intact; deleting the whole set loses its saved recipe.
      ...(actionId === 'workflow.trigger.remove' ? {
        uiConfirmationForInput: removesWholeTriggerSet,
      } : {}),
    },
    ...(actionId === WORKFLOW_RUN_UPDATE_ACTION_ID_V1 ? {
      projectObservationInput: redactObservationInputPaths('definition'),
    } : actionId === 'workflow.run.invocations.complete_review' ? {
      projectObservationInput: redactObservationInputPaths('update.definition'),
    } : actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID ? {
      projectObservationInput: redactObservationInputPaths('hostedDeliverySelection', 'spendingLimit.amount',
        'observationOnly.hostedDataViewAlert', 'observationOnly.hostedDataViewDigest',
        'observationOnly.brokerDelivery', 'observationOnly.brokerDeliveryReview'),
    } : actionId === WORKFLOW_TRIGGER_UPDATE_ACTION_ID ? {
      projectObservationInput: redactObservationInputPaths('patch.brokerDelivery', 'patch.brokerDeliveryReview', 'patch.spendingLimit.amount'),
    } : {}),
    ...(deletesRetainedContent || actionId === 'workflow.trigger.remove'
      ? { irreversible: true as const, confirmVerb: { key: 'common.delete', fallback: 'Delete' } } : {}),
    approvalPresentation: {
      referenceForField: workflowApprovalReferenceForField(actionId),
      ...(actionId === WORKFLOW_STORE_ACTION_IDS_V1.adopt ? {
        summary: (input: unknown, context) => readRecord(input).setup === undefined ? null
          : phrase(context, 'Approving saves the edited Workflow draft as the root and copies bundled Workflows and Prompts from the Store publication. Automations stay off.'),
      } : {}),
      // A start preallocates its new Run's id: nothing exists to name yet, so it waits in Technical details.
      // Its saved revision only pins what was reviewed; the Workflow's name is the reading.
      ...(actionId === 'workflow.run.start' ? {
        inputHints: lazyActionSpecRecord(() => {
          // A review override replaces the regular hints, so retain the schema-derived fields.
          const reviewHints: ActionInputHints = { ...inputHints, fields: [...inputHints.fields,
            { path: 'workspaceTarget.project.machineId', title: 'Computer', widget: 'text' },
            { path: 'workspaceTarget.project.directory', title: 'Folder', widget: 'text' },
          ] };
          return deriveActionInputHints(zodSchemaToJsonSchemaObject(WorkflowRunStartRequestV1Schema, { unrepresentable: 'any' }), reviewHints)
            ?? reviewHints;
        }),
        leadInputPaths: ['metadata.title', 'inputs', 'source.definition', 'workspaceTarget.project.machineId', 'workspaceTarget.project.directory', 'executionTarget'],
        technicalInputPaths: ['runId', 'source.kind', 'source.revision', 'source.definition.version', 'source.definition.defaults.profileId'],
        technicalInputPathsForInput: readWorkflowStartBlockTechnicalPaths,
      } : {}),
      ...(actionId === 'workflow.run.read_state.set' ? { technicalInputPaths: ['revision'] } : {}),
      ...(isTriggerWrite ? {
        summary: (input: unknown, context) => {
          if (context?.sessionHistory) return null;
          const request = readRecord(input);
          if (isPrivateSearchConsoleEnrollmentInputV1(actionId, input)) {
            return phrase(context, 'Approving allows the private Broker to sync the reviewed Search Console property on this schedule.');
          }
          if (request.hostedDeliverySelection !== undefined) {
            return phrase(context, 'Approving allows Happier Cloud to deliver this Data View on the chosen schedule to the selected destination.');
          }
          const trigger = readRecord(request.trigger ?? readRecord(request.patch).trigger);
          return [
            describeTriggerStandingApproval(actionId, request, context),
            trigger.kind === 'pluginEvent' && trigger.defaultApprovalProfileId === null
              ? phrase(context, 'Approving means this trigger runs by itself: its Runs act without asking first, even when strangers can write the text that starts them.') : null,
            request.termsAcceptance === undefined ? null
              : phrase(context, 'Approving accepts the Happier Cloud Terms (https://docs.happier.dev/legal/terms) and allows this Automation to start machines on infrastructure Happier operates. Happier can run commands on those machines.'),
          ].filter((line) => line !== null).join(' ') || null;
        },
        technicalInputPaths: ['termsAcceptance', 'hostedDeliverySelection'],
      } : {}),
      ...(actionId === 'workflow.definition.delete' || actionId === 'workflow.trigger.remove' ? {
        summary: (input: unknown) => actionId === 'workflow.trigger.remove'
          && !removesWholeTriggerSet(input) ? null
          : readRecord(input).mayStillStart === true ? WORKFLOW_MAY_STILL_START_REMOVAL_WARNING : WORKFLOW_AUTOMATION_REMOVAL_WARNING,
      } : {}),
    },
    approval: WORKFLOW_READ_ACTION_IDS.has(actionId) ? { result: 'required' } : { result: 'optional', flow: 'deferred' },
    title: WORKFLOW_ACTION_TITLES[actionId],
    description: WORKFLOW_ACTION_DESCRIPTIONS[actionId]
      ?? `${WORKFLOW_ACTION_TITLES[actionId]} through the canonical workflow Action owner.`,
    safety: WORKFLOW_DANGER_ACTION_IDS.has(actionId) ? 'danger' : 'safe',
    placements: [],
    bindings: {
      mcpToolName: actionId.replaceAll('.', '_'),
      // Trusted clients reach the same daemon-owned Workflow Action port. The
      // method is the Action id, so there is no second transport vocabulary.
      rpcMethod: actionId,
      ...(voice
        ? { voiceClientToolName: actionId.replaceAll('.', '_') } : {}),
    },
    surfaces: {
      ui: true,
      voice,
      agent: true,
      mcp: true,
      cli: true,
      rpc: true,
    },
    sideEffectClass,
    // A saved Workflow and the history of its Runs lie in the executing Account. Starting or steering a Run changes
    // neither, unless its inline steps make a start that does. Running a saved trigger early starts what the owner chose,
    // in the owner's name.
    changesAccount: actionId === 'workflow.run.start' ? (input: unknown) => {
      const source = readRecord(readRecord(input).source);
      return workflowChangesAccount([source.definition, source.frozenChildren]);
    }
      : sideEffectClass !== 'read' && actionId.startsWith('workflow.definition.') || isTriggerWrite || actionId === 'workflow.trigger.remove'
        || actionId === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID
        || actionId === WORKFLOW_STORE_ACTION_IDS_V1.apply || actionId === WORKFLOW_STORE_ACTION_IDS_V1.adopt
        || actionId === WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1 || actionId === 'workflow.run.delete' || actionId === 'workflow.run.read_state.set'
        || actionId === WORKFLOW_RUN_HANDOVER_ACTION_ID_V1,
    inputSchema: WorkflowActionInputSchemasV1[actionId],
    outputSchema: WorkflowActionOutputSchemasV1[actionId],
    ...(actionId === 'workflow.run.start' ? { surfaceBindings: (() => {
      const tool = { inputSchema: WorkflowRunStartToolInputV1Schema, bindInput: bindWorkflowRunStartToolInputV1,
        inputHints: { ...getWorkflowRunStartToolInputHints(WORKFLOW_ACTION_TITLES[actionId]), description: workflowPersonDescriptions[actionId] } };
      return { agent: tool, mcp: tool, voice: tool };
    })() } : actionId === WORKFLOW_RUN_HANDOVER_ACTION_ID_V1 ? {
      surfaceBindings: { agent: { inputSchema: WorkflowActionInputSchemasV1[actionId],
        inputHints: { ...inputHints, description: WORKFLOW_ACTION_DESCRIPTIONS[actionId] } } },
    } : {}),
    ...(actionId === 'workflow.definition.import' ? { outputFailures: [{ discriminant: 'ok', value: false, codeField: 'code' }] as const } : {}),
    ...(voiceArgsExample ? { examples: { voice: { argsExample: voiceArgsExample } } } : {}),
    inputHints,
    cli: {
      acceptsServerId: true,
      commands: [{ path: commandPath, visibility: 'canonical' }],
      ...(actionId === 'workflow.run.start' ? {
        inputSchema: WorkflowRunStartToolInputV1Schema,
        wholeInputSchema: WorkflowRunStartCliWholeInputV1Schema,
        bindInput: bindWorkflowRunStartCliInputV1,
      } : {}),
      ...(actionId === 'workflow.run.invocations.retry' ? {
        inputSchema: WorkflowInvocationRetryCliInputV1Schema,
        inputHints: {
          title: 'Retry workflow invocation',
          fields: [{
            path: 'retryInput',
            title: 'Retry input',
            description: 'Use {"kind":"original"} or provide a replacement authored input.',
            widget: 'json',
            required: true,
          }],
        },
        bindInput: bindWorkflowInvocationRetryCliInputV1,
      } : {}),
    },
  };
}));
