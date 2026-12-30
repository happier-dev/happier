import { MACHINES_COMMAND_RUN_ACTION_ID_V1 } from '../actions/actionIds.js';
import type { WorkflowActionFieldBindingV1 } from './workflowActionFieldBindingV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { WorkflowExperimentInputV1Schema, WorkflowExperimentResultV1Schema } from './workflowExperimentV1.js';
import { WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1 } from './workflowEffectActionIdsV1.js';
import type { PreNormalizedActionSpec } from '../actions/actionSpecs.js';
import { WorkflowBlockIdProtocolSchema } from './workflowBlockIdProtocol.js';
import { WorkflowDiscussionRoundProjectInputV1Schema, WorkflowDiscussionRoundProjectResultV1Schema } from './workflowDiscussionRoundV1.js';
import {
  CommandSuccessExitCodesV1Schema,
  WorkflowMachineCommandRunnerOutputV1Schema,
} from './commandOutputV1.js';
import { WorkflowReadingReportDeclarationV1Schema } from './workflowReportDeclarationV1.js';
export {
  CommandSuccessExitCodesV1Schema,
  getWorkflowActionOutputKindV1,
  isAcceptedCommandExitCodeV1,
  WorkflowMachineCommandOutputV1Schema,
  type CommandSuccessExitCodesV1,
  type WorkflowMachineCommandOutputV1,
} from './commandOutputV1.js';

export { WORKFLOW_EFFECT_ACTION_IDS_V1, type WorkflowEffectActionIdV1 } from './workflowEffectActionIdsV1.js';

export const WorkflowWebhookInputV1Schema = lazyZodSchema(() => z.strictObject({
  url: z.string().check(z.trim(), z.url(), z.refine((url) => /^https?:/u.test(url), 'Use HTTP or HTTPS')),
  body: StrictJsonValueSchema,
}));
export const WorkflowWebhookOutputV1Schema = lazyZodSchema(() => z.strictObject({ status: z.number().check(z.int()), body: z.string() }));
export const WorkflowMachineCommandInputV1Schema = lazyZodSchema(() => z.strictObject({
  command: z.string().check(z.minLength(1), z.refine((value) => !value.includes('\0'), 'Commands cannot contain NUL')),
  stdin: z.optional(StrictJsonValueSchema),
  env: z.optional(z.record(z.string().check(z.minLength(1), z.refine((key) => !/[=\0]/u.test(key), 'Invalid environment key')),
    z.string().check(z.refine((value) => !value.includes('\0'), 'Environment values cannot contain NUL')))),
  successExitCodes: z.optional(CommandSuccessExitCodesV1Schema),
  report: z.optional(WorkflowReadingReportDeclarationV1Schema),
}));
/** What a person reads before a Workflow's Code step runs. */
const WorkflowCodeStepReviewV1Schema = lazyZodSchema(() => z.strictObject({
  runId: z.string().check(z.minLength(1)), step: z.string(), code: z.string(),
}));
const WORKFLOW_CODE_STEP_COMMAND_PREFIX = 'happier-workflow-code:';

/** A Code step asks as a command. No shell ever runs this command: it names the step, and its input is what the person reads. */
export function createWorkflowCodeStepCommandInputV1(input: Readonly<{ blockId: string }> & z.infer<typeof WorkflowCodeStepReviewV1Schema>) {
  const { blockId, ...review } = input;
  return { command: `${WORKFLOW_CODE_STEP_COMMAND_PREFIX}${blockId}`, stdin: review };
}

/** Only an exact step name counts, so a command a shell would run always reads as that command. */
function readWorkflowCodeStepCommandInputV1(input: unknown): unknown {
  const parsed = WorkflowMachineCommandInputV1Schema.safeParse(input);
  if (!parsed.success || !parsed.data.command.startsWith(WORKFLOW_CODE_STEP_COMMAND_PREFIX)
    || !WorkflowBlockIdProtocolSchema.safeParse(parsed.data.command.slice(WORKFLOW_CODE_STEP_COMMAND_PREFIX.length)).success) return input;
  const review = WorkflowCodeStepReviewV1Schema.safeParse(parsed.data.stdin);
  return review.success ? { workflow: review.data.runId, step: review.data.step, code: review.data.code } : input;
}
/** Shell commands are authored literally or selected as one admitted Run input. */
export function isWorkflowActionLiteralFieldV1(actionId: string, field: string): boolean {
  return actionId === MACHINES_COMMAND_RUN_ACTION_ID_V1 && field === 'command'
    || actionId === 'machines.services.exec' && field === 'argv';
}

export function readWorkflowShellCommandInputV1(
  actionId: string, field: string, binding: WorkflowActionFieldBindingV1 | undefined,
): string | undefined {
  if (actionId === MACHINES_COMMAND_RUN_ACTION_ID_V1 && field === 'command'
    && binding?.kind === 'input' && !binding.path?.length) return binding.name;
}

export function readEmptyOptionalWorkflowCommandInputV1(
  leaf: { actionId: string; input: Readonly<Record<string, WorkflowActionFieldBindingV1>> },
  definition: { inputs: readonly { name: string; required: boolean }[] },
  values: Readonly<Record<string, unknown>>,
): string | undefined {
  const name = readWorkflowShellCommandInputV1(leaf.actionId, 'command', leaf.input.command);
  if (name && (values[name] === '' || values[name] === undefined)
    && definition.inputs.some(field => field.name === name && !field.required)) return name;
}

