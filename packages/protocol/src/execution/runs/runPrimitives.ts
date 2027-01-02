import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { NativePermissionChoicesV1Schema } from '../../sessions/permissions/nativeChoicesV1.js';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '../../actions/actionIds.js';
import type { AgentExecutionTargetV1 } from '../../agents/executionTargetV1.js';
import { parseBackendTargetKeyV2, readBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { normalizeConnectedServiceSelectionInput } from '../../connect/normalizeConnectedServiceSelectionInput.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { computeSha256HexDigest } from '../../crypto/canonicalDigest.js';
import { bytesToHex, randomBytes } from '@noble/hashes/utils.js';
import { ExternalActionRequesterInvocationBaseV1Schema as ExternalActionRequesterInvocationV1Schema } from '../../sessions/creation/externalActionRequesterInvocationBaseV1.js';

/** Default identity shared by initial input publication and retained transcript reads. */
export function resolveExecutionRunInitialInputLocalId(runId: string, localInputId?: string): string {
  return localInputId ?? `execution-run-initial:${runId}`;
}

const MADE_RUN_MESSAGE_ID_PREFIX = 'execution-run-message:';

/** For a sender that gave no input ID: the same request arriving twice then carries the same ID. */
export function createExecutionRunMessageInputId(): string {
  return `${MADE_RUN_MESSAGE_ID_PREFIX}${bytesToHex(randomBytes(16))}`;
}

/** Nobody waits for the result of exactly this input, so it may join a turn that is already running. */
export function isMadeExecutionRunMessageInputId(localInputId: string): boolean {
  return localInputId.startsWith(MADE_RUN_MESSAGE_ID_PREFIX);
}

export function deriveExecutionRunIdFromActionRequestId(actionRequestId: string, fanoutIndex?: number): string {
  const requestId = actionRequestId.trim();
  const place = fanoutIndex ? `${requestId}:${fanoutIndex}` : requestId;
  return `run_request_${computeSha256HexDigest(place)}`;
}

/** What a Run or Workflow step reported using. A missing member was not reported. */
export const ExecutionRunUsageV1Schema = lazyZodSchema(() => z.strictObject({
  inputTokens: z.optional(z.number().check(z.int(), z.nonnegative())),
  outputTokens: z.optional(z.number().check(z.int(), z.nonnegative())),
  costUsd: z.optional(z.number().check(z.nonnegative())),
}));
export type ExecutionRunUsageV1 = z.infer<typeof ExecutionRunUsageV1Schema>;

/** Display-only proof of supported instruction delivery; Home is the portable identity. */
export const ExecutionRunPreparedInstructionsForSchema = lazyZodSchema(() => z.strictObject({
  serverId: z.string().check(z.minLength(1)),
  sessionId: z.string().check(z.minLength(1)),
}));

export const ExecutionRunPermissionRequestIdentitySchema = lazyZodSchema(() => z.strictObject({
  requestId: z.string().check(z.minLength(1)), createdAt: z.number().check(z.int(), z.nonnegative()),
  nativeChoices: z.optional(z.nullable(NativePermissionChoicesV1Schema)),
}));

/** The same request where the Home reads it in clear: which and since when. What it offers can name commands and files. */
export function projectExecutionRunPermissionRequestWitness({ requestId, createdAt }: Readonly<{ requestId: string; createdAt: number }>) {
  return { requestId, createdAt };
}
export const ExecutionRunPermissionRequestWitnessSchema = lazyZodSchema(() => z.pipe(
  ExecutionRunPermissionRequestIdentitySchema, z.transform(projectExecutionRunPermissionRequestWitness)));

export const ExecutionRunIntentSchema = lazyZodSchema(() => z.enum([
  'review',
  'plan',
  'delegate',
  'agent',
  'task',
  'voice_agent',
  'side_question',
  'memory_hints',
  'scm_commit_message',
  'scm_diff_summary',
]));
export type ExecutionRunIntent = z.infer<typeof ExecutionRunIntentSchema>;

/** This start asks for the Agent's own default and names no account, so the person's default account for that Agent is needed. */
export function startsRunOnAgentDefaultAccountV1(actionId: string, input: unknown): boolean {
  const start = readRecord(input);
  return actionId === EXECUTION_RUN_START_ACTION_ID_V1 && start.connectedServices === undefined
    && (start.childSelection === 'agentDefault' || start.modelSelection === null);
}

/** The same account selection whether the requester supplied shorthand or an admitted Run start. */
export function readRunConnectedServiceSelectionV1(input: unknown) {
  const { connectedServices, connectedServicesDefaultServiceIds } = readRecord(input);
  const choice = normalizeConnectedServiceSelectionInput(connectedServices);
  if (!choice.ok) return choice;
  const named = choice.bindings !== null && Array.isArray(connectedServicesDefaultServiceIds)
    ? connectedServicesDefaultServiceIds.filter((id): id is string => typeof id === 'string') : [];
  const defaultServiceIds = [...new Set([...choice.defaultServiceIds, ...named])]
    .filter(id => !Object.hasOwn(choice.bindings?.bindingsByServiceId ?? {}, id));
  return { ...choice, defaultServiceIds };
}

/** The Agent one background Run starts, in the form Agents are chosen in. */
export function readBackgroundRunAgentTargetV1(input: unknown): Readonly<{ key: string; target: AgentExecutionTargetV1 }> | null {
  const { runnerAgentTarget, backendTarget } = readRecord(input);
  const key = readBackendTargetKeyV2(runnerAgentTarget ?? backendTarget);
  const target = key ? parseBackendTargetKeyV2(key) : null;
  return key && target?.kind === 'agent' ? { key, target } : null;
}

export function isAttachedExecutionRunStartV1(actionId: string, input: unknown): boolean {
  return actionId === EXECUTION_RUN_START_ACTION_ID_V1 && typeof readRecord(input).sessionId === 'string';
}

/**
 * This start inside a Session uses something from the person's Account: an account it names, their default one, or an
 * Agent they set up themselves, a Preset they selected, or a Saved Secret they picked.
 */
export function startsSessionRunOnPersonsAccountV1(actionId: string, input: unknown): boolean {
  const start = readRecord(input);
  const accounts = readRunConnectedServiceSelectionV1(start);
  return isAttachedExecutionRunStartV1(actionId, start)
    && (typeof start.launchProfileId === 'string'
      || Object.keys(readRecord(readRecord(start.secretReferenceOverlay).bindings)).length > 0
      || startsRunOnAgentDefaultAccountV1(actionId, input) || readBackgroundRunAgentTargetV1(input)?.target.definitionId !== undefined
      || (accounts.ok && (accounts.defaultServiceIds.length > 0
        || Object.values(accounts.bindings?.bindingsByServiceId ?? {}).some(binding => binding.source === 'connected'))));
}

const SIDE_QUESTION_TRANSCRIPT_CALL_ID_PREFIX = 'subagent_run_side_question_';

export function formatExecutionRunTranscriptCallId(intent: ExecutionRunIntent, nonce: string): string {
  return (intent === 'side_question' ? SIDE_QUESTION_TRANSCRIPT_CALL_ID_PREFIX : 'subagent_run_') + nonce;
}

/** Unmarked sidechains still need their kind when projected from stored transcript rows. */
export function isSideQuestionTranscriptCallId(callId: string): boolean {
  return callId.startsWith(SIDE_QUESTION_TRANSCRIPT_CALL_ID_PREFIX);
}

/** Display facts on existing sidechain rows. These carry no authorization authority. */
export const SIDE_QUESTION_TRANSCRIPT_META_KEY = 'happierSideQuestionV1';
export const SideQuestionTranscriptRefV1Schema = lazyZodSchema(() => z.strictObject({
  runId: z.string().check(z.minLength(1)),
  askerAccountId: z.string().check(z.minLength(1)),
  startedAtMs: z.number().check(z.int(), z.nonnegative()),
  question: z.string(),
}));
export type SideQuestionTranscriptRefV1 = z.infer<typeof SideQuestionTranscriptRefV1Schema>;

export const ExecutionRunRetentionPolicySchema = lazyZodSchema(() => z.enum(['ephemeral', 'resumable']));
export type ExecutionRunRetentionPolicy = z.infer<typeof ExecutionRunRetentionPolicySchema>;

export const ExecutionRunClassSchema = lazyZodSchema(() => z.enum(['bounded', 'long_lived']));
export type ExecutionRunClass = z.infer<typeof ExecutionRunClassSchema>;

export const ExecutionRunIoModeSchema = lazyZodSchema(() => z.enum(['request_response', 'streaming']));
export type ExecutionRunIoMode = z.infer<typeof ExecutionRunIoModeSchema>;

/** The 0.2 wire value remains the default for callers that omit delivery. */
export const DEFAULT_EXECUTION_RUN_SEND_DELIVERY = 'steer_if_supported';
export const ExecutionRunSendDeliverySchema = lazyZodSchema(() => z.enum(['prompt', 'steer', DEFAULT_EXECUTION_RUN_SEND_DELIVERY, 'interrupt']));

// Canonical, stable error code vocabulary for RPC `errorCode` and MCP `error.code`.
// Keep this pinned and deterministic; clients should branch on these strings.
export const ExecutionRunTransportErrorCodeSchema = lazyZodSchema(() => z.enum([
  'execution_run_not_allowed',
  'execution_run_input_required',
  'execution_run_not_found',
  'execution_run_action_not_supported',
  'execution_run_invalid_action_input',
  'execution_run_stream_not_found',
  'execution_run_busy',
  'execution_run_send_outcome_unknown',
  'execution_run_failed',
  'execution_run_budget_exceeded',
  'execution_run_output_limit_exceeded',
  'execution_run_protocol_unsupported',
  'execution_run_target_not_selected',
  'execution_run_target_unavailable',
  'execution_run_child_choice_required',
  'execution_run_child_default_unavailable',
  'execution_run_parent_selection_unavailable',
  'execution_run_start_ambiguous',
  'execution_run_scope_mismatch',
  'execution_run_connected_service_generation_refresh_required',
  'permission_denied',
]));
export type ExecutionRunTransportErrorCode = z.infer<typeof ExecutionRunTransportErrorCodeSchema>;

/** What an Agent or Voice does next about a refusal whose code alone doesn't say it. */
export function describeExecutionRunTransportNextStep(code: string): string | undefined {
  return code === 'execution_run_target_not_selected'
    ? 'No Session on a Machine is chosen. Name the Session: pass its sessionId from listSessions.' : undefined;
}

/** Session prompt identity preserves the Run and the controller occurrence that owns the answer. */
export function buildRunScopedExecutionPermissionRequestId(params: Readonly<{
  runId: string;
  controllerOccurrenceId: string;
  providerRequestId: string;
}>): string {
  const runId = String(params.runId ?? '').trim();
  const controllerOccurrenceId = String(params.controllerOccurrenceId ?? '').trim();
  if (!runId || !controllerOccurrenceId) {
    throw new Error('Execution-run permission request identity requires run and controller occurrence ids');
  }
  return `execution-run:${encodeURIComponent(runId)}:${encodeURIComponent(controllerOccurrenceId)}:${encodeURIComponent(params.providerRequestId)}`;
}

export function readRunScopedExecutionPermissionRequestIdentity(requestId: string): Readonly<{
  runId: string;
  controllerOccurrenceId: string;
  providerRequestId: string;
}> | null {
  const parts = requestId.split(':');
  if (parts.length !== 4 || parts[0] !== 'execution-run') return null;
  try {
    const runId = decodeURIComponent(parts[1]!);
    const controllerOccurrenceId = decodeURIComponent(parts[2]!);
    if (!runId.trim() || !controllerOccurrenceId.trim()) return null;
    return { runId, controllerOccurrenceId, providerRequestId: decodeURIComponent(parts[3]!) };
  } catch {
    return null;
  }
}

// Action inputs share this request without importing Voice-dependent stream events.
export const EXECUTION_RUN_TURN_STREAM_READ_MAX_EVENTS = 256;

export const ExecutionRunTurnStreamReadRequestSchema = lazyZodSchema(() => z.looseObject({
  runId: z.string().check(z.minLength(1)),
  streamId: z.string().check(z.minLength(1)),
  cursor: z.number().check(z.int(), z.minimum(0)),
  maxEvents: z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(EXECUTION_RUN_TURN_STREAM_READ_MAX_EVENTS))),
  /** Hold an empty read until this cursor has events or the stream becomes terminal. */
  waitForEvents: z.optional(z.boolean()),
}));
export type ExecutionRunTurnStreamReadRequest = z.infer<typeof ExecutionRunTurnStreamReadRequestSchema>;
export const ExecutionRunAttentionKindSchema = lazyZodSchema(() => z.enum(['permission_required', 'user_action_required']));

