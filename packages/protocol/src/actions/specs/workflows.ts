import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import type { PreNormalizedActionSpec } from './definition.js';
import type { ActionExecutorContext } from '../executor/types.js';
import type { ApprovalActionReference } from '../actionApprovalPresentation.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { z } from '../../zodRuntimePolicy.js';
import { WorkflowActionInputSchemasV1, WorkflowActionOutputSchemasV1, type WorkflowActionIdV1 } from '../../workflows/actionsV1.js';
import type { WorkflowStepSelectionV1 } from '../../workflows/workflowV1.js';
import { WORKFLOW_ACTION_IDS_V1, WORKFLOW_ACTIVITY_LIST_ACTION_ID_V1, WORKFLOW_DANGER_ACTION_IDS, WORKFLOW_READ_ACTION_IDS } from '../actionIds.js';
import { getWorkflowInputHints, WORKFLOW_AUTOMATION_REMOVAL_WARNING } from './workflowInputHints.js';

/** Spec guidance names authored step-selection fields through the schema's own keys. */
type WorkflowStepSelectionFieldV1 = keyof WorkflowStepSelectionV1;


export { WORKFLOW_DANGER_ACTION_IDS, WORKFLOW_READ_ACTION_IDS } from '../actionIds.js';

export const WORKFLOW_ACTION_TITLES: Readonly<Record<WorkflowActionIdV1, string>> = {
  'workflow.validate': 'Validate workflow',
  'workflow.run.start': 'Start workflow run',
  [WORKFLOW_ACTIVITY_LIST_ACTION_ID_V1]: 'List workflow activity',
  'workflow.run.list': 'List workflow Runs',
  'workflow.run.summaries': 'Summarize workflow Runs',
  'workflow.run.get': 'Get workflow Run',
  'workflow.run.read_state.set': 'Mark workflow failure seen',
  'workflow.run.wait': 'Wait for workflow Run',
  'workflow.run.pause': 'Pause workflow Run',
  'workflow.run.resume': 'Resume workflow Run',
  'workflow.run.cancel': 'Cancel workflow Run',
  'workflow.run.invocations.list': 'List workflow invocations',
  'workflow.run.invocations.get': 'Get workflow invocation',
  'workflow.run.invocations.retry': 'Retry workflow invocation',
  'workflow.run.invocations.publish_draft': 'Publish workflow draft result',
  'workflow.run.invocations.complete_review': 'Complete workflow review',
  'workflow.run.delete': 'Delete workflow Run history',
  'workflow.definition.list': 'List saved workflow definitions',
  'workflow.definition.get': 'Get saved workflow definition',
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

export const WORKFLOW_TRIGGER_VOICE_ARGS_EXAMPLES: Readonly<Partial<Record<WorkflowActionIdV1, string>>> = {
  'workflow.run.list': '{"targetSessionId":"session_123"}',
  'workflow.run.start': '{"runId":"22222222-2222-4222-8222-222222222222","source":{"kind":"inline","definition":{"version":1,"blocks":[{"kind":"step","id":"review","name":"Review","document":{"text":"Review the changes","references":[],"attachments":[]}}]},"replay":{"runId":"11111111-1111-4111-8111-111111111111","intent":"another_round"}}}',
  'workflow.trigger.list': '{"workflow":"builtin:review-and-converge"}',
  'workflow.trigger.add': '{"workflow":"builtin:review-and-converge","project":{"machineId":"machine_123","directory":"/workspace/project"},"trigger":{"kind":"schedule","enabled":true,"schedule":{"kind":"cron","scheduleExpr":"0 9 * * *","everyMs":null,"timezone":"UTC"}}}',
  'workflow.trigger.update': '{"automationId":"automation_123","triggerId":"trigger_123","expectedRevision":1,"patch":{"enabled":false}}',
  'workflow.trigger.remove': '{"automationId":"automation_123","triggerId":"trigger_123"}',
  'workflow.trigger.run_now': '{"automationId":"automation_123"}',
};

export const WORKFLOW_ACTION_DESCRIPTIONS: Readonly<Partial<Record<WorkflowActionIdV1, string>>> = {
  'workflow.definition.capture': 'Prepare an editable draft from explicitly selected authorized Discussion messages. Review inferred steps, exact dependencies and per-run question/participant inputs; use choices to resolve unlinked messages. Workflow-backed exchanges reuse their authored definition and source provenance. Capture does not save, share or start work; open the draft in the ordinary editor and save with workflow.definition.create.',
  'workflow.run.start': `Start an ordinary workflow from a built-in/plugin catalog, a saved definition, or an inline definition. A Session caller supplies the origin Session and its Machine/workspace through authenticated Action context. inputs contains only declared workflow input values; machineId and directory inside inputs do not select a run target. executionTarget selects the leaf execution kind, not the Machine/workspace. For an inline definition, choose who runs on defaults or a step execution: ${'agentTarget' satisfies WorkflowStepSelectionFieldV1} with optional ${'modelSelection' satisfies WorkflowStepSelectionFieldV1}, or ${'roleId' satisfies WorkflowStepSelectionFieldV1} for a Role. Set effort with ${'sessionConfigOptionOverrides' satisfies WorkflowStepSelectionFieldV1}, for example {v:1,updatedAt:0,overrides:{reasoning_effort:{value:"low",updatedAt:0}}}. ${'engine' satisfies WorkflowStepSelectionFieldV1} only binds that choice to a declared input or the current item, for example {kind:"input",name:"reviewer"}; it never carries a literal Agent, model or effort. A step document is a composer document object, for example {text:"Review the changes",references:[],attachments:[]}, not a string. Validate the definition with ${'workflow.validate' satisfies WorkflowActionIdV1} before starting. Retain runId when a response is uncertain. Run again uses source.replay.runId to reopen the accepted graph, runtime and participants; Another round adds source.replay.intent="another_round" and the owner reads authorized prior outcomes into its declared previousRoundContext input. Another round retains all accepted inputs and participants; unavailable context or targets requires repair before starting. It uses the ordinary start approval; contained Actions keep their own approval and authority.`,
  'workflow.trigger.remove': `Remove one trigger by automationId and triggerId; the last child removal leaves a Manual set. Omit triggerId to delete the whole Account trigger set, including an empty Manual set. ${WORKFLOW_AUTOMATION_REMOVAL_WARNING}`,
  'workflow.definition.delete': `Delete the saved Workflow definition and its Automation trigger sets. ${WORKFLOW_AUTOMATION_REMOVAL_WARNING}`,
  'workflow.definition.list': 'List saved workflows in this Home Account and available plugin workflows. Returns summaries: metadata, step count, content availability and trigger summaries, plus pluginWorkflows when available. Summaries do not include the definition body or its destinations. Follow nextCursor to read later pages; use workflow.definition.get to read a saved definition in full.',
  'workflow.definition.get': 'Read one saved workflow definition, its metadata, revision and destinations using a definitionId from workflow.definition.list.',
  'workflow.definition.create': 'Save an authored workflow definition without running it. Supply a UUID definitionId for the new Artifact; reuse that UUID only to rejoin the same create. For named starter templates, first execute workflow.starters.list and workflow.starters.resolve. Block kinds describe workflow syntax; eligible trigger events come from workflow.events.list.',
  'workflow.trigger.add': 'Save a trigger for a Workflow. For a Bot’s Look around weekly upkeep, list its trigger sets with workflow.trigger.list using lifetimeSession.sessionId. Find the set with the inline memory-upkeep-in-session definition from workflow.starters.list. To turn an existing schedule on or off, use workflow.trigger.update with its automationId, triggerId, current expectedRevision, and patch.enabled. To turn it on when absent, save the starter’s inline definition and schedule with lifetimeSession.sessionId set to the Bot. When the person asks you to draft an Automation in chat, set trigger.enabled to false. Use the returned trigger set for review. The person can turn on the reviewed trigger with workflow.trigger.update using its current revision.',
  [WORKFLOW_ACTIVITY_LIST_ACTION_ID_V1]: 'Read recent public Run summaries in this Home Account without opening private Workflow content. Live Session, Machine and Run observations belong to an open Events view in the observing UI; this Account read explicitly reports that live coverage as unavailable. Open a selected retained cause through workflow.run.get. workflow.events.list remains the declaration catalog.',
  'workflow.run.list': 'List started workflow Runs and their progress in this Home Account. Run history can be empty while saved definitions exist; use workflow.definition.list for the workflow library. Use execution.run.list for agent execution runs.',
  'workflow.definition.edit': 'Prefer this typed operation batch for partial workflow changes; workflow.definition.update replaces the whole definition.',
  'workflow.run.invocations.publish_draft': "Publish a private draft value validated against the invocation's exact frozen result contract. Prose does not publish a result. Publication does not complete or advance the invocation. Resolve a held review explicitly through workflow.run.invocations.complete_review and its ordinary Action approval policy.",
  'workflow.run.invocations.complete_review': 'Use the stored or supplied validated result, or request generation on the held invocation, using its exact content revision. Supplied results retain host-authenticated human or agent attribution.',
};

export const WorkflowInvocationRetryCliInputV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(z.omit(WorkflowActionInputSchemasV1[
  'workflow.run.invocations.retry'
], { input: true }), {
  retryInput: WorkflowActionInputSchemasV1['workflow.run.invocations.retry'].shape.input,
})));

