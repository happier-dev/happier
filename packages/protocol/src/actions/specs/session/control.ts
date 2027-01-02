import { createAnswerReadSchema } from '../../../json/storedReadSchema.js';
import { SESSION_PENDING_SEND_NOW_ACTION_ID_V1 } from '../../actionIds.js';
import { lazyActionSpecArray } from '../../lazyActionSpecValue.js';
import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { SessionTargetV1Schema, withSessionTargetFanoutResultV1 } from '../../sessionTargetV1.js';
import { RestartSessionRunnerResultV1Schema } from '../../../sessions/control/sessionRunnerRestartV1.js';
import { SessionRunnerRuntimeRefreshActionInputV1Schema } from '../../../sessions/control/sessionRunnerRestartV2.js';
import { SessionPendingWithdrawInputV1Schema, SessionPendingWithdrawResultV1Schema } from '../../../sessions/control/pendingWithdrawV1.js';
import { SessionPendingMarkHandledInputV1Schema, SessionPendingDeliveryRecoveryInputV1Schema, SessionPendingDeliveryRecoveryResultV1Schema, SessionPendingSendAsNewResultV1Schema } from '../../../sessions/control/pendingDeliveryRecoveryV1.js';
import { z } from '../../../zodRuntimePolicy.js';
import { SessionPendingActionSetInputV1Schema, SessionPendingActionSetResultV1Schema, PendingResetStartSetInputV1Schema, PendingResetStartCancelInputV1Schema, PendingResetStartSetResultV1Schema, PendingResetStartCancelResultV1Schema } from '../../../sessions/pending/pendingRequestedActionV1.js';
import { SessionUsageLimitCheckNowRequestV1Schema, SessionUsageLimitConsumeResetCreditRequestV1Schema, SessionUsageLimitWaitResumeCancelRequestV1Schema, SessionUsageLimitWaitResumeEnableRequestV1Schema } from '../../../sessions/work/state/sessionWorkStateRpc.js';
import { SessionTerminalComposerClearRequestV1Schema, SessionTerminalComposerClearResultV1Schema } from '../../../sessions/control/terminalComposerClearV1.js';
import { SessionPendingInputInterruptAndRunRequestV1Schema, SessionPendingInputInterruptAndRunResultV1Schema } from '../../../sessions/control/pendingInputInterruptAndRunV1.js';
import { SESSION_RPC_METHODS } from '../../../rpc/methods.js';
import { SessionCompactResultV1Schema } from '../../../sessions/control/index.js';
import { SESSION_STOP_CLI_PROJECTION } from '../sessionCommandCli.js';
import { SESSION_READ_STATE_SET_CLI_PROJECTION } from './readStateCli.js';
import { SESSION_READ_STATE_ACTION_INPUT_SCHEMAS_V1, SESSION_READ_STATE_ACTION_OUTPUT_SCHEMAS_V1 } from '../../../sessions/readState/actions.js';
import { SESSION_READ_STATE_HTTP_PATHS_V1 } from '../../../sessions/readState/api.js';
import { StrictJsonValueSchema } from '../../../json/strictJsonValue.js';
import { readRecord } from '../../../inputs/inputRecords.js';
import { SESSION_ID_INPUT_OPTIONS_SOURCE_ID } from '../../../inputs/inputTypes.js';
import { SessionStopResultSchema } from '../../../sessions/control/commandResults.js';
import { sessionAllowedReceipt } from '../../executor/sessionAllowedOutcome.js';
import type { PreNormalizedActionSpec } from '../definition.js';
import { CODEX_RESET_LIMIT_OPTION } from '../usageResetReview.js';
import { resolveSessionDriveMachineRuntimeDemandV1 } from '../../executor/sessionScope.js';


export const SessionStopInputSchema = lazyZodSchema(() => z.strictObject({
  sessionId: SessionTargetV1Schema,
  serverId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  stopIntent: z.optional(z.enum(['explicit_stop', 'lifecycle_control'])),
}));

export const SessionTurnCancelInputSchema = lazyZodSchema(() => z.strictObject({
  sessionId: SessionTargetV1Schema,
}));

export const SessionWakeScheduleInputV1Schema = lazyZodSchema(() => {
  const reason = z.optional(z.string().check(z.trim(), z.minLength(1)));
  return z.union([
    z.strictObject({ at: z.iso.datetime({ offset: true }), reason }),
    z.strictObject({ inMinutes: z.number().check(z.positive()), reason }),
  ]);
});
export const SessionWakeCancelInputV1Schema = lazyZodSchema(() => z.strictObject({ wakeId: z.string().check(z.minLength(1)) }));
export const SessionScheduledWakeV1Schema = lazyZodSchema(() => z.strictObject({ wakeId: z.string().check(z.minLength(1)),
  scheduledAt: z.iso.datetime(), reason: z.optional(z.string().check(z.minLength(1))) }));
