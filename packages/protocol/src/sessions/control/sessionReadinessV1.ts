import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { MachineSpawnReadinessV1Schema } from '../../machines/machineSpawnReadinessV1.js';
import { MachineAgentExecutionStateV1Schema } from '../../capabilities/machineAgentInventory.js';
import { MachinesAgentsSignInStartInputSchema } from '../../daemon/agentSignIn.js';
import { CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_INPUT_SCHEMAS } from '../../connect/authenticationActionsV1.js';
import { QualifiedConnectedAccountPurposeV1Schema } from '../../connect/connectedAccountPurposeIdentity.js';
import { TeamCredentialResourceReadinessV1Schema } from '../../teams/credentials/resourceReadinessV1.js';
import { readTeamCredentialDeliveryReadinessV1 } from '../../teams/credentials/deliveryV1.js';
import { TeamCredentialResourceRecoveryActionV1Schema, resolveTeamResourceConnectedServiceSelectionV1 } from '../../teams/credentials/resourceV1.js';
import { SessionEffectiveAccessV1Schema } from '../access/sessionEffectiveAccessV1.js';
import { ConnectedServiceBindingsV2IngressSchema } from '../../connect/connectedServiceBindings.js';
import { SessionModelSelectionV2Schema } from '../../providers/selection/v2.js';
import { qualifiedPurposeKey, type QualifiedConnectedAccountPurposeBindingsV1, type QualifiedConnectedAccountPurposeTeamResourceSelectionV1 } from '../../connect/connectedAccountPurposeBindings.js';
import { readDeclaredConnectedAccountPurposeV1, resolveConnectedAccountPurposeSelectedAccountV1,
  type ConnectedAccountNativePurposeDeclarationInputV1 } from '../../connect/connectedAccountPurposeSelectionV1.js';
import { isQualifiedConnectedAccountProfileUsableV4 } from '../../connect/qualifiedConnectedAccountProjectionsV4.js';
import type { TeamCredentialResourceCatalogEntryV1 } from '../../teams/credentials/resourceV1.js';
import type { TeamResourceConnectedServiceSelectionV2 } from '../../connect/connectedServiceBindings.js';
import type { AccessibleMachineAccessV1 } from '../../machines/machineAccessV1.js';
import type { MachineRpcRoutePolicyV1 } from '../../machines/peer/mediation/rpc/routePolicyV1.js';

/** Diagnostic only: unread owner/Provider selection never borrows native sign-in or viewer defaults. */
export function isSessionReadinessNativeSelectionV1(input: Readonly<{
  metadata: Readonly<Record<string, unknown>> | null;
  /** undefined = the canonical Provider owner could not resolve the route. */
  providerConnectionId: string | null | undefined;
}>): boolean {
  const metadata = input.metadata;
  if (!metadata || input.providerConnectionId !== null) return false;
  const bindings = metadata.connectedServices === undefined ? null : ConnectedServiceBindingsV2IngressSchema.safeParse(metadata.connectedServices);
  const model = metadata.modelSelectionIntentV2 === undefined ? null : SessionModelSelectionV2Schema.safeParse(metadata.modelSelectionIntentV2);
  return (model === null || model.success && model.data.ref.source === 'native')
    && (bindings === null || bindings.success && Object.values(bindings.data.bindingsByServiceId).every(binding => binding.source === 'native'));
}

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

/** Exact recipient selection; preserve the resource owner's readiness/recovery vocabulary. */
export function readSessionTeamCredentialReadiness(input: Readonly<{
  teamId: string | null;
  selection: TeamResourceConnectedServiceSelectionV2;
  resource: TeamCredentialResourceCatalogEntryV1 | null;
}>): SessionCredentialReadinessV1 {
  const resource = input.resource;
  const source = resource?.sourcePresentation;
  const current = resource && resolveTeamResourceConnectedServiceSelectionV1({ ...input, resource,
    services: input.selection.deliveryMode === 'direct' ? [input.selection.disclosedMember.service]
      : source?.kind === 'connected_service' ? [source.service] : [] });
  return { kind: 'team', teamId: input.teamId, resourceId: input.selection.resourceId,
    readiness: current ? readTeamCredentialDeliveryReadinessV1(resource.readiness, input.selection.deliveryMode) : null,
    recoveryAction: current ? resource.recoveryAction : null };
}

