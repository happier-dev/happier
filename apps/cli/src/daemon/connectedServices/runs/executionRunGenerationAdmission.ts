import { POOL_WITHOUT_ACCOUNT } from '@happier-dev/protocol/connect/connectedServiceAuthGroupMemberRuntimeStatePolicy';
import type { ConnectedServiceProjectionSnapshot } from '../accountGroups/generation/connectedServiceProjectionSnapshot';
import type { ConnectedServiceRuntimeTarget } from '../runtimeRegistry/target';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { ConnectedServiceQualifiedAuthGroupApi } from '../spawnBindingAccountApi';
import type { ConnectedServiceRunGenerationCurrentResult } from './materializeContract';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveQualifiedConnectedAccountServiceForIngressServiceId } from '@/plugins/projection/registry/connectedAccountPurposeCompatibility';

/** Read the selected Account's qualified metadata; V2 profile projections omit
 * plugin services. The existing generation predicate remains the sole decision;
 * a Home that cannot be read answers with that cause, never as a change. */
export async function readExecutionRunConnectedServiceGenerationCurrent(input: Readonly<{
  runId: string;
  target: ConnectedServiceRuntimeTarget;
  api: ConnectedServiceQualifiedAuthGroupApi;
}>): Promise<ConnectedServiceRunGenerationCurrentResult> {
  const serviceIds = [...new Set(input.target.activeBindings.map(binding => binding.serviceId))];
  const snapshots = await Promise.all(serviceIds.map(async serviceId => {
    const service = resolveQualifiedConnectedAccountServiceForIngressServiceId(serviceId);
    if (!service) return null;
    const groupIds = [...new Set(input.target.activeBindings.filter(binding => binding.serviceId === serviceId)
      .flatMap(binding => binding.groupId === null ? [] : [binding.groupId]))];
    const [accounts, groups] = await Promise.all([
      input.api.listAccounts({ service }),
      Promise.all(groupIds.map(groupId => input.api.readGroup({ service, groupId }))),
    ]);
    return { serviceId, accounts: accounts.accounts, groups };
  })).catch((error: unknown) => ({ failureCause: projectActionFailureCauseV1(error) }));
  if ('failureCause' in snapshots) return { ok: false, failureCause: snapshots.failureCause };
  const projection = {
    groups: snapshots.flatMap(snapshot => snapshot?.groups.flatMap(group => group ? [{
      serviceId: snapshot.serviceId, groupId: group.ref.groupId,
      activeProfileId: group.activeConnectedAccountId, generation: group.generation,
    }] : []) ?? []),
    resolveCredentialRevision: (serviceId: string, profileId: string) => {
      const account = snapshots.find(snapshot => snapshot?.serviceId === serviceId)?.accounts
        .find(account => account.ref.accountId === profileId);
      return account?.revisionSemantics === 'revisioned' ? account.credentialRevision : null;
    },
  };
  const currentness = resolveExecutionRunConnectedServiceCurrentness({ ...input, projection });
  if (!currentness.current && snapshots.some(snapshot => snapshot?.groups.some(group => group?.members.length === 0))) {
    return { ok: true, current: false, refusal: POOL_WITHOUT_ACCOUNT };
  }
  return { ok: true, ...currentness };
}

type CurrentnessInput = Readonly<{
  runId: string;
  target: ConnectedServiceRuntimeTarget;
  projection: Pick<ConnectedServiceProjectionSnapshot, 'groups' | 'resolveCredentialRevision'>;
}>;

export function isExecutionRunConnectedServiceGenerationCurrent(input: CurrentnessInput): boolean {
  return resolveExecutionRunConnectedServiceCurrentness(input).current;
}

function resolveExecutionRunConnectedServiceCurrentness(input: CurrentnessInput): { current: boolean; personalPoolChanged?: true } {
  if (input.target.materializationKey !== input.runId) return { current: false };
  if (input.target.activeBindings.length === 0) {
    // Admitted Team routes have no personal Account credential generation.
    // A selected personal binding still requires its local generation.
    const parsed = ConnectedServiceBindingsV2Schema.safeParse(input.target.connectedServicesBindingsRaw);
    if (!parsed.success) return { current: false };
    const bindings = Object.values(parsed.data.bindingsByServiceId);
    return { current: bindings.some(binding => binding.source === 'team_resource')
      && bindings.every(binding => binding.source === 'native' || binding.source === 'team_resource') };
  }
  let current = true;
  let personalPoolChanged = false;
  for (const binding of input.target.activeBindings) {
    const revision = input.projection.resolveCredentialRevision(binding.serviceId, binding.profileId);
    const credentialCurrent = revision !== null && revision === binding.credentialRevision;
    if (binding.groupId === null) {
      current = current && credentialCurrent && binding.groupGeneration === null;
      continue;
    }
    const group = input.projection.groups.find(candidate =>
      candidate.serviceId === binding.serviceId && candidate.groupId === binding.groupId);
    const poolChanged = group !== undefined
      && (group.activeProfileId !== binding.profileId || group.generation !== binding.groupGeneration);
    personalPoolChanged ||= poolChanged;
    current = current && credentialCurrent && group !== undefined && !poolChanged;
  }
  return personalPoolChanged ? { current: false, personalPoolChanged: true } : { current };
}