export type SessionScheduledWakeV1 = z.infer<typeof SessionScheduledWakeV1Schema>;

function createSessionWakeActionSpecs() {
  const common = {
    executionPlacement: 'session', agentMachineReach: 'outside', requiredAuthority: 'account_automation',
    approval: { result: 'none' }, safety: 'safe', placements: [],
    originalExecution: { daemonIngressSurfaces: [] },
    surfaces: { ui: false, cli: false, agent: true, mcp: true, rpc: false, voice: false, api: false },
  } as const;
  return [
    { ...common, id: 'session.wake.schedule', title: 'Schedule a wake', sideEffectClass: 'write', changesAccount: false,
      description: 'Wake this Session after a delay in minutes or at an absolute time. A busy Session takes the wake when it next becomes idle.',
      bindings: { mcpToolName: 'session_wake_schedule' },
      inputSchema: SessionWakeScheduleInputV1Schema, outputSchema: SessionScheduledWakeV1Schema },
    { ...common, id: 'session.wake.list', title: 'List scheduled wakes', sideEffectClass: 'read',
      description: 'List the pending wakes for this Session.', bindings: { mcpToolName: 'session_wake_list' },
      inputSchema: lazyZodSchema(() => z.strictObject({})), inputHints: { fields: [] },
      outputSchema: lazyZodSchema(() => z.strictObject({ wakes: z.array(SessionScheduledWakeV1Schema) })) },
    { ...common, id: 'session.wake.cancel', title: 'Cancel a scheduled wake', sideEffectClass: 'write', changesAccount: false,
      description: 'Cancel a pending wake by its ID.', bindings: { mcpToolName: 'session_wake_cancel' },
      inputSchema: SessionWakeCancelInputV1Schema,
      outputSchema: lazyZodSchema(() => z.strictObject({ cancelled: z.boolean() })) },
  ] as const satisfies readonly PreNormalizedActionSpec[];
}

