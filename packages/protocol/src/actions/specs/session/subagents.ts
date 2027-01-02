import { startChangesAccount } from '../accountChangingInput.js';
import { readCrewRunRowSelectorV1 } from '../../agentStartActions.js';
import { lazyActionSpecArray } from '../../lazyActionSpecValue.js';
import { selectTeamCredentialSourcesForApproval } from '../teamCredentialApproval.js';
import { RUN_START_APPROVAL_PRESENTATION } from '../agentStartApproval.js';
import type { PreNormalizedActionSpec } from '../definition.js';
import { PlanStartInputSchema, DelegateStartInputSchema, VoiceAgentStartInputSchema } from '../executionRuns.js';
import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';
import { delegateStartCompletion, planStartCompletion, projectSessionAllowedRunFanout, projectSessionAllowedRunStart } from '../executionRunCompletion.js';
import { sessionAllowedReceipt } from '../../executor/sessionAllowedOutcome.js';
import { EXECUTION_RUN_ACTION_PERMISSION_INPUTS, EXECUTION_RUN_ACTION_PERMISSION_MODE_DESCRIPTION, readOnlyExecutionRunPermissionFieldV1 } from '../../executionRunActionPermissionMode.js';
import { SubagentLifecycleDetailV1Schema, SubagentRefInputV1Schema, SubagentRefV1Schema, SubagentStatusV1Schema } from '../../../sessions/subagents/subagentRefV1.js';
import { RPC_METHODS, SESSION_RPC_METHODS } from '../../../rpc/methods.js';
import { NativeSubagentControlRequestV1Schema, NativeSubagentControlResultV1Schema } from '../../../sessions/subagents/subagentRefV1.js';
import { StrictJsonValueSchema } from '../../../json/strictJsonValue.js';
import { readRecord } from '../../../inputs/inputRecords.js';
import { resolveExecutionRunMachineRuntimeDemand, resolveSessionDriveMachineRuntimeDemandV1 } from '../../executor/sessionScope.js';
import { SESSION_SUBAGENTS_CONTROL_ACTION_ID, SESSION_SUBAGENTS_GET_ACTION_ID, SESSION_SUBAGENTS_LIST_ACTION_ID, SIDE_QUESTION_START_ACTION_ID } from '../../actionIds.js';
import { ExecutionRunStartResponseSchema } from '../../../execution/runs/responseSchemas.js';
import { AgentActivityStatusV1Schema } from '../../../sessions/work/agentActivity/agentActivityStatusV1.js';
import { NonBlankOpaqueIdentifierSchema } from '../../../strings/opaqueIdentifier.js';

const transcriptBeforeSeq = () => z.number().check(z.int(), z.minimum(1), z.maximum(Number.MAX_SAFE_INTEGER));
const subagentId = () => z.string().check(z.trim(), z.minLength(1));

const SubagentReadOperandSchema = lazyZodSchema(() => z.strictObject({
  sessionId: subagentId(),
  entryId: subagentId(),
  toolId: subagentId(),
  beforeSeq: z.optional(transcriptBeforeSeq()),
}));
export type SubagentReadOperand = z.infer<typeof SubagentReadOperandSchema>;

export const SubagentListInputSchema = lazyZodSchema(() => z.looseObject({
  sessionId: z.optional(subagentId()),
  beforeSeq: z.optional(transcriptBeforeSeq()),
}));

export const SubagentGetInputSchema = SubagentReadOperandSchema;
const SubagentControlInputSchema = lazyZodSchema(() => z.extend(NativeSubagentControlRequestV1Schema, {
  sessionId: subagentId(),
}));
export type SubagentControlInput = z.infer<typeof SubagentControlInputSchema>;

