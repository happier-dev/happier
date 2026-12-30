import { AgentStartCallerLimitsV1Schema, AgentStartSessionCallerV1Schema } from '../account/settings/agentStartSessionCallerV1.js';
import { ActionFailureCauseV1Schema } from '../actions/actionExecutionResult.js';
import { BackendTargetRefV2Schema, buildBackendTargetKeyV2, PersistedAgentTargetRefV1Schema } from '../backends/targets/backendTargetRefV2.js';
import { ConnectedServiceBindingsV2Schema } from '../connect/connectedServiceBindings.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { PersonalSessionModelRefSchema } from '../providers/selection/v2.js';
import { SessionActionRpcOriginV1Schema } from '../rpc/socketWorkspaceSyncRoutingV1.js';
import { TeamCredentialProviderModelSelectionV1Schema } from '../teams/credentials/resourceV1.js';
import { readRequesterSessionRuntimeRefusalCode, REQUESTER_SESSION_RUNTIME_REFUSAL_PREVIEWS } from './control/runtimeIssueV1.js';
import { z } from '../zodRuntimePolicy.js';

const turnIdSchema = lazyZodSchema(() => SessionActionRpcOriginV1Schema.shape.sourceTurnId);
// Validate closure before canonical legacy refinements: an intersection can
// accept keys rejected by only one of its branches.
const backendTargetSchema = lazyZodSchema(() => z.union([
  z.pipe(z.strictObject(BackendTargetRefV2Schema.shape), BackendTargetRefV2Schema),
  PersistedAgentTargetRefV1Schema,
]));

export const SessionStartSelectionUnavailableReasonV1Schema = z.enum(['direct_custody', 'not_registered', 'validation_failed']);
export const SessionStartSelectionUnavailableV1Schema = lazyZodSchema(() => z.strictObject({
  status: z.literal('unavailable'),
  reason: z.optional(SessionStartSelectionUnavailableReasonV1Schema),
  /** The owner's typed refusal, passed through unchanged to a caller in another Session. */
  failureCause: z.optional(ActionFailureCauseV1Schema),
}));

/** What a Session runs on now, as its own host applied it: Agent, model, Provider and sign-ins. */
export const SessionAgentStartSelectionV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  SessionStartSelectionUnavailableV1Schema,
  z.strictObject({ status: z.literal('applied'), backendTarget: backendTargetSchema,
    modelId: z.nullable(z.string()), modelSelection: z.optional(PersonalSessionModelRefSchema),
    teamCredentialModel: z.optional(TeamCredentialProviderModelSelectionV1Schema),
    connectedServices: z.nullable(ConnectedServiceBindingsV2Schema),
    reasoningEffort: z.optional(z.strictObject({ optionId: z.string(), value: z.string() })) }),
]));
export type SessionAgentStartSelectionV1 = Readonly<z.infer<typeof SessionAgentStartSelectionV1Schema>>;

/** `turnId` correlates the reply. `runId` names the background Run whose Agent asks; the Session's own Agent names none. */
export const SessionAgentStartSelectionRequestV1Schema = lazyZodSchema(() => z.strictObject({ turnId: turnIdSchema,
  runId: z.optional(z.string().check(z.minLength(1))) }));
export const SessionAgentStartSelectionResponseV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: AgentStartSessionCallerV1Schema.shape.sessionId, turnId: turnIdSchema, selection: SessionAgentStartSelectionV1Schema,
  /** Present exactly when the asked Run is held here: what it may not do. */
  runLimits: z.optional(AgentStartCallerLimitsV1Schema),
}));

/** The Session host's answer to exactly this question, or null. */
export function readSessionAgentStartSelectionResponseV1(response: unknown, asked: Readonly<{ sessionId: string; turnId: string }>):
  Readonly<z.infer<typeof SessionAgentStartSelectionResponseV1Schema>> | null {
  const parsed = SessionAgentStartSelectionResponseV1Schema.safeParse(response);
  return parsed.success && parsed.data.sessionId === asked.sessionId && parsed.data.turnId === asked.turnId ? parsed.data : null;
}

/** A reviewer that names no setup itself: the Agent it runs on and the Role it takes. */
export type SessionSetupReviewerV1 = Readonly<{ agentTargetKey: string; roleId?: string }>;

/** The Roles on this Agent that run like the Session. Null when none of its reviewers does. */
export async function readRolesOnSessionSetupV1(reviewers: readonly SessionSetupReviewerV1[], agentTargetKey: string,
  readRoles: (roleIds: readonly string[]) => Promise<(roleId: string) => boolean>): Promise<readonly string[] | null> {
  const own = reviewers.filter(reviewer => reviewer.agentTargetKey === agentTargetKey);
  const named = [...new Set(own.flatMap(reviewer => reviewer.roleId ?? []))];
  const namesOwnEngine = named.length > 0 ? await readRoles(named) : undefined;
  const roleIds = named.filter(roleId => !namesOwnEngine?.(roleId));
  return own.some(({ roleId }) => roleId === undefined || roleIds.includes(roleId)) ? roleIds : null;
}

/** Why a start can't run like its Session: the cause the Session gave, or that it gave no answer. `what` starts a sentence, like "the Run". */
export function describeSessionSelectionUnavailableV1(what: string, failureCause?: Readonly<{ errorCode?: string | null }>): string {
  const refusal = readRequesterSessionRuntimeRefusalCode(failureCause?.errorCode);
  if (refusal) return `The Session can’t run on its model right now, so ${what} can’t either. ${REQUESTER_SESSION_RUNTIME_REFUSAL_PREVIEWS[refusal]}`;
  return failureCause?.errorCode
    ? `The Session can’t run on its model right now (${failureCause.errorCode}), so ${what} can’t either. Try again, solve that in the Session, or choose a model or an account for ${what}.`
    : `The Session didn’t say which model it runs on, so ${what} can’t use the same one. Its computer may be offline, or the Session may have ended. Send the Session a message and try again, or choose a model or an account for ${what}.`;
}

/** A selection stands only for the Agent the Session's own record names. */
export function confirmSessionAgentStartSelectionV1(selection: SessionAgentStartSelectionV1 | null | undefined, agentTargetKey: string | null): SessionAgentStartSelectionV1 {
  return !selection || !agentTargetKey || selection.status === 'applied' && buildBackendTargetKeyV2(selection.backendTarget) !== agentTargetKey
    ? { status: 'unavailable' } : selection;
}
