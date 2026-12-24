import { MachineFirewallPrivateWorkloadBindingsV1Schema, MachineFirewallTransitionBindingsV1Schema,
  type MachineFirewallTransitionBindingsV1,
  type MachineFirewallPrivateWorkloadBindingsV1 } from '@happier-dev/protocol/machines/setup/machineFirewallV1';

const marker = '  # happier-private-workloads ';
const caddyMarker = '  # happier-caddy-bindings ';
export const nativeFirewallTransitionObservationStepId = 'reachability-native-facts';
// The Firewall recipe replaces its declared ports and repairs drift while
// carrying the other writers' declarations. Network writers require carryability.
export const nativeFirewallTransitionStepId = 'reachability-owned-firewall';

/** Domain's declaration shares the protected rules lifecycle with workloads.
 * Recipe reapplication must not erase the permits of the Domain writer. */
export function readNativeFirewallCaddyBindings(rules: string): MachineFirewallTransitionBindingsV1 | undefined {
  const declarations = rules.split('\n').filter(line => line.startsWith(caddyMarker));
  if (!declarations.length) return undefined;
  if (declarations.length !== 1) throw new Error('Invalid Caddy firewall declaration');
  return MachineFirewallTransitionBindingsV1Schema.parse(JSON.parse(declarations[0]!.slice(caddyMarker.length)));
}

export function renderNativeFirewallCaddyBindings(bindings: MachineFirewallTransitionBindingsV1): string {
  // The reader's own form: rules rendered from an observation and from the saved
  // declaration have to be the same text, or an applied recipe reads as drift.
  return bindings.publicBindings?.length || bindings.privateBinding
    ? `${caddyMarker}${JSON.stringify(MachineFirewallTransitionBindingsV1Schema.parse(bindings))}\n` : '';
}

/** Applied declarations stay with the root-owned policy they produced. The
 * native owner requires agreement for Network review, and permits recipe repair. */
export function readNativeFirewallPrivateWorkloads(rules: string): MachineFirewallPrivateWorkloadBindingsV1[] {
  const declarations = rules.split('\n').filter(line => line.startsWith(marker));
  if (!declarations.length) return [];
  if (declarations.length !== 1) throw new Error('Invalid private workload declarations');
  const parsed = MachineFirewallPrivateWorkloadBindingsV1Schema.array().parse(JSON.parse(declarations[0]!.slice(marker.length)));
  if (new Set(parsed.map(item => item.environmentId)).size !== parsed.length) throw new Error('Duplicate private workload Environment');
  return parsed;
}

export function renderNativeFirewallPrivateWorkloads(bindings: readonly MachineFirewallPrivateWorkloadBindingsV1[]): string {
  return bindings.length ? `${marker}${JSON.stringify(bindings)}\n` : '';
}

export function replaceNativeFirewallPrivateWorkloads(current: readonly MachineFirewallPrivateWorkloadBindingsV1[],
  selected: MachineFirewallPrivateWorkloadBindingsV1 | undefined): MachineFirewallPrivateWorkloadBindingsV1[] {
  if (!selected) return [...current];
  return [...current.filter(item => item.environmentId !== selected.environmentId), ...(selected.bindings.length ? [selected] : [])];
}
