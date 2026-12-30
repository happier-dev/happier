import { readTeamCredentialDeliveryReadinessV1 } from '../../teams/credentials/deliveryV1.js';
import { resolveTeamResourceConnectedServiceSelectionV1 } from '../../teams/credentials/resourceV1.js';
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
import type { SessionCredentialReadinessV1, SessionReadinessRepairV1 } from './sessionReadinessSchemaV1.js';

export {
  composeSessionReadinessV1,
  SessionCredentialReadinessV1Schema,
  SessionReadinessAgentV1Schema,
  SessionReadinessRepairV1Schema,
  SessionReadinessV1Schema,
  type SessionCredentialReadinessV1,
  type SessionReadinessAgentV1,
  type SessionReadinessFactsV1,
  type SessionReadinessRepairV1,
  type SessionReadinessV1,
} from './sessionReadinessSchemaV1.js';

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