export function bindWorkflowInvocationRetryCliInputV1(value: unknown): unknown {
  const { retryInput, ...rest } = WorkflowInvocationRetryCliInputV1Schema.parse(value);
  return { ...rest, input: retryInput };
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
    if (typeof value !== 'string' || !value.trim()) return undefined;
    if ((path === 'definitionId' && actionId !== 'workflow.definition.create')
      || path === 'source.definitionId' || path === 'workflow' || path === 'source.workflow') return { kind: 'workflow', id: value };
    if ((path === 'runId' && actionId !== 'workflow.run.start') || path === 'source.replay.runId') return { kind: 'workflowRun', id: value };
    return undefined;
  };
}

export const WORKFLOW_ACTION_SPECS_V1: readonly PreNormalizedActionSpec[] = lazyActionSpecArray(() => WORKFLOW_ACTION_IDS_V1.map((actionId): PreNormalizedActionSpec => {
  // Voice reaches the ordinary Action owner but cannot complete a person's review.
  const voice = actionId !== 'workflow.run.invocations.complete_review';
  const voiceArgsExample = WORKFLOW_TRIGGER_VOICE_ARGS_EXAMPLES[actionId];
  const sideEffectClass = WORKFLOW_DANGER_ACTION_IDS.has(actionId)
    ? 'danger' as const
    : WORKFLOW_READ_ACTION_IDS.has(actionId)
      ? 'read' as const
      : 'write' as const;
  const commandPath = actionId.split('.');
  const deletesRetainedContent = actionId === 'workflow.run.delete' || actionId === 'workflow.definition.delete';
  return {
    id: actionId,
    ...(actionId === WORKFLOW_ACTIVITY_LIST_ACTION_ID_V1 ? {
      requesterAccountContentDemandForInput: () => false,
    } : actionId === 'workflow.run.list' ? {
      requesterAccountContentDemandForInput: (input: unknown) => readRecord(input).projection === undefined,
    } : actionId === 'workflow.run.resume' ? {
      requesterAccountContentDemandForInput: (input: unknown, context: ActionExecutorContext) =>
        readRecord(input).mode === 'recover' || context.authority !== 'present_user'
        || context.externalActionTarget?.kind === 'machine' && Boolean(context.externalActionTarget.project),
    } : actionId === 'workflow.run.invocations.list' ? {
      requesterAccountContentDemandForInput: (input: unknown, context: ActionExecutorContext) => readRecord(input).includeContent === true
        || context.externalActionTarget?.kind === 'machine' && Boolean(context.externalActionTarget.project),
    } : actionId === 'workflow.run.pause' || actionId === 'workflow.run.cancel' || actionId === 'workflow.run.delete' ? {
      requesterAccountContentDemandForInput: (_input: unknown, context: ActionExecutorContext) =>
        context.externalActionTarget?.kind === 'machine' && Boolean(context.externalActionTarget.project),
    } : actionId === 'workflow.run.start' || actionId === 'workflow.run.get' || actionId === 'workflow.run.wait'
      || actionId === 'workflow.run.invocations.get' || actionId === 'workflow.run.invocations.retry'
      || actionId === 'workflow.run.invocations.publish_draft' || actionId === 'workflow.run.invocations.complete_review' ? {
        requesterAccountContentDemandForInput: () => true,
      } : {}),
    executionPlacement: actionId === 'workflow.run.start' ? 'machine' : 'account',
    ...(actionId === 'workflow.run.start' ? { originalExecution: { daemonIngressSurfaces: ['cli', 'ui'] as const } } : {}),
    approvalPolicy: {
      uiConfirmation: deletesRetainedContent ? 'policy' : 'direct',
      ...(actionId === 'workflow.run.invocations.complete_review' ? { agentDefault: 'authority' as const } : {}),
      // Removing a child leaves the Habit intact; deleting the whole set loses its saved recipe.
      ...(actionId === 'workflow.trigger.remove' ? {
        uiConfirmationForInput: removesWholeTriggerSet,
      } : {}),
    },
    ...(deletesRetainedContent || actionId === 'workflow.trigger.remove'
      ? { irreversible: true as const, confirmVerb: { key: 'common.delete', fallback: 'Delete' } } : {}),
    approvalPresentation: {
      referenceForField: workflowApprovalReferenceForField(actionId),
      // A start preallocates its new Run's id: nothing exists to name yet, so it waits in Technical details.
      // Its saved revision only pins what was reviewed; the Workflow's name is the reading.
      ...(actionId === 'workflow.run.start' ? { technicalInputPaths: ['runId', 'source.revision'] } : {}),
      ...(actionId === 'workflow.definition.delete' || actionId === 'workflow.trigger.remove' ? {
        summary: (input: unknown) => actionId === 'workflow.trigger.remove'
          && !removesWholeTriggerSet(input) ? null : WORKFLOW_AUTOMATION_REMOVAL_WARNING,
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
    inputSchema: WorkflowActionInputSchemasV1[actionId],
    outputSchema: WorkflowActionOutputSchemasV1[actionId],
    ...(voiceArgsExample ? { examples: { voice: { argsExample: voiceArgsExample } } } : {}),
    inputHints: getWorkflowInputHints(actionId, WORKFLOW_ACTION_TITLES[actionId]),
    cli: {
      acceptsServerId: true,
      commands: [{ path: commandPath, visibility: 'canonical' }],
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