function createSessionLifetimeControlActionSpecs() {
  return Object.freeze([
  ...createSessionWakeActionSpecs(),
  {
    id: 'session.compact', executionPlacement: 'session', approval: { result: 'none' },
    machineRuntimeDemandForInput: resolveSessionDriveMachineRuntimeDemandV1,
    sessionTarget: { field: 'sessionId', cardinality: 'one' },
    title: 'Compact conversation',
    description: "Compact a Session's conversation into a summary to free context; runs after the current turn. Use after a large, self-contained piece of work in a long conversation — not after small tasks or mid-task. `instructions` (optional; only some Agents support it): what the summary must keep.",
    safety: 'safe', sideEffectClass: 'write', changesAccount: false, placements: ['session_action_menu', 'command_palette'],
    bindings: { voiceClientToolName: 'session_compact', mcpToolName: 'session_compact', rpcMethod: SESSION_RPC_METHODS.SESSION_COMPACT },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: true },
    inputHints: { description: 'Ask the current Agent to condense the Session’s conversation history.', title: 'Compact conversation', fields: [
      { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text' },
      { path: 'instructions', title: 'What the summary must keep', widget: 'textarea' },
    ] },
    inputSchema: lazyZodSchema(() => z.strictObject({
      sessionId: z.optional(SessionTargetV1Schema),
      instructions: z.optional(z.string().check(z.trim())),
    })),
    outputSchema: SessionCompactResultV1Schema,
    cli: { commands: [{ path: ['session', 'compact'], positionals: ['sessionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.turn.cancel', executionPlacement: 'session', agentMachineReach: 'outside', allowsUnreadSettings: true, approval: {result: 'none'},
    sessionTarget: { field: 'sessionId', cardinality: 'many' },
    title: 'Stop current turn',
    description: 'Stop the Agent in a Session by canceling its current turn. The Session stays open.',
    safety: 'safe',
    sideEffectClass: 'write', changesAccount: false,
    placements: [],
    bindings: { voiceClientToolName: 'session_turn_cancel', mcpToolName: 'session_turn_cancel', rpcMethod: 'abort' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: true },
    inputHints: {
      description: 'Interrupt the Agent to cancel what it is doing now and keep the Session open.',
      title: 'Stop current turn',
      fields: [{ path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true }],
    },
    inputSchema: SessionTurnCancelInputSchema,
    outputSchema: createAnswerReadSchema(lazyZodSchema(() => withSessionTargetFanoutResultV1(z.strictObject({
      requested: z.literal(true),
      continuingHelperCount: z.optional(z.int().check(z.nonnegative())),
    })))),
    cli: { commands: [{ path: ['session', 'turn', 'cancel'], positionals: ['sessionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.runtime.refresh', executionPlacement: 'session', approval: { result: 'none' },
    requesterAccountContentDemandForInput: input => readRecord(input).connectedAccountModel !== undefined,
    // Restarting a runner drives the Session's Machine.
    machineRuntimeDemandForInput: resolveSessionDriveMachineRuntimeDemandV1,
    title: 'Refresh Session runtime',
    description: 'Refresh a stale Session runner, or explicitly restart on the current CLI for a model or reviewed Provider binding change. Binding changes require the exact previous and next security fingerprints; native background work requires human confirmation in the app. Active child work defers replacement.',
    safety: 'safe',
    sideEffectClass: 'write', changesAccount: false,
    placements: [],
    bindings: { mcpToolName: 'session_runtime_refresh' },
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    inputSchema: SessionRunnerRuntimeRefreshActionInputV1Schema,
    outputSchema: RestartSessionRunnerResultV1Schema,
    inputHints: { description: 'Check the selected Session’s current runtime again.', fields: [
      { path: 'sessionId', title: 'Session id', widget: 'text', required: true },
      { path: 'machineId', title: 'Hosting machine id', widget: 'text', required: true },
      { path: 'serverId', title: 'Home id', widget: 'text' },
      { path: 'mode', title: 'Restart mode', widget: 'select', options: [
        { value: 'if_stale', label: 'Only when stale' }, { value: 'force_current_cli', label: 'Restart on current CLI' },
      ] },
    ] },
    examples: { mcp: { argsExample: '{"sessionId":"{{sessionId}}","machineId":"{{machineId}}"}' } },
  } satisfies PreNormalizedActionSpec,
  {
    // Stop ends existing work, so it decides no Machine reach (docs/actions.md).
    id: 'session.stop', executionPlacement: 'session', agentMachineReach: 'outside', allowsUnreadSettings: true, approval: {result: 'none'},
    sessionTarget: { field: 'sessionId', cardinality: 'many' },
    titleKey: "sessionInfo.stopSession",
    title: 'Stop Session',
    description: 'Stop the specified session. Explicit Stop holds automatic wake until Resume or a new message send; lifecycle control only frees the runner.',
    safety: 'safe',
    sideEffectClass: 'write', changesAccount: false,
    placements: [],
    bindings: { voiceClientToolName: 'session_stop', mcpToolName: 'session_stop', rpcMethod: 'stop-session' },
    examples: {
      mcp: { argsExample: '{"sessionId":"{{sessionId}}"}' },
    },
    surfaces: {
      ui: true,
      voice: true,
      agent: true,
      mcp: true,
      cli: true,
      rpc: true,
      },
    inputHints: {
      description: 'Stop a running session; default explicit Stop holds it until Resume.',
      title: 'Stop a session',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
        { path: 'stopIntent', title: 'Stop intent', widget: 'select', options: [
          { value: 'explicit_stop', label: 'Hold until Resume' },
          { value: 'lifecycle_control', label: 'Free the runner; wake on next message' },
        ] },
        { path: 'serverId', title: 'Home id', widget: 'text' },
      ],
    },
    outputSchema: StrictJsonValueSchema,
    inputSchema: SessionStopInputSchema,
    sessionAllowedOutcome: sessionAllowedReceipt(SessionStopResultSchema, receipt => {
      if (!receipt.stopped) return;
      return receipt.holdRecorded === false || receipt.holdFailure ? 'partly' : 'done';
    }),
    cli: SESSION_STOP_CLI_PROJECTION,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.terminalComposer.clear', executionPlacement: 'session', approval: {result: 'required'},
    title: 'Clear terminal composer',
    description: 'Clear the pending terminal composer draft for a session runtime.',
    safety: 'danger',
    sideEffectClass: 'danger', changesAccount: false,
    placements: ['pending_messages'],
    bindings: {
      mcpToolName: 'session_terminal_composer_clear',
      rpcMethod: SESSION_RPC_METHODS.SESSION_TERMINAL_COMPOSER_CLEAR,
    },
    examples: {
      mcp: { argsExample: '{"sessionId":"{{sessionId}}"}' },
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: true,
    },
    inputHints: {
      description: 'Clear the text waiting in a session\'s terminal composer.',
      title: 'Clear terminal composer',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
        { path: 'expectedStateAtMs', title: 'Expected state timestamp', widget: 'text' },
      ],
    },
    outputSchema: SessionTerminalComposerClearResultV1Schema,
    outputFailures: [
      { discriminant: 'ok', value: false, codeField: 'errorCode' },
      { discriminant: 'ok', value: false, codeField: 'status' },
    ],
    inputSchema: SessionTerminalComposerClearRequestV1Schema,
    projectSessionConfirmation: (input, { sessionId }) => {
      const parsed = SessionTerminalComposerClearRequestV1Schema.safeParse(input);
      if (!parsed.success || parsed.data.sessionId !== sessionId) return null;
      return { sessionId,
        ...(parsed.data.expectedStateAtMs !== undefined ? { expectedStateAtMs: parsed.data.expectedStateAtMs } : {}),
      };
    },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.pendingInput.interruptAndRun', executionPlacement: 'session', approval: {result: 'required'},
    machineRuntimeDemandForInput: resolveSessionDriveMachineRuntimeDemandV1,
    titleKey: "session.pendingMessages.actions.interruptAndRunNow",
    title: 'Interrupt and run now',
    description: 'Interrupt the live provider turn so its exact native queued prompt can run now.',
    safety: 'danger',
    sideEffectClass: 'danger', changesAccount: false,
    placements: ['pending_messages'],
    bindings: {
      rpcMethod: SESSION_RPC_METHODS.SESSION_PENDING_INPUT_INTERRUPT_AND_RUN,
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: true,
    },
    inputHints: {
      description: 'Interrupt what the agent is doing so your queued message runs now.',
      title: 'Interrupt and run now',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
        { path: 'localId', title: 'Pending message local id', widget: 'text', required: true },
        { path: 'expectedStateAtMs', title: 'Expected state timestamp', widget: 'text' },
      ],
    },
    outputSchema: SessionPendingInputInterruptAndRunResultV1Schema,
    inputSchema: SessionPendingInputInterruptAndRunRequestV1Schema,
    projectSessionConfirmation: (input, { sessionId }) => {
      const parsed = SessionPendingInputInterruptAndRunRequestV1Schema.safeParse(input);
      if (!parsed.success || parsed.data.sessionId !== sessionId) return null;
      return { sessionId, localId: parsed.data.localId,
        ...(parsed.data.expectedStateAtMs !== undefined ? { expectedStateAtMs: parsed.data.expectedStateAtMs } : {}),
      };
    },
  } satisfies PreNormalizedActionSpec,
] as const);
}

export const SESSION_LIFETIME_CONTROL_ACTION_SPECS: ReturnType<typeof createSessionLifetimeControlActionSpecs> = lazyActionSpecArray(createSessionLifetimeControlActionSpecs);


const resetCreditReviewSchema = lazyZodSchema(() => z.object({ sessionId: z.string(), issueFingerprint: z.optional(z.string()),
  agentId: z.optional(z.string()), resumePromptMode: z.optional(z.enum(['standard', 'off', 'custom'])),
  spends: z.literal('one'), limit: z.literal('codex_unstated') }));
const resetCreditReview = {
  technicalInputPaths: ['issueFingerprint', 'agentId'], inputSchema: resetCreditReviewSchema, retainInputOnSettlement: true,
  projectInput: (raw: unknown) => resetCreditReviewSchema.parse({ ...SessionUsageLimitConsumeResetCreditRequestV1Schema.parse(raw),
    spends: 'one', limit: 'codex_unstated' }),
  inputHints: { fields: [
    { path: 'sessionId', title: 'Session', widget: 'text' },
    { path: 'spends', title: 'Uses', widget: 'select', options: [
      { value: 'one', label: 'One usage reset from the Codex login on that computer. It cannot be returned.',
        labelKey: 'approvals.usageReview.oneCodexLoginReset' }] },
    { path: 'limit', title: 'Limit', widget: 'select', options: [
      CODEX_RESET_LIMIT_OPTION] },
    { path: 'resumePromptMode', title: 'Continue with', widget: 'select', options: [
      { value: 'standard', label: 'Standard' }, { value: 'off', label: 'Off' }, { value: 'custom', label: 'Custom' }] },
    { path: 'issueFingerprint', title: 'Usage limit', widget: 'text' },
    { path: 'agentId', title: 'Agent', widget: 'text' },
  ] },
} satisfies NonNullable<PreNormalizedActionSpec['approvalPresentation']>;
function createSessionRecoveryActionSpecs() {
  return Object.freeze([
  {
    id: 'session.read_state.set', approval: {result: 'none'},
    title: 'Mark a Session read',
    description: 'Set the caller\u2019s own private read position in a session. Does not resolve approvals, mentions or human attention.',
    safety: 'safe',
    executionPlacement: 'account',
    placements: [],
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    bindings: { mcpToolName: 'session_read_state_set', voiceClientToolName: 'session_read_state_set' },
    sideEffectClass: 'write', changesAccount: true,
    inputHints: {
      description: 'Move your private read position in this Session while keeping approvals and mentions pending.',
      title: 'Mark a session read',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'select', required: true,
          optionsSourceId: SESSION_ID_INPUT_OPTIONS_SOURCE_ID, allowCustomValue: true },
        { path: 'state', title: 'Read state', widget: 'text', required: true },
      ],
    },
    outputSchema: SESSION_READ_STATE_ACTION_OUTPUT_SCHEMAS_V1['session.read_state.set'],
    inputSchema: SESSION_READ_STATE_ACTION_INPUT_SCHEMAS_V1['session.read_state.set'],
    cli: SESSION_READ_STATE_SET_CLI_PROJECTION,
    serverTransport: { method: 'POST', path: SESSION_READ_STATE_HTTP_PATHS_V1.set },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.usageLimit.waitResume.enable', executionPlacement: 'session', approval: {result: 'none',flow: 'deferred'},
    originalExecution: { daemonIngressSurfaces: ['cli', 'ui'], machineAdmission: 'requester_own_work' },
    // Usage-limit recovery resumes the Session's work on its Machine.
    machineRuntimeDemandForInput: resolveSessionDriveMachineRuntimeDemandV1,
    sideEffectClass: 'write', changesAccount: false,
    title: 'Enable usage-limit wait resume',
    description: 'Arm a durable intent to continue a session when a provider usage limit is lifted.',
    safety: 'safe',
    placements: [],
    bindings: { mcpToolName: 'session_usage_limit_wait_resume_enable' },
    examples: {
      mcp: { argsExample: '{"sessionId":"{{sessionId}}"}' },
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    inputHints: {
      description: 'Continue a session automatically once your usage limit lifts.',
      title: 'Enable usage-limit wait resume',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
        { path: 'issueFingerprint', title: 'Issue fingerprint', widget: 'text' },
        {
          path: 'resumePromptMode',
          title: 'Resume prompt mode',
          widget: 'select',
          options: [
            { value: 'standard', label: 'Standard' },
            { value: 'off', label: 'Off' },
            { value: 'custom', label: 'Custom' },
          ],
        },
      ],
    },
    outputSchema: StrictJsonValueSchema,
    inputSchema: SessionUsageLimitWaitResumeEnableRequestV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.usageLimit.waitResume.cancel', executionPlacement: 'session', agentMachineReach: 'outside', approval: {result: 'none',flow: 'deferred'},
    originalExecution: { daemonIngressSurfaces: ['cli', 'ui'], machineAdmission: 'requester_own_work' },
    sideEffectClass: 'write', changesAccount: false,
    title: 'Cancel usage-limit wait resume',
    description: 'Cancel the active usage-limit wait/resume intent for a session.',
    safety: 'safe',
    placements: [],
    bindings: { mcpToolName: 'session_usage_limit_wait_resume_cancel' },
    examples: {
      mcp: {
        argsExample: '{"sessionId":"{{sessionId}}","issueFingerprint":"usage-limit:provider:turn:1:no-reset","armedAtMs":1000,"runtimeAuthRecoveryAttemptId":"runtime-auth-attempt-1"}',
      },
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    inputHints: {
      description: 'Stop waiting to continue a session after a usage limit.',
      title: 'Cancel usage-limit wait resume',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
        { path: 'issueFingerprint', title: 'Issue fingerprint', widget: 'text' },
        { path: 'armedAtMs', title: 'Armed at (ms)', widget: 'number' },
        { path: 'runtimeAuthRecoveryAttemptId', title: 'Runtime auth recovery attempt id', widget: 'text' },
      ],
    },
    outputSchema: StrictJsonValueSchema,
    inputSchema: SessionUsageLimitWaitResumeCancelRequestV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.usageLimit.checkNow', executionPlacement: 'session', approval: {result: 'required'},
    approvalPolicy: { agentDefaultForInput: input => readRecord(input).operation === 'switch_account_now' && 'authority' },
    originalExecution: { daemonIngressSurfaces: ['cli', 'ui'], machineAdmission: 'requester_own_work' },
    machineRuntimeDemandForInput: resolveSessionDriveMachineRuntimeDemandV1,
    sideEffectClass: 'write',
    // A check changes nothing. A switch moves the pool of the Session's own Account.
    changesAccount: input => SessionUsageLimitCheckNowRequestV1Schema.safeParse(input).data?.operation === 'switch_account_now',
    title: 'Check usage-limit recovery now',
    description: 'Ask the session runtime to perform a safe provider-owned usage-limit recovery check.',
    safety: 'safe',
    placements: [],
    bindings: { mcpToolName: 'session_usage_limit_check_now' },
    examples: {
      mcp: { argsExample: '{"sessionId":"{{sessionId}}"}' },
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    inputHints: {
      description: 'Check now whether a session\'s usage limit has lifted.',
      title: 'Check usage-limit recovery now',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
        {
          path: 'provider',
          title: 'Provider',
          description: 'Optional provider id for provider-scoped recovery controls.',
          widget: 'text',
        },
        {
          path: 'operation',
          title: 'Operation',
          widget: 'select',
          options: [
            { value: 'check_now', label: 'Check now' },
            { value: 'switch_account_now', label: 'Switch account now' },
          ],
        },
        {
          path: 'resumePromptMode',
          title: 'Resume prompt mode',
          widget: 'select',
          options: [
            { value: 'standard', label: 'Standard' },
            { value: 'off', label: 'Off' },
            { value: 'custom', label: 'Custom' },
          ],
        },
      ],
    },
    outputSchema: StrictJsonValueSchema,
    inputSchema: SessionUsageLimitCheckNowRequestV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.usageLimit.consumeResetCredit', executionPlacement: 'session', approval: {result: 'required'},
    machineRuntimeDemandForInput: resolveSessionDriveMachineRuntimeDemandV1,
    originalExecution: { machineAdmission: 'custodian_only' },
    approvalPolicy: { uiConfirmation: 'policy', deciderRequirementForInput: () => 'person' },
    irreversible: true,
    sideEffectClass: 'external', changesAccount: true,
    title: 'Apply usage-limit reset credit',
    description: 'Ask the Machine custodian to approve spending a reset credit from their native Codex login for this session.',
    safety: 'danger',
    placements: [],
    bindings: { mcpToolName: 'session_usage_limit_consume_reset_credit' },
    examples: {
      mcp: { argsExample: '{"sessionId":"{{sessionId}}","issueFingerprint":"usage-limit:codex:turn-1:1000:5000"}' },
    },
    surfaces: {
      ui: true,
      voice: false,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    inputHints: {
      description: 'With the Machine custodian’s approval, spend a reset credit from their native Codex login.',
      title: 'Apply reset credit',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
        { path: 'issueFingerprint', title: 'Issue fingerprint', widget: 'text', required: true,
          description: 'Use the current Session usage-limit recovery issue fingerprint.' },
        {
          path: 'provider',
          title: 'Provider',
          description: 'Optional provider id for provider-scoped recovery controls.',
          widget: 'text',
        },
        {
          path: 'resumePromptMode',
          title: 'Resume prompt mode',
          widget: 'select',
          options: [
            { value: 'standard', label: 'Standard' },
            { value: 'off', label: 'Off' },
            { value: 'custom', label: 'Custom' },
          ],
        },
      ],
    },
    approvalPresentation: resetCreditReview,
    outputSchema: StrictJsonValueSchema,
    inputSchema: SessionUsageLimitConsumeResetCreditRequestV1Schema,
  } satisfies PreNormalizedActionSpec,
] as const);
}

export const SESSION_RECOVERY_ACTION_SPECS: ReturnType<typeof createSessionRecoveryActionSpecs> = lazyActionSpecArray(createSessionRecoveryActionSpecs);


export const SessionPendingSendNowInputSchema = lazyZodSchema(() => z.extend(SessionPendingDeliveryRecoveryInputV1Schema, {
  deliveryIntent: z.enum(['steer_now', 'interrupt_and_send', 'deliver_and_resume']),
}));
export const SessionPendingSendNowResultSchema = lazyZodSchema(() => z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('retry_scheduled') }),
  z.strictObject({ type: z.literal('committed'), persistence: z.enum(['provider_direct', 'transcript_committed']),
    providerAcceptancePending: z.optional(z.boolean()) }),
]));

