import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { MachineSpawnReadinessV1Schema } from '../../machines/machineSpawnReadinessV1.js';
import { MachineAgentExecutionStateV1Schema } from '../../capabilities/machineAgentInventory.js';
import { MachinesAgentsSignInStartInputSchema } from '../../daemon/agentSignIn.js';
import { CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_INPUT_SCHEMAS } from '../../connect/authenticationActionsV1.js';
import { QualifiedConnectedAccountPurposeV1Schema } from '../../connect/connectedAccountPurposeIdentity.js';
import { TeamCredentialResourceReadinessV1Schema } from '../../teams/credentials/resourceReadinessV1.js';
import { SessionEffectiveAccessV1Schema } from '../access/sessionEffectiveAccessV1.js';
import { TeamCredentialResourceRecoveryActionV1Schema } from '../../teams/credentials/resourceV1.js';

/** Existing repair Actions, proposed only by an entitled setup owner. Never executed by a read. */
export const SessionReadinessRepairV1Schema = lazyZodSchema(() => z.discriminatedUnion('actionId', [
  z.strictObject({ actionId: z.literal('machines.agents.signIn.start'), input: MachinesAgentsSignInStartInputSchema }),
  z.strictObject({ actionId: z.literal('connectedServices.authentication.beginReconnect'),
    input: CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_INPUT_SCHEMAS['connectedServices.authentication.beginReconnect'] }),
]));
export type SessionReadinessRepairV1 = z.infer<typeof SessionReadinessRepairV1Schema>;

/** Carries the credential owner's result. There is no second credential health decision here. */
export const SessionCredentialReadinessV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('not_required') }),
  z.strictObject({ kind: z.literal('unknown') }),
  z.strictObject({ kind: z.literal('unselected') }),
  z.strictObject({ kind: z.literal('team'), resourceId: z.string().check(z.minLength(1)),
    teamId: z.nullable(z.string().check(z.minLength(1))), readiness: z.nullable(TeamCredentialResourceReadinessV1Schema),
    recoveryAction: z.nullable(TeamCredentialResourceRecoveryActionV1Schema) }),
  z.strictObject({ kind: z.literal('personal'), purpose: QualifiedConnectedAccountPurposeV1Schema,
    usable: z.nullable(z.boolean()), repair: z.nullable(SessionReadinessRepairV1Schema) }),
]));
export type SessionCredentialReadinessV1 = z.infer<typeof SessionCredentialReadinessV1Schema>;

export const SessionReadinessAgentV1Schema = lazyZodSchema(() => z.strictObject({
  agentId: z.string().check(z.minLength(1)), definitionId: z.optional(z.string().check(z.minLength(1))),
  state: MachineAgentExecutionStateV1Schema,
  current: z.boolean(), observedAtMs: z.nullable(z.number().check(z.nonnegative())),
  repair: z.nullable(SessionReadinessRepairV1Schema),
}));
export type SessionReadinessAgentV1 = z.infer<typeof SessionReadinessAgentV1Schema>;

const SessionReadinessFactsV1Schema = lazyZodSchema(() => z.strictObject({
  configured: z.boolean(),
  /** Explicitly scopes the claim: conversation readiness never certifies an outward write. */
  operation: z.enum(['conversation', 'credential']),
  machine: z.nullable(MachineSpawnReadinessV1Schema),
  agent: z.nullable(SessionReadinessAgentV1Schema),
  invocation: z.nullable(SessionEffectiveAccessV1Schema),
  credential: SessionCredentialReadinessV1Schema,
}));
export type SessionReadinessFactsV1 = z.infer<typeof SessionReadinessFactsV1Schema>;