/** The existing purpose/profile owner decides usability; this projection never selects another account. */
export function readSessionPersonalCredentialReadiness(input: Parameters<typeof resolveConnectedAccountPurposeSelectedAccountV1>[0] & Readonly<{
  current: boolean; mayRepair: boolean; repair: SessionReadinessRepairV1 | null;
}>): SessionCredentialReadinessV1 {
  if (!input.current) return { kind: 'personal', purpose: input.purpose, usable: null, repair: null };
  const selected = resolveConnectedAccountPurposeSelectedAccountV1(input);
  const authentication = selected ? input.readAuthentication?.(selected.ref.service) : null;
  const usable = selected ? authentication ? isQualifiedConnectedAccountProfileUsableV4({
    profile: selected, authentication, now: input.now,
  }) : null : false;
  return { kind: 'personal', purpose: input.purpose, usable,
    repair: usable === false && input.mayRepair ? input.repair : null };
}

/** A requested operation consumes its execution Account's purpose setup, independently of Agent login. */
export function readSessionOperationCredentialReadinessV1(input: Omit<Parameters<typeof resolveConnectedAccountPurposeSelectedAccountV1>[0], 'serviceRefs' | 'bindings'> & Readonly<{
  bindings: QualifiedConnectedAccountPurposeBindingsV1;
  teamSelection?: QualifiedConnectedAccountPurposeTeamResourceSelectionV1;
  projection: ConnectedAccountNativePurposeDeclarationInputV1['projection'];
  machineProvisionersById: ConnectedAccountNativePurposeDeclarationInputV1['machineProvisionersById'];
  teamResource: TeamCredentialResourceCatalogEntryV1 | null;
  machineId: string;
  executionAccountId: string | null;
  machineAccess: AccessibleMachineAccessV1 | null;
  repairAccess: MachineRpcRoutePolicyV1['sharedMachineAccess'];
}>): SessionCredentialReadinessV1 {
  const declared = readDeclaredConnectedAccountPurposeV1({ purpose: input.purpose, projection: input.projection,
    machineProvisionersById: input.machineProvisionersById });
  if (!declared) return { kind: 'unknown' };
  const key = qualifiedPurposeKey(input.purpose);
  const team = input.teamSelection;
  if (team) {
    if (qualifiedPurposeKey(team.purpose) !== key) return { kind: 'unknown' };
    const resource = input.teamResource;
    const compatible = resource && resolveTeamResourceConnectedServiceSelectionV1({
      resource, teamId: team.teamId, selection: team.selection, services: declared.serviceRefs,
    });
    return readSessionTeamCredentialReadiness({ ...team, resource: compatible ? resource : null });
  }
  const selected = resolveConnectedAccountPurposeSelectedAccountV1({ ...input, serviceRefs: declared.serviceRefs });
  const target = input.bindings.bindings.find(binding => qualifiedPurposeKey(binding.purpose) === key)?.target;
  if (!target) return { kind: 'unselected' };
  const account = target.kind === 'account' ? target.account : selected?.ref;
  const repair: SessionReadinessRepairV1 | null = account && declared.serviceRefs.some(service =>
    service.pluginId === account.service.pluginId && service.localId === account.service.localId)
    ? { actionId: 'connectedServices.authentication.beginReconnect', input: { machineId: input.machineId, account } } : null;
  const access = input.machineAccess;
  const mayRepair = access?.accessState === 'ready' && (input.repairAccess === 'custodian_only'
    ? access.custodian.accountId === input.executionAccountId
    : input.repairAccess === 'manage' ? access.role === 'manage' : true);
  return readSessionPersonalCredentialReadiness({ ...input, serviceRefs: declared.serviceRefs,
    current: true, mayRepair, repair });
}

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