const SubagentRosterRowSchema = lazyZodSchema(() => z.object({
  id: subagentId(),
  status: AgentActivityStatusV1Schema,
  title: z.string(),
  startedAtMs: z.nullable(z.number()),
  endedAtMs: z.nullable(z.number()),
  parentId: z.nullable(z.string()),
  operand: SubagentReadOperandSchema,
  nativeControlToolId: z.optional(NonBlankOpaqueIdentifierSchema),
}));
const SubagentListOutputSchema = lazyZodSchema(() => z.object({
  rows: z.array(SubagentRosterRowSchema),
  nextBeforeSeq: z.nullable(transcriptBeforeSeq()),
}));
const SubagentGetOutputSchema = lazyZodSchema(() => z.nullable(z.extend(SubagentRosterRowSchema, {
  detail: z.nullable(z.object({
    sidechainId: z.nullable(z.string()),
    tool: z.object({
      name: z.string(),
      input: StrictJsonValueSchema,
      result: z.optional(StrictJsonValueSchema),
    }),
    messages: z.array(StrictJsonValueSchema),
    nextBeforeSeq: z.nullable(transcriptBeforeSeq()),
  })),
})));

export const SubagentWatchInputSchema = lazyZodSchema(() => z.looseObject({
  parentSessionId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  id: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));

export const SubagentStatusUpdateInputSchema = lazyZodSchema(() => z.looseObject({
  id: z.string().check(z.trim(), z.minLength(1)),
  parentSessionId: z.string().check(z.trim(), z.minLength(1)),
  status: SubagentStatusV1Schema,
  lifecycleDetail: z.optional(SubagentLifecycleDetailV1Schema),
  completedAt: z.optional(z.number().check(z.int(), z.nonnegative())),
}));

export const SubagentCompleteInputSchema = lazyZodSchema(() => z.looseObject({
  id: z.string().check(z.trim(), z.minLength(1)),
  parentSessionId: z.string().check(z.trim(), z.minLength(1)),
  status: z.optional(z.enum(['completed', 'failed', 'aborted'])),
  lifecycleDetail: z.optional(SubagentLifecycleDetailV1Schema),
  completedAt: z.optional(z.number().check(z.int(), z.nonnegative())),
}));

export const SubagentWatchSnapshotOutputSchema = lazyZodSchema(() => z.looseObject({
  kind: z.literal('snapshot'),
  subagents: z.array(SubagentRefV1Schema),
}));

function createSubagentActionSpecs() {
  return Object.freeze([
  // Only the person can start a side question, including on a Session they can only read.
  {
    id: SIDE_QUESTION_START_ACTION_ID,
    executionPlacement: 'session',
    machineRuntimeDemandForInput: resolveExecutionRunMachineRuntimeDemand,
    title: 'Ask a side question',
    description: 'Ask about this Session without interrupting the main conversation.',
    inputHints: { description: 'Ask about this Session without interrupting the main conversation.', fields: [], },
    sideEffectClass: 'write', changesAccount: false,
    safety: 'safe',
    approval: { result: 'none' },
    placements: ['slash_command', 'agent_input_chips'],
    slash: { tokens: ['/btw'] },
    surfaces: { ui: true, voice: false, agent: false, mcp: false, cli: false, rpc: false },
    inputSchema: lazyZodSchema(() => z.strictObject({
      sessionId: subagentId(),
      question: z.string().check(z.trim(), z.minLength(1)),
    })),
    outputSchema: ExecutionRunStartResponseSchema,
    sessionAllowedOutcome: sessionAllowedReceipt(ExecutionRunStartResponseSchema, projectSessionAllowedRunStart),
  } satisfies PreNormalizedActionSpec,
  {
    id: 'subagents.plan.start', executionPlacement: 'session', approval: {result: 'optional',flow: 'deferred'},
    approvalScope: { subjectKinds: ['machine'], machineRuntimeDemand: true },
    approvalPresentation: { ...RUN_START_APPROVAL_PRESENTATION, leadInputPaths: ['instructions'], teamCredentialSources: selectTeamCredentialSourcesForApproval },
    machineRuntimeDemandForInput: (input, context) => resolveExecutionRunMachineRuntimeDemand(
      readRecord(readRecord(input).target).kind === 'detached' ? { sessionId: null } : input, context),
    titleKey: "commandPalette.commands.startPlanRunTitle",
    title: 'Start plan run',
    sideEffectClass: 'external', changesAccount: startChangesAccount,
    safety: 'safe',
    placements: ['agent_input_chips', 'session_action_menu', 'command_palette', 'slash_command', 'voice_panel'],
    slash: { tokens: ['/h.plan'] },
    bindings: { voiceClientToolName: 'startPlan', mcpToolName: 'subagents_plan_start' },
    inputHints: {
      title: 'Start a planning run',
      description: 'Start one or more Happier-managed planning runs using selected Agent backend targets; targets are Agent choices, not parallelism capacity.',
      fields: [
        {
          path: 'backendTargetKeys',
          title: 'Agent',
          description: 'The Agent that does the work, one for each start. For several at once, start several, or use your own subagents.',
          widget: 'multiselect',
          required: true,
          optionsSourceId: 'execution.backends.enabled',
          maxSelections: 1,
        },
        {
          path: 'instructions',
          title: 'Instructions',
          description: 'What you want the planner(s) to do.',
          widget: 'textarea',
          required: true,
        },
        readOnlyExecutionRunPermissionFieldV1('subagents.plan.start'),
        {
          path: 'modelId',
          title: 'Model id',
          description: 'Optional explicit model applied to every started run. Omit to inherit the applied parent choice for an attached child; independent starts use defaults.',
          widget: 'text',
          optionsSourceId: 'agents.models.available',
        },
        {
          path: 'teamCredentialModel',
          title: 'Team credential model (json)',
          description: 'Optional exact Team credential resource/model selection from the recipient-safe Team catalog. Mutually exclusive with modelSelection.',
          widget: 'json',
          optionsSourceId: 'teams.credential_models.available',
        },
        {
          path: 'workspaceWrites',
          title: 'Workspace writes',
          widget: 'select',
          options: [{ value: 'deny', label: 'Deny' }],
        },
        {
          path: 'secretReferenceOverlay',
          title: 'Saved Secret overrides (json)',
          description: 'Optional value-free Saved Secret references for this launch only. Values are resolved by the exact daemon and the selected Profile is not changed.',
          widget: 'json',
        },
        {
          path: 'configOptions',
          title: 'Configuration',
          description: 'Optional agent config-option overrides applied to every started run, e.g. {"reasoning_effort":"high"}. Merged canonically; a conflict with sessionConfigOptionOverrides fails.',
          widget: 'json',
          optionsSourceId: 'agents.config_options.available',
        },
        {
          path: 'connectedServices',
          title: 'Connected services',
          description: 'Optional account choice for every target. Attached omission inherits the parent choice; independent starts use Account defaults. Name a service such as "openai-codex" to use its saved default, use "native" for native sign-in, or pass the value sessions.spawn.connected_services.list gives for an account. An exact connectedServicesByBackendTargetKey entry overrides it.',
          widget: 'json',
          optionsSourceId: 'sessions.spawn.connected_services.available',
        },
        {
          path: 'connectedServicesByBackendTargetKey',
          title: 'Connected services per target (json)',
          description: 'Optional account choice keyed by the exact target. Accepts the same forms as connectedServices. An omitted entry uses the blanket selection if supplied. Otherwise, attached omission inherits the parent choice; independent starts use Account defaults.',
          widget: 'textarea',
          optionsSourceId: 'sessions.spawn.connected_services.available',
        },
      ],
    },
    examples: {
      voice: { argsExample: '{"backendTargetKeys":["agent:codex"],"instructions":"Plan the changes."}' },
    },
	    surfaces: {
	      ui: true,
	      voice: true,
	      agent: true,
	      mcp: true,
	      cli: true,
	      rpc: false,
	      },
	    outputSchema: StrictJsonValueSchema,
	    inputSchema: PlanStartInputSchema,
	    completion: planStartCompletion,
	    sessionAllowedOutcome: sessionAllowedReceipt(StrictJsonValueSchema, receipt => projectSessionAllowedRunFanout(receipt, 'plan')),
	  } satisfies PreNormalizedActionSpec,
  {
    id: 'subagents.delegate.start', executionPlacement: 'session', approval: {result: 'optional',flow: 'deferred'},
    approvalScope: { subjectKinds: ['machine'], machineRuntimeDemand: true },
    approvalPresentation: { ...RUN_START_APPROVAL_PRESENTATION, leadInputPaths: ['instructions'], teamCredentialSources: selectTeamCredentialSourcesForApproval },
    machineRuntimeDemandForInput: resolveExecutionRunMachineRuntimeDemand,
    originalExecution: { machineAdmission: 'requester_own_work' },
    requesterAccountContentDemandForInput: (input, context) =>
      Boolean(readCrewRunRowSelectorV1('subagents.delegate.start', input) && (readRecord(input).sessionId ?? context.defaultSessionId)),
    title: 'Hand off a task',
    description: 'Start one helper Run with a task of its own. Put the task in instructions and choose the Agent in backendTargetKeys, or a member of this Session’s Crew in crewRowId. For several helpers, start it once for each. Use workspaceChoice with shared_new_worktree for the first helper and reuse_shared_worktree with that Run’s ID as producerRunId for later helpers in this Session.',
    sideEffectClass: 'external', changesAccount: startChangesAccount,
    safety: 'safe',
    placements: ['agent_input_chips', 'session_action_menu', 'command_palette', 'slash_command', 'voice_panel'],
    slash: { tokens: ['/h.delegate'] },
    bindings: { voiceClientToolName: 'startDelegate', mcpToolName: 'subagents_delegate_start' },
    inputHints: {
      title: 'Hand off a task',
      description: 'Start one helper with a task of its own.',
      fields: [
        { path: 'crewRowId', title: 'Crew row in the attached Session', widget: 'text' },
        {
          path: 'launchProfileId',
          title: 'Preset',
          widget: 'select',
          optionsSourceId: 'sessions.spawn.profiles.available',
        },
        {
          path: 'backendTargetKeys',
          title: 'Agent',
          description: 'The Agent that does the work, one for each start. For several at once, start several, or use your own subagents.',
          widget: 'multiselect',
          optionsSourceId: 'execution.backends.enabled',
          maxSelections: 1,
        },
        {
          path: 'instructions',
          title: 'Instructions',
          description: 'The task, with everything the helper needs to know.',
          widget: 'textarea',
          required: true,
        },
        {
          path: 'permissionMode',
          title: 'Permission mode',
          description: EXECUTION_RUN_ACTION_PERMISSION_MODE_DESCRIPTION,
          widget: 'select',
          options: EXECUTION_RUN_ACTION_PERMISSION_INPUTS.map((value) => ({ value, label: value })),
        },
        {
          path: 'modelId',
          title: 'Model id',
          description: 'Optional explicit model applied to every started run. Omit to inherit the applied parent choice for an attached child; independent starts use defaults.',
          widget: 'text',
          optionsSourceId: 'agents.models.available',
        },
        {
          path: 'teamCredentialModel',
          title: 'Team credential model (json)',
          description: 'Optional exact Team credential resource/model selection from the recipient-safe Team catalog. Requires one Agent backend target.',
          widget: 'json',
          optionsSourceId: 'teams.credential_models.available',
        },
        {
          path: 'workspaceWrites',
          title: 'Workspace writes',
          widget: 'select',
          options: [{ value: 'deny', label: 'Deny' }],
        },
        {
          path: 'secretReferenceOverlay',
          title: 'Saved Secret overrides (json)',
          description: 'Optional value-free Saved Secret references for this launch only. Values are resolved by the exact daemon and the selected Profile is not changed.',
          widget: 'json',
        },
        {
          path: 'configOptions',
          title: 'Configuration',
          description: 'Optional agent config-option overrides applied to every started run, e.g. {"reasoning_effort":"high"}. Merged canonically; a conflict with sessionConfigOptionOverrides fails.',
          widget: 'json',
          optionsSourceId: 'agents.config_options.available',
        },
        {
          path: 'connectedServices',
          title: 'Connected services',
          description: 'Optional account choice for every target. Attached omission inherits the parent choice; independent starts use Account defaults. Name a service such as "openai-codex" to use its saved default, use "native" for native sign-in, or pass the value sessions.spawn.connected_services.list gives for an account. An exact connectedServicesByBackendTargetKey entry overrides it.',
          widget: 'json',
          optionsSourceId: 'sessions.spawn.connected_services.available',
        },
        {
          path: 'connectedServicesByBackendTargetKey',
          title: 'Connected services per target (json)',
          description: 'Optional account choice keyed by the exact target. Accepts the same forms as connectedServices. An omitted entry uses the blanket selection if supplied. Otherwise, attached omission inherits the parent choice; independent starts use Account defaults.',
          widget: 'textarea',
          optionsSourceId: 'sessions.spawn.connected_services.available',
        },
      ],
    },
    examples: {
      mcp: { argsExample: '{"backendTargetKeys":["agent:codex"],"instructions":"Summarize recent changes."}' },
      voice: { argsExample: '{"backendTargetKeys":["agent:codex"],"instructions":"Delegate the task."}' },
    },
	    surfaces: {
	      ui: true,
	      voice: true,
	      agent: true,
	      mcp: true,
	      cli: true,
	      rpc: false,
	      },
	    outputSchema: StrictJsonValueSchema,
	    inputSchema: DelegateStartInputSchema,
	    completion: delegateStartCompletion,
	    sessionAllowedOutcome: sessionAllowedReceipt(StrictJsonValueSchema, receipt => projectSessionAllowedRunFanout(receipt, 'delegate')),
	  } satisfies PreNormalizedActionSpec,
  {
    id: 'voice_agent.start', executionPlacement: 'session', approval: {result: 'optional',flow: 'deferred'},
    approvalScope: { subjectKinds: ['machine'], machineRuntimeDemand: true },
    approvalPresentation: { teamCredentialSources: selectTeamCredentialSourcesForApproval },
    machineRuntimeDemandForInput: resolveExecutionRunMachineRuntimeDemand,
    title: 'Start voice agent run',
    sideEffectClass: 'external', changesAccount: startChangesAccount,
    safety: 'safe',
    placements: ['voice_panel'],
    slash: { tokens: ['/h.voice'] },
    bindings: { voiceClientToolName: 'startVoiceAgentRun', mcpToolName: 'voice_agent_start' },
    inputHints: {
      title: 'Start a voice agent run',
      description: 'Start a voice agent execution run (typically used by the voice control plane).',
      fields: [
        {
          path: 'backendTargetKeys',
          title: 'Agents',
          description: 'Select Agent backend targets for the Happier-managed voice agent run; this is not parallelism capacity.',
          widget: 'multiselect',
          required: true,
          optionsSourceId: 'execution.backends.enabled',
          maxSelections: 1,
        },
        {
          path: 'instructions',
          title: 'Instructions',
          description: 'Initial instructions for the voice agent run.',
          widget: 'textarea',
          required: true,
        },
        {
          path: 'workspaceWrites',
          title: 'Workspace writes',
          widget: 'select',
          options: [{ value: 'deny', label: 'Deny' }],
        },
        {
          path: 'connectedServices',
          title: 'Connected services',
          description: 'Optional blanket connected-services selection for every target. An exact connectedServicesByBackendTargetKey entry overrides it.',
          widget: 'json',
          optionsSourceId: 'sessions.spawn.connected_services.available',
        },
        {
          path: 'connectedServicesByBackendTargetKey',
          title: 'Connected services per target (json)',
          description: 'Optional per-target override using the exact selected backend target key.',
          widget: 'json',
          optionsSourceId: 'sessions.spawn.connected_services.available',
        },
      ],
    },
    examples: {
      voice: { argsExample: '{"backendTargetKeys":["agent:codex"],"instructions":"Start the voice assistant for this workspace."}' },
    },
    surfaces: {
      ui: true,
      voice: true,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
      },
    outputSchema: StrictJsonValueSchema,
    inputSchema: VoiceAgentStartInputSchema,
  } satisfies PreNormalizedActionSpec,
  {
    id: SESSION_SUBAGENTS_LIST_ACTION_ID, executionPlacement: 'session', approval: {result: 'required'},
    title: 'List Session subagents',
    description: 'List published child activity and children from one parent Session transcript page. Pass nextBeforeSeq as beforeSeq to find older children.',
    safety: 'safe',
    placements: [],
    bindings: {
      mcpToolName: 'sessions_subagents_list',
      rpcMethod: RPC_METHODS.SESSIONS_SUBAGENTS_LIST,
    },
    sideEffectClass: 'read',
    contextualDefaults: { sessionId: 'current_session' },
    sessionTarget: { field: 'sessionId', cardinality: 'one' },
    surfaces: {
      ui: false,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: true,
    },
    outputSchema: SubagentListOutputSchema,
    inputSchema: SubagentListInputSchema,
    inputHints: {
      title: 'List session subagents',
      description: 'Each row includes the operand for reading that child.',
      fields: [
        { path: 'sessionId', title: 'Parent session id', widget: 'text' },
        { path: 'beforeSeq', title: 'Earlier transcript cursor', widget: 'text' },
      ],
    },
  } satisfies PreNormalizedActionSpec,
  {
    id: SESSION_SUBAGENTS_GET_ACTION_ID, returnsContent: 'none', executionPlacement: 'session', approval: {result: 'required'},
    title: 'Get Session subagent',
    description: 'Read one Session child using the operand returned by list, even when the child has no Session id. Use the returned sidechain id and cursor to read earlier messages through the Session transcript Action.',
    safety: 'safe',
    placements: [],
    bindings: {
      mcpToolName: 'sessions_subagents_get',
      rpcMethod: RPC_METHODS.SESSIONS_SUBAGENTS_GET,
    },
    sideEffectClass: 'read',
    contextualDefaults: { sessionId: 'current_session' },
    sessionTarget: { field: 'sessionId', cardinality: 'one' },
    surfaces: {
      ui: false,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: true,
    },
    outputSchema: SubagentGetOutputSchema,
    inputSchema: SubagentGetInputSchema,
    inputHints: {
      description: 'See the selected Session subagent’s state and details.',
      title: 'Get session subagent',
      fields: [
        { path: 'sessionId', title: 'Parent session id', widget: 'text', required: true },
        { path: 'entryId', title: 'Roster entry id', widget: 'text', required: true },
        { path: 'toolId', title: 'Child tool id', widget: 'text', required: true },
        { path: 'beforeSeq', title: 'Roster cursor', widget: 'text' },
      ],
    },
  } satisfies PreNormalizedActionSpec,
  {
    id: SESSION_SUBAGENTS_CONTROL_ACTION_ID,
    executionPlacement: 'session',
    approval: { result: 'none' },
    machineRuntimeDemandForInput: resolveSessionDriveMachineRuntimeDemandV1,
    originalExecution: { daemonIngressSurfaces: [] },
    title: 'Control a Session subagent',
    description: 'Stop or steer an active native child using its tool id from the parent Session. Available commands depend on the Agent.',
    inputHints: { description: 'Apply the selected control to a subagent in this Session.', fields: [], },
    safety: 'safe',
    sideEffectClass: 'write', changesAccount: false,
    placements: [],
    sessionTarget: { field: 'sessionId', cardinality: 'one' },
    bindings: {
      mcpToolName: 'sessions_subagents_control',
      rpcMethod: SESSION_RPC_METHODS.SESSION_NATIVE_SUBAGENT_CONTROL,
    },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: true },
    inputSchema: SubagentControlInputSchema,
    outputSchema: NativeSubagentControlResultV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'sessions.subagents.watch', returnsContent: 'none', executionPlacement: 'session', approval: {result: 'required'},
    title: 'Watch Session subagents',
    description: 'Register the bounded host subagent watcher path and return its initial typed projection snapshot.',
    safety: 'safe',
    placements: [],
    bindings: { rpcMethod: RPC_METHODS.SESSIONS_SUBAGENTS_WATCH },
    sideEffectClass: 'read',
    surfaces: {
      ui: false,
      voice: false,
      agent: false,
      mcp: false,
      cli: false,
      rpc: true,
    },
    outputSchema: SubagentWatchSnapshotOutputSchema,
    inputSchema: SubagentWatchInputSchema,
    inputHints: {
      title: 'Watch session subagents',
      description: 'Uses the bounded host subagent watcher path and returns the initial snapshot for the RPC caller.',
      fields: [
        { path: 'parentSessionId', title: 'Parent session id', widget: 'text' },
        { path: 'id', title: 'Subagent id', widget: 'text' },
      ],
    },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'sessions.subagents.upsert', executionPlacement: 'session', approval: {result: 'optional',flow: 'deferred'},
    title: 'Record Session subagent',
    description: 'Create or replace a provider-neutral subagent projection with owner-authority enforcement.',
    safety: 'danger',
    placements: [],
    bindings: { rpcMethod: RPC_METHODS.SESSIONS_SUBAGENTS_UPSERT },
    sideEffectClass: 'write', changesAccount: false,
    surfaces: {
      ui: false,
      voice: false,
      agent: false,
      mcp: false,
      cli: false,
      rpc: true,
    },
    outputSchema: SubagentRefV1Schema,
    inputSchema: SubagentRefInputV1Schema,
    inputHints: { description: 'Add or replace the record of a helper agent working under a session, so it shows in that session\'s work.',
      title: 'Record session subagent',
      fields: [
        { path: 'id', title: 'Subagent id', widget: 'text', required: true },
        { path: 'parentSessionId', title: 'Parent session id', widget: 'text', required: true },
        { path: 'origin', title: 'Origin', widget: 'text', required: true },
        { path: 'kind', title: 'Kind', widget: 'text', required: true },
        { path: 'status', title: 'Status', widget: 'text' },
      ],
    },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'sessions.subagents.updateStatus', executionPlacement: 'session', approval: {result: 'optional',flow: 'deferred'},
    title: 'Update Session subagent status',
    description: 'Update subagent lifecycle status with owner-authority enforcement.',
    safety: 'danger',
    placements: [],
    bindings: { rpcMethod: RPC_METHODS.SESSIONS_SUBAGENTS_UPDATE_STATUS },
    sideEffectClass: 'write', changesAccount: false,
    surfaces: {
      ui: false,
      voice: false,
      agent: false,
      mcp: false,
      cli: false,
      rpc: true,
    },
    outputSchema: SubagentRefV1Schema,
    inputSchema: SubagentStatusUpdateInputSchema,
    inputHints: { description: 'Record whether a helper agent under a session is working, done or failed.',
      title: 'Update session subagent status',
      fields: [
        { path: 'id', title: 'Subagent id', widget: 'text', required: true },
        { path: 'parentSessionId', title: 'Parent session id', widget: 'text', required: true },
        { path: 'status', title: 'Status', widget: 'text', required: true },
        { path: 'completedAt', title: 'Completed at', widget: 'text' },
      ],
    },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'sessions.subagents.complete', executionPlacement: 'session', approval: {result: 'optional',flow: 'deferred'},
    title: 'Complete Session subagent',
    description: 'Mark a subagent terminal with owner-authority enforcement.',
    safety: 'danger',
    placements: [],
    bindings: { rpcMethod: RPC_METHODS.SESSIONS_SUBAGENTS_COMPLETE },
    sideEffectClass: 'write', changesAccount: false,
    surfaces: {
      ui: false,
      voice: false,
      agent: false,
      mcp: false,
      cli: false,
      rpc: true,
    },
    outputSchema: SubagentRefV1Schema,
    inputSchema: SubagentCompleteInputSchema,
    inputHints: {
      title: 'Complete session subagent',
      fields: [
        { path: 'id', title: 'Subagent id', widget: 'text', required: true },
        { path: 'parentSessionId', title: 'Parent session id', widget: 'text', required: true },
        { path: 'status', title: 'Terminal status', widget: 'text' },
        { path: 'completedAt', title: 'Completed at', widget: 'text' },
      ],
    },
  } satisfies PreNormalizedActionSpec,
] as const);
}

export const SUBAGENT_ACTION_SPECS: ReturnType<typeof createSubagentActionSpecs> = lazyActionSpecArray(createSubagentActionSpecs);

