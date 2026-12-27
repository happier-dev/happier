import type {
  MachineIngressCapabilityV1,
  MachineReachabilityObservationV1,
  MachineReachabilityPostureV1,
  MachineReachabilityRecoveryV1,
} from '@happier-dev/protocol/machines/reachability/machineReachabilityPostureV1';
import { accessProviderRefsEqualV1, type AccessProviderSelectionV1 } from '@happier-dev/protocol/plugins/contributions/accessProviders';
import type { MachineReachabilityChangeV1 } from '@happier-dev/protocol';
import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { createBuiltinRelayAccessSelection, parseRelayAccessConfig, relayAccessProviderDescriptors, type AccessProviderCatalogEntry } from '@happier-dev/cli-common/relayAccess/catalog';
import { MACHINE_REACHABILITY_CONFIGURE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/reachability/actionIdsV1';

export const builtinTailscaleMembershipSelection = createBuiltinRelayAccessSelection('tailscale');

type NativeSshEndpoints = Extract<MachineReachabilityObservationV1['nativeFirewall'], { status: 'available' }>['retainedSshEndpoints'];
type Input = Readonly<{
  posture: MachineReachabilityPostureV1 | null;
  selections: readonly AccessProviderSelectionV1[] | null;
  observation: MachineReachabilityObservationV1 | null;
  accessProviders?: PluginProjectionV2['familiesById']['accessProviders'] | null;
}>;

/** Saved and catalogue choices feed the existing reviewed configure Action; they do not assert native membership. */
export type MachineNetworkPrivateNetworkJoin =
  | Readonly<{ kind: 'available'; actionId: typeof MACHINE_REACHABILITY_CONFIGURE_ACTION_ID_V1;
      selections: readonly AccessProviderSelectionV1[] }>
  | Readonly<{ kind: 'unavailable'; reason: 'selections_unavailable' }>;

export type MachineNetworkAccessFacts = Readonly<{
  recovery: MachineReachabilityRecoveryV1 | null;
  ssh: Readonly<{
    state: MachineReachabilityObservationV1['management']['publicSsh'];
    desired: MachineReachabilityPostureV1['management']['publicSsh'] | null;
    /** Native endpoints only. null means unanswered, not closed or the saved scalar port. */
    endpoints: NativeSshEndpoints | null;
  }>;
  defaultIngress: Readonly<{
    selection: AccessProviderSelectionV1 | null;
    /** Availability and port requirements, never proof of an installed Domain/service exposure. */
    capability: MachineIngressCapabilityV1 | null;
  }> | null;
  privateNetworks: readonly Readonly<{
    network: MachineReachabilityObservationV1['privateNetworks'][number];
    /** The retained exact selection or the active native Tailscale selection for reviewed Leave. */
    selection: AccessProviderSelectionV1 | null;
  }>[] | null;
  privateNetworkJoin: MachineNetworkPrivateNetworkJoin;
}>;

/**
 * What this Machine can join: its saved choices, then each declared provider without one, for the first Join. Such a
 * provider is offered only when it needs no settings or key before its review.
 */
function readJoinableSelections(saved: readonly AccessProviderSelectionV1[], accessProviders: Input['accessProviders']): readonly AccessProviderSelectionV1[] {
  const catalog: readonly AccessProviderCatalogEntry[] = [...relayAccessProviderDescriptors, ...Object.values(accessProviders?.entriesById ?? {})
    .map(entry => ({ provider: { pluginId: entry.pluginId, localId: entry.definition.id }, definition: entry.definition }))]
    .filter(({ definition }) => definition.targets.includes('machine') && definition.capabilities.includes('privateNetwork'));
  const isProvider = (provider: AccessProviderSelectionV1['provider']) => (entry: Pick<AccessProviderCatalogEntry, 'provider'>) =>
    accessProviderRefsEqualV1(entry.provider, provider);
  return [...saved.filter(selection => catalog.some(isProvider(selection.provider))),
    ...catalog.filter(entry => !saved.some(isProvider(entry.provider)) && !entry.definition.credentialPurposes.some(({ required }) => required))
      .flatMap(entry => parseRelayAccessConfig({ provider: entry.provider, config: {}, credentialRefs: [] }, [entry]) ?? [])];
}

/** Joins admitted fields for Network; native and desired authorities remain separate. */
export function projectMachineNetworkAccessFacts({ posture, selections, observation, accessProviders }: Input): MachineNetworkAccessFacts | null {
  if (!posture && !observation && selections === null) return null;
  const state = observation?.management.publicSsh ?? 'unknown';
  const native = observation?.nativeFirewall;
  const ingress = posture?.defaultServiceIngress;
  const privateNetworkJoin: MachineNetworkPrivateNetworkJoin = selections
    ? { kind: 'available', actionId: MACHINE_REACHABILITY_CONFIGURE_ACTION_ID_V1, selections: readJoinableSelections(selections, accessProviders) }
    : { kind: 'unavailable', reason: 'selections_unavailable' };
  return {
    recovery: posture?.management.independentRecovery ?? null,
    ssh: {
      state,
      desired: posture?.management.publicSsh ?? null,
      endpoints: state === 'closed' ? []
        : state === 'open' && native?.status === 'available' ? native.retainedSshEndpoints : null,
    },
    defaultIngress: !ingress ? null : ingress.kind === 'none' ? { selection: null, capability: null } : {
      selection: ingress.selection,
      capability: observation?.ingress.find(candidate => accessProviderRefsEqualV1(candidate.provider, ingress.selection.provider)) ?? null,
    },
    privateNetworks: observation?.privateNetworks.map(network => {
      const matching = selections?.filter(candidate => accessProviderRefsEqualV1(candidate.provider, network.provider)) ?? [];
      const nativeOnly = selections !== null && matching.length === 0 && network.state === 'ready'
        && accessProviderRefsEqualV1(network.provider, builtinTailscaleMembershipSelection.provider);
      return { network, selection: matching.length === 1 ? matching[0]!
        : nativeOnly ? builtinTailscaleMembershipSelection : null };
    }) ?? null,
    privateNetworkJoin,
  };
}

/** The caller supplies the time of the person's explicit confirmation; review/configure owns persistence. */
export function buildNetworkConsoleConfirmationChange(posture: MachineReachabilityPostureV1, confirmedAtMs: number): MachineReachabilityChangeV1 {
  return { kind: 'posture', posture: { ...posture, management: { ...posture.management,
    independentRecovery: { kind: 'providerConsole', evidence: 'userAttested', confirmedAtMs },
  } } };
}