export const WorkflowEffectActionInputSchemasV1 = {
  [WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1]: lazyZodSchema(() => WorkflowExperimentInputV1Schema),
  'workflow.discussion.round.project': lazyZodSchema(() => WorkflowDiscussionRoundProjectInputV1Schema),
  'webhooks.call': WorkflowWebhookInputV1Schema,
  'machines.command.run': WorkflowMachineCommandInputV1Schema,
} as const;
export const WorkflowEffectActionOutputSchemasV1 = {
  [WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1]: lazyZodSchema(() => WorkflowExperimentResultV1Schema),
  'workflow.discussion.round.project': lazyZodSchema(() => WorkflowDiscussionRoundProjectResultV1Schema),
  'webhooks.call': WorkflowWebhookOutputV1Schema,
  'machines.command.run': lazyZodSchema(() => WorkflowMachineCommandRunnerOutputV1Schema),
} as const;

const MACHINE_COMMAND_FIELD = { path: 'command', title: 'Command', widget: 'textarea' } as const;
const MACHINE_COMMAND_INPUT_FIELDS = [
  { path: 'stdin', title: 'JSON input', widget: 'json' },
  { path: 'env', title: 'Environment', widget: 'json' },
] as const;

export const WORKFLOW_EFFECT_ACTION_SPECS_V1 = [
  {
    id: WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1, returnsContent: 'none', approval: { result: 'none' },
    title: 'Evaluate experiment readings', description: 'Read admitted experiment rules and compare retained readings.',
    safety: 'safe', sideEffectClass: 'read', requiredAuthority: 'account_automation', executionPlacement: 'account', placements: [],
    surfaces: { ui: false, voice: false, agent: false, mcp: false, cli: false, rpc: false },
    inputSchema: WorkflowEffectActionInputSchemasV1[WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1],
    outputSchema: WorkflowEffectActionOutputSchemasV1[WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1],
  },
  {
    id: 'workflow.discussion.round.project', returnsContent: 'none', approval: { result: 'required' }, title: 'Read Discussion round outcomes',
    description: 'Project completed participant outcomes in the current accepted Workflow frame. Pass and next speakers come from exact reply custody, never prose.',
    safety: 'safe', sideEffectClass: 'read', requiredAuthority: 'account_automation', executionPlacement: 'account', placements: [],
    bindings: { mcpToolName: 'workflow_discussion_round_project', voiceClientToolName: 'workflow_discussion_round_project', rpcMethod: 'workflow.discussion.round.project' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: true },
    inputSchema: WorkflowEffectActionInputSchemasV1['workflow.discussion.round.project'],
    outputSchema: WorkflowEffectActionOutputSchemasV1['workflow.discussion.round.project'],
    inputHints: { description: 'See the replies and next speakers for the current Workflow Discussion round.', fields: [
      { path: 'collections', title: 'Round blocks', widget: 'json', required: true },
      { path: 'phase', title: 'Phase', widget: 'select', options: [
        { value: 'prepare', label: 'Prepare' }, { value: 'complete', label: 'Complete' },
      ] },
      { path: 'rosterInput', title: 'Roster input', widget: 'text' },
      { path: 'previousProjectionBlockId', title: 'Previous projection block', widget: 'text' },
      { path: 'preparationBlockId', title: 'Preparation block', widget: 'text' },
    ] },
  },
  {
    id: 'webhooks.call', approval: {result: 'required'}, titleKey: "workflows.actionTitles.callWebhook", title: 'Call a webhook',
    description: 'POST typed JSON through the host webhook destination policy. Retains the response; status 300 or higher fails.',
    safety: 'danger', sideEffectClass: 'write', changesAccount: true, requiredAuthority: 'account_automation',
    executionPlacement: 'account', placements: [],
    bindings: { mcpToolName: 'webhooks_call', rpcMethod: 'webhooks.call' },
    surfaces: { ui: false, voice: false, agent: true, mcp: true, cli: true, rpc: true },
    inputSchema: WorkflowWebhookInputV1Schema, outputSchema: WorkflowWebhookOutputV1Schema,
    inputHints: { description: 'Send a JSON request to a configured webhook and keep the response in the Run.', fields: [
      { path: 'url', title: 'Webhook URL', widget: 'text', required: true },
      { path: 'body', title: 'JSON body', widget: 'json', required: true },
    ] },
  },
  {
    id: 'machines.command.run', approval: {result: 'required'}, titleKey: "workflows.actionTitles.runCommand", title: 'Run a command',
    description: 'Run literal shell syntax on the selected Machine in its project workspace. Dynamic values belong in JSON stdin or env. Retains exit code, stdout and stderr.',
    safety: 'danger', sideEffectClass: 'danger', changesAccount: false, requiredAuthority: 'account_automation',
    executionPlacement: 'machine', placements: [],
    bindings: { mcpToolName: 'machines_command_run', rpcMethod: 'machines.command.run' },
    surfaces: { ui: false, voice: false, agent: true, mcp: true, cli: true, rpc: true },
    inputSchema: WorkflowMachineCommandInputV1Schema, outputSchema: WorkflowEffectActionOutputSchemasV1['machines.command.run'],
    inputHints: { description: 'Run a command in the selected Machine’s Project workspace and read its output and exit status.', fields: [
      { ...MACHINE_COMMAND_FIELD, required: true }, ...MACHINE_COMMAND_INPUT_FIELDS,
    ] },
    approvalPresentation: {
      projectInput: readWorkflowCodeStepCommandInputV1,
      inputHints: { fields: [
        { path: 'workflow', title: 'Workflow', widget: 'text' },
        { path: 'step', title: 'Step', widget: 'text' },
        { path: 'code', title: 'Code', widget: 'textarea' },
        MACHINE_COMMAND_FIELD, ...MACHINE_COMMAND_INPUT_FIELDS,
      ] },
      codeInputPaths: ['code'],
      referenceForField: (path, value) => path === 'workflow' && typeof value === 'string' ? { kind: 'workflowRun', id: value } : undefined,
    },
  },
] as const satisfies readonly PreNormalizedActionSpec[];