const SessionReadinessUnknownReasonV1Schema = lazyZodSchema(() => z.enum([
  'session_machine_unknown', 'machine_readiness_unknown',
  'agent_inventory_reader_unavailable', 'machine_host_facts_unavailable', 'machine_host_facts_missing',
  'session_agent_unknown', 'agent_inventory_unavailable', 'agent_inventory_invalid',
  'agent_inventory_item_missing', 'agent_inventory_item_unavailable', 'agent_inventory_not_current',
  'agent_execution_state_unknown', 'invocation_access_unknown', 'team_credential_readiness_unknown',
  'personal_credential_readiness_unknown', 'credential_selection_unknown',
]));
type SessionReadinessUnknownReasonV1 = z.infer<typeof SessionReadinessUnknownReasonV1Schema>;

export const SessionReadinessV1Schema = lazyZodSchema(() => z.strictObject({
  ...SessionReadinessFactsV1Schema.shape, v: z.literal(1),
  status: z.enum(['ready', 'unavailable', 'unknown']),
  cause: z.nullable(z.enum(['configuration', 'machine', 'agent', 'invocation', 'credential'])),
  reason: z.optional(SessionReadinessUnknownReasonV1Schema),
}));
export type SessionReadinessV1 = z.infer<typeof SessionReadinessV1Schema>;

/** Pure diagnostic composition. Actual operations always re-admit at their original owner. */
export function composeSessionReadinessV1(facts: SessionReadinessFactsV1,
  options?: Readonly<{ credentialRequiredForConversation?: boolean;
    machineUnknownReason?: SessionReadinessUnknownReasonV1;
    agentUnknownReason?: SessionReadinessUnknownReasonV1 }>): SessionReadinessV1 {
  const result = (status: SessionReadinessV1['status'], cause: SessionReadinessV1['cause'],
    reason?: SessionReadinessUnknownReasonV1): SessionReadinessV1 => ({ configured: facts.configured,
      operation: facts.operation, machine: facts.machine, agent: facts.agent, invocation: facts.invocation,
      credential: facts.credential, v: 1, status, cause, ...(reason ? { reason } : {}) });
  if (!facts.configured) return result('unavailable', 'configuration');
  if (facts.invocation?.capabilities.submitAgentInput === false) return result('unavailable', 'invocation');
  const machine = facts.machine?.status ?? 'unknown';
  if (machine !== 'ready' && machine !== 'unknown') return result('unavailable', 'machine');
  const credential = facts.credential;
  const credentialRequired = facts.operation === 'credential'
    || options?.credentialRequiredForConversation === true;
  if (credentialRequired) {
    if (credential.kind === 'personal' && credential.usable === false) return result('unavailable', 'credential');
    if (credential.kind === 'team' && credential.readiness && credential.readiness.kind !== 'available') return result('unavailable', 'credential');
  }
  if (machine !== 'ready') return result('unknown', 'machine',
    options?.machineUnknownReason ?? (facts.machine ? 'machine_readiness_unknown' : 'session_machine_unknown'));
  // A Team-backed execution route is itself the requested credential operation.
  // If its exact resource disappeared, report that route as unread instead of
  // falling back to the backing Agent's native sign-in state.
  if (credentialRequired && credential.kind === 'team' && !credential.readiness) {
    return result('unknown', 'credential', 'team_credential_readiness_unknown');
  }
  if (facts.agent?.current && ['needsSignIn', 'notInstalled', 'unsupported'].includes(facts.agent.state)) return result('unavailable', 'agent');
  if (!facts.agent?.current) return result('unknown', 'agent',
    options?.agentUnknownReason ?? (facts.agent ? 'agent_inventory_not_current' : 'agent_inventory_item_missing'));
  if (facts.agent.state !== 'ready') return result('unknown', 'agent', 'agent_execution_state_unknown');
  if (!facts.invocation) return result('unknown', 'invocation', 'invocation_access_unknown');
  if (credentialRequired && (credential.kind === 'not_required' || credential.kind === 'unknown'
    || credential.kind === 'unselected'
    || (credential.kind === 'personal' && credential.usable === null))) return result('unknown', 'credential',
    credential.kind === 'personal' ? 'personal_credential_readiness_unknown' : 'credential_selection_unknown');
  return result('ready', null);
}