function createSessionPendingActionSpecs() {
  return Object.freeze([
  {
    id: SESSION_PENDING_SEND_NOW_ACTION_ID_V1, approval: { result: 'required' }, title: 'Send queued message now',
    description: 'Send or steer the exact retained Pending input without replacing its identity or content. Deliver and resume wakes a stopped Session for that held message. Direct provider acceptance retains the existing legacy cleanup behavior.',
    safety: 'danger', sideEffectClass: 'danger', executionPlacement: 'client',
    approvalPolicy: { uiConfirmation: 'direct' }, placements: ['pending_messages'],
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    bindings: { mcpToolName: 'session_pending_send_now' },
    cli: { acceptsServerId: true, commands: [{ path: ['session', 'pending', 'send-now'], visibility: 'canonical' }] },
    inputSchema: SessionPendingSendNowInputSchema, outputSchema: SessionPendingSendNowResultSchema,
    inputHints: { description: 'Try sending the selected queued message immediately.', fields: [{ path: 'sessionId', title: 'Session id', widget: 'text', required: true },
      { path: 'localId', title: 'Pending message id', widget: 'text', required: true },
      { path: 'deliveryIntent', title: 'Delivery intent', widget: 'select', required: true, options: [
        { value: 'steer_now', label: 'Steer' }, { value: 'interrupt_and_send', label: 'Send now' },
        { value: 'deliver_and_resume', label: 'Deliver and resume' }] }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.pending.requeue', approval: { result: 'required' }, title: 'Requeue discarded message',
    description: 'Restore the exact discarded Pending identity through the Pending custody owner, without creating another input.',
    safety: 'danger', sideEffectClass: 'danger', changesAccount: false, executionPlacement: 'account',
    approvalPolicy: { uiConfirmation: 'direct', rpcConfirmation: true }, placements: ['pending_messages'],
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: true },
    bindings: { mcpToolName: 'session_pending_requeue', rpcMethod: 'session.pending.requeue' },
    serverTransport: { method: 'POST', path: '/v2/sessions/:sessionId/pending/:localId/restore' },
    cli: { acceptsServerId: true, commands: [{ path: ['session', 'pending', 'requeue'], visibility: 'canonical' }] },
    inputSchema: SessionPendingDeliveryRecoveryInputV1Schema, outputSchema: SessionPendingDeliveryRecoveryResultV1Schema,
    inputHints: { description: 'Return a discarded message to the selected Session’s queue.', fields: [{ path: 'sessionId', title: 'Session id', widget: 'text', required: true },
      { path: 'localId', title: 'Pending message id', widget: 'text', required: true }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.pending.action.set', approval: { result: 'required' }, title: 'Update queued message action',
    description: 'Change the requested action or explicitly resume the exact queued input through its existing pending owner.',
    safety: 'danger', sideEffectClass: 'danger', changesAccount: false, executionPlacement: 'account',
    approvalPolicy: { uiConfirmation: 'direct', rpcConfirmation: true }, placements: ['pending_messages'],
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: true },
    bindings: { mcpToolName: 'session_pending_action_set', voiceClientToolName: 'session_pending_action_set', rpcMethod: 'session.pending.action.set' },
    serverTransport: { method: 'PATCH', path: '/v2/sessions/:sessionId/pending/:localId/action' },
    cli: { acceptsServerId: true, commands: [{ path: ['session', 'pending', 'action', 'set'], visibility: 'canonical' }] },
    inputHints: { description: 'Update this pending input; explicitly request resume when it becomes available.', fields: [
      { path: 'sessionId', title: 'Session id', widget: 'text', required: true },
      { path: 'localId', title: 'Pending message id', widget: 'text', required: true },
      { path: 'requestedAction', title: 'Requested action', widget: 'json', required: true },
      { path: 'resumeWhenAvailable', title: 'Resume when available', widget: 'boolean' }] },
    inputSchema: SessionPendingActionSetInputV1Schema, outputSchema: SessionPendingActionSetResultV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.pending.markHandled', approval: { result: 'required' }, approvalPresentation: { technicalInputPaths: ['localId'] }, title: 'Mark pending delivery handled',
    sessionAllowedOutcome: false,
    description: 'Resolve historical uncertain input you have confirmed was handled, without sending it again.',
    safety: 'danger', sideEffectClass: 'danger', changesAccount: false, executionPlacement: 'account',
    approvalPolicy: { uiConfirmation: 'policy', rpcConfirmation: true }, placements: ['pending_messages'],
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: true },
    bindings: { mcpToolName: 'session_pending_mark_handled', rpcMethod: 'session.pending.markHandled' },
    serverTransport: { method: 'POST', path: '/v2/sessions/:sessionId/pending/:localId/delivery/handled' },
    cli: { acceptsServerId: true, commands: [{ path: ['session', 'pending', 'mark-handled'], visibility: 'canonical' }] },
    inputHints: { description: 'Confirm this exact pending input has already been handled.', fields: [
      { path: 'sessionId', title: 'Session id', widget: 'text', required: true },
      { path: 'localId', title: 'Pending message id', widget: 'text', required: true }] },
    inputSchema: SessionPendingMarkHandledInputV1Schema, outputSchema: SessionPendingDeliveryRecoveryResultV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.pending.dismiss', approval: { result: 'required' }, approvalPresentation: { technicalInputPaths: ['localId'] }, title: 'Dismiss uncertain pending delivery',
    sessionAllowedOutcome: false,
    description: 'Set aside a pending message that may not have been delivered, without sending it again.',
    safety: 'danger', sideEffectClass: 'danger', changesAccount: false, executionPlacement: 'account',
    approvalPolicy: { uiConfirmation: 'policy', rpcConfirmation: true }, placements: ['pending_messages'],
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: true },
    bindings: { mcpToolName: 'session_pending_dismiss', rpcMethod: 'session.pending.dismiss' },
    serverTransport: { method: 'POST', path: '/v2/sessions/:sessionId/pending/:localId/delivery/dismiss' },
    cli: { acceptsServerId: true, commands: [{ path: ['session', 'pending', 'dismiss'], visibility: 'canonical' }] },
    inputHints: { description: 'Set aside a message that may not have been delivered, keeping a record of it.', fields: [
      { path: 'sessionId', title: 'Session id', widget: 'text', required: true },
      { path: 'localId', title: 'Pending message id', widget: 'text', required: true }] },
    inputSchema: SessionPendingDeliveryRecoveryInputV1Schema, outputSchema: SessionPendingDeliveryRecoveryResultV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.pending.sendAsNew', approval: { result: 'required' }, approvalPresentation: { technicalInputPaths: ['localId'] }, title: 'Send pending delivery as new',
    irreversible: true,
    description: 'Replace the exact uncertain input with a new server-owned Pending identity; the agent may have seen the original.',
    safety: 'danger', sideEffectClass: 'danger', changesAccount: false, executionPlacement: 'account',
    approvalPolicy: { rpcConfirmation: true }, placements: ['pending_messages'],
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: true },
    bindings: { mcpToolName: 'session_pending_send_as_new', rpcMethod: 'session.pending.sendAsNew' },
    serverTransport: { method: 'POST', path: '/v2/sessions/:sessionId/pending/:localId/delivery/send-as-new' },
    cli: { acceptsServerId: true, commands: [{ path: ['session', 'pending', 'send-as-new'], visibility: 'canonical' }] },
    inputHints: { description: 'Send uncertain input again under a new Pending identity.', fields: [
      { path: 'sessionId', title: 'Session id', widget: 'text', required: true },
      { path: 'localId', title: 'Pending message id', widget: 'text', required: true }] },
    inputSchema: SessionPendingDeliveryRecoveryInputV1Schema, outputSchema: SessionPendingSendAsNewResultV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.pending.withdraw', approval: {result: 'required'}, title: 'Withdraw queued message',
    description: 'Withdraw a pending message or cancel a queued Ask using its target Session and original input id. Pending delivery decides whether the input was removed, already delivered, or uncertain.',
    safety: 'danger', sideEffectClass: 'danger', changesAccount: false, executionPlacement: 'account',
    placements: ['pending_messages'],
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: true },
    bindings: { mcpToolName: 'session_pending_withdraw', rpcMethod: 'session.pending.withdraw' },
    serverTransport: { method: 'POST', path: '/v2/sessions/:sessionId/pending/:localId/withdraw' },
    cli: { acceptsServerId: true, commands: [{ path: ['session', 'pending', 'withdraw'], visibility: 'canonical' }] },
    inputHints: { description: 'Take back a queued message before the agent receives it.', fields: [{ path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
      { path: 'localId', title: 'Pending message id', widget: 'text', required: true }] },
    inputSchema: SessionPendingWithdrawInputV1Schema, outputSchema: SessionPendingWithdrawResultV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.pending.resetStart.set', originalExecution: { accountRoot: 'allowed', nativePurpose: 'pending_reset_start' }, approval: {result: 'required'}, title: 'Start queued work after quota reset',
    requesterAccountContentDemandForInput: () => true,
    description: 'Hold an existing Pending message against an exact accepted quota witness. Only its admitted machine may release it after the same qualified reset.',
    safety: 'danger', sideEffectClass: 'danger', changesAccount: false, executionPlacement: 'account',
    placements: ['pending_messages'],
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    bindings: { mcpToolName: 'session_pending_reset_start_set' },
    cli: { acceptsServerId: true, commands: [] },
    inputHints: { description: 'Hold a queued message until your usage limit resets, then send it.', fields: [{ path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
      { path: 'localId', title: 'Pending message id', widget: 'text', required: true },
      { path: 'reset', title: 'Accepted reset witness', widget: 'json', required: true }] },
    inputSchema: PendingResetStartSetInputV1Schema, outputSchema: PendingResetStartSetResultV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.pending.resetStart.cancel', originalExecution: { accountRoot: 'allowed', nativePurpose: 'pending_reset_start' }, approval: {result: 'required'}, title: 'Cancel reset-bound queued work',
    irreversible: true,
    description: 'Withdraw the exact Pending message through its existing custody owner; already delivered or uncertain input cannot be reported as cancelled.',
    safety: 'danger', sideEffectClass: 'danger', changesAccount: false, executionPlacement: 'account',
    placements: ['pending_messages'],
    surfaces: { ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false },
    bindings: { mcpToolName: 'session_pending_reset_start_cancel' },
    cli: { acceptsServerId: true, commands: [] },
    inputHints: { description: 'Stop holding a queued message for a usage-limit reset.', fields: [{ path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text', required: true },
      { path: 'localId', title: 'Pending message id', widget: 'text', required: true }] },
    inputSchema: PendingResetStartCancelInputV1Schema, outputSchema: PendingResetStartCancelResultV1Schema,
  } satisfies PreNormalizedActionSpec,
] as const);
}

export const SESSION_PENDING_ACTION_SPECS: ReturnType<typeof createSessionPendingActionSpecs> = lazyActionSpecArray(createSessionPendingActionSpecs);