export function readExecutionRunAttentionRequestIds(attention: Readonly<{
  kind: z.infer<typeof ExecutionRunAttentionKindSchema>;
  requestIds: readonly string[];
  questionRequestIds?: readonly string[];
}> | undefined, type: 'approval' | 'decision'): readonly string[] {
  if (!attention) return [];
  if (attention.kind === 'user_action_required') return type === 'decision' ? attention.requestIds : [];
  if (type === 'decision') return attention.questionRequestIds ?? [];
  return attention.questionRequestIds ? attention.requestIds.filter(id => !attention.questionRequestIds?.includes(id)) : attention.requestIds;
}

const executionRunEnsureSuccessFields = () => ({
  ok: z.literal(true),
  resumedByRequest: z.optional(z.literal(true)),
  actionInvocation: z.optional(ExternalActionRequesterInvocationV1Schema),
});

export const ExecutionRunEnsureResponseSchema = lazyZodSchema(() => z.union([
  z.looseObject(executionRunEnsureSuccessFields()),
  z.looseObject({ ok: z.literal(false), error: z.string().check(z.minLength(1)), errorCode: z.optional(z.string().check(z.minLength(1))) }),
]));
export type ExecutionRunEnsureResponse = z.infer<typeof ExecutionRunEnsureResponseSchema>;

export const ExecutionRunEnsureOrStartResponseSchema = lazyZodSchema(() => z.union([
  z.looseObject({ ...executionRunEnsureSuccessFields(), runId: z.string().check(z.minLength(1)), created: z.boolean(),
    createdByRequest: z.optional(z.literal(true)),
    preparedInstructionsFor: z.optional(ExecutionRunPreparedInstructionsForSchema),
  }),
  z.looseObject({ ok: z.literal(false), error: z.string().check(z.minLength(1)), errorCode: z.optional(z.string().check(z.minLength(1))) }),
]));
export type ExecutionRunEnsureOrStartResponse = z.infer<typeof ExecutionRunEnsureOrStartResponseSchema>;

export const ExecutionRunActionResponseSchema = lazyZodSchema(() => z.looseObject({
  ok: z.boolean(),
  updatedToolResult: z.optional(z.unknown()),
}));
export type ExecutionRunActionResponse = z.infer<typeof ExecutionRunActionResponseSchema>;
