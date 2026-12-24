import { renderMachineFirewallOpenPortPermitsV1, renderNativeFirewallOpenedPortsV1, type MachineFirewallOpenPortsV1 } from '@happier-dev/protocol/machines/setup/machineFirewallV1';
import type { NativeTcpListener } from './nativeFirewallSshSockets.js';
import type { MachineFirewallClosureReviewV1 } from '@happier-dev/protocol/machines/setup/machineFirewallV1';
import { isIP } from 'node:net';
import { MachineFirewallTransitionFactsV1Schema, type MachineFirewallTransitionIntentV1,
  type MachineFirewallTransitionFactsV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
export type { MachineFirewallTransitionFactsV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import type { MachineRecipeStepV1, MachineSetupStepObservationV1 } from './index.js';
import { readCaddyContainerFirewallExposures } from './nativeCaddy.js';
import { nativeFirewallTransitionObservationStepId, nativeFirewallTransitionStepId, renderNativeFirewallCaddyBindings, renderNativeFirewallPrivateWorkloads, replaceNativeFirewallPrivateWorkloads } from './nativeFirewallWorkloads.js';
import type { MachineFirewallPrivateWorkloadBindingsV1, MachineFirewallTransitionBindingsV1 } from '@happier-dev/protocol/machines/setup/machineFirewallV1';

type Firewall = Extract<MachineRecipeStepV1, { kind: 'firewall' }>;
type NativeAvailable = Extract<MachineFirewallTransitionFactsV1, { status: 'available' }>;
type SshEndpoint = NativeAvailable['retainedSshEndpoints'][number];

/** The one boundary reader for native CHECK's extensible JSON facts. Presence
 * is already emitted from the SAME Snapshot as the SSH policy observation;
 * missing is never interpreted as a fresh firewall. No OS work happens here. */
export function readMachineFirewallTransitionFactsV1(observation: MachineSetupStepObservationV1 | undefined): MachineFirewallTransitionFactsV1 {
  const unavailable = (requiredFact: string): Extract<MachineFirewallTransitionFactsV1, { status: 'unavailable' }> => ({ status: 'unavailable', requiredFact,
    remedy: requiredFact === 'providerConnection'
      ? 'This computer is reached only through its provider. Happier\'s firewall would block the provider\'s own connection, which runs commands in it and wakes it, so it stays off here.'
      : 'Use administrator or provider-console access to inspect /etc/happier/firewall/rules.nft, the effective inet happier table (nft -s list table inet happier), and /etc/systemd/system/happier-firewall.service with its enabled/running state. Make the saved rules and effective table describe the same intended policy, and ensure the owned service loads that saved file with the intended enabled/running state. Use any available prechange recovery evidence and preserve a working management path. Do not blindly delete the table or replay an uncertain change. Then run machines.reachability.inspect again with the intended Network posture; configure only after it returns a fresh reviewed plan.' });
  if (!observation) return unavailable('nativeFirewall');
  const raw = observation.facts.firewallTransition;
  let candidate: unknown = raw;
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw) && raw.status === 'available') {
    if (observation.status !== 'drifted' && observation.status !== 'satisfied')
      return unavailable('nativeFirewall');
    const digest = observation.facts.ownedTableDigest;
    if (digest !== null && (typeof digest !== 'string' || !digest))
      return unavailable('ownedTableDigest');
    candidate = { ...raw, ownedTable: digest === null ? 'absent' : 'present' };
  }
  const parsed = MachineFirewallTransitionFactsV1Schema.safeParse(candidate);
  if (!parsed.success) return unavailable('firewallTransition');
  return parsed.data.status === 'unavailable' && parsed.data.caddy?.status !== 'unavailable'
    ? { ...parsed.data, ...unavailable(parsed.data.requiredFact) } : parsed.data;
}

/** CHECK-only declaration to the existing native observer. This is never an
 * effect plan and must never be returned in the materialized APPLY list. */
export function createMachineFirewallTransitionObservationStepV1(intent: Pick<MachineFirewallTransitionIntentV1, 'caddy' | 'privateWorkloadBindings'>
  & Pick<Firewall, 'caddyObservation'>): Firewall {
  return { id: nativeFirewallTransitionObservationStepId, kind: 'firewall',
    ...(intent.caddyObservation ? { caddyObservation: intent.caddyObservation } : {}), exposures: [...readCaddyContainerFirewallExposures(intent.caddy),
    ...(intent.privateWorkloadBindings?.bindings.map(binding => binding.exposure) ?? [])],
    rules: renderNativeFirewallTransitionStep(intent.caddy,
      intent.privateWorkloadBindings ? [intent.privateWorkloadBindings] : [], []).rules };
}

export type MachineFirewallTransitionMaterializationV1 =
  | Readonly<{ status: 'ready'; steps: readonly [Firewall, Firewall]; tcpPermits: readonly TcpPermit[]; udpPermits: readonly TcpPermit[] }>
  | Readonly<{ status: 'review_required'; reason: 'required_fact_unavailable' | 'plan_changed'; requiredFact?: string }>;

/** Sole pure lowering at P20, used by root CHECK and preauthorized Inspect.
 * No writer, admission, approval, native verifier or recovery state lives here.
 * The reviewed declarations are the bounds: native private-interface drift
 * returns a fresh review rather than widening a reviewed binding to public.
 * Broad INPUT denial is explicitly approved by Plan21 §3.7/PROGRAM §2.9;
 * it is not inferred from a service's default ingress. */
function transitionCaddyBindings(intent: MachineFirewallTransitionIntentV1, native: MachineFirewallTransitionFactsV1) {
  if (!intent.caddyObservation || native.status !== 'available' || native.caddy?.status !== 'ready') return intent.caddy;
  // Observation-only callers historically send an empty publicBindings list.
  // Explicit planned Domain bindings extend the protected observation for review.
  return { ...native.caddy.bindings,
    ...(intent.caddy.publicBindings?.length ? { publicBindings: intent.caddy.publicBindings } : {}),
    ...(intent.caddy.privateBinding ? { privateBinding: intent.caddy.privateBinding } : {}) };
}

export function materializeMachineFirewallTransitionV1(intent: MachineFirewallTransitionIntentV1,
  native: MachineFirewallTransitionFactsV1): MachineFirewallTransitionMaterializationV1 {
  if (native.status === 'unavailable') return { status: 'review_required', reason: 'required_fact_unavailable', requiredFact: native.requiredFact };
  if (intent.caddyObservation) {
    if (native.caddy?.status !== 'ready') return { status: 'review_required', reason: 'required_fact_unavailable', requiredFact: 'caddyFirewall' };
    intent = { ...intent, caddy: transitionCaddyBindings(intent, native) };
  }
  const workloads = replaceNativeFirewallPrivateWorkloads(native.privateWorkloadBindings ?? [], intent.privateWorkloadBindings);
  const privateBindings = [...(intent.caddy.privateBinding ? [intent.caddy.privateBinding] : []),
    ...workloads.flatMap(item => item.bindings)];
  if (intent.caddy.publicBindings?.some(exposure => exposure.exposure !== 'public'))
    return { status: 'review_required', reason: 'plan_changed' };
  for (const privateBinding of privateBindings) {
    const { exposure, interfaceName, sourceRanges } = privateBinding;
    if (exposure.exposure !== 'privateNetwork' || !sourceRanges.length
      || ['0.0.0.0', '::'].includes(exposure.hostAddress)
      || !native.privateInterfaces.some(item => item.interfaceName === interfaceName && item.hostAddress === exposure.hostAddress
        && item.providerId === exposure.providerId && item.networkIdentity === exposure.networkIdentity)
      || !sourceRanges.some(source => isIP(source.split('/')[0]!) === isIP(exposure.hostAddress)))
      return { status: 'review_required', reason: 'plan_changed' };
  }
  // A public/private service allow on the SAME live SSH socket would defeat
  // FINAL closed or broaden Keep's exact native scope. This is contradictory
  // reviewed intent, not another permission check. Disjoint concrete addresses
  // and different families remain valid; no source-policy solver is needed.
  const overlapsAddress = (left: string, right: string) => {
    if (isIP(left) !== isIP(right)) return false;
    if (left === right || ['0.0.0.0', '::'].includes(left) || ['0.0.0.0', '::'].includes(right)) return true;
    return isIP(left) === 6 && new URL(`http://[${left}]`).hostname === new URL(`http://[${right}]`).hostname;
  };
  const bindings = [
    ...(intent.caddy.publicBindings ?? []).map(exposure => ({ exposure, interfaces: null })),
    ...privateBindings.map(binding => ({ exposure: binding.exposure, interfaces: [binding.interfaceName] })),
  ];
  const retained = native.retainedSshEndpoints;
  const { publicSsh } = intent;
  let final = retained;
  if (intent.kind === 'retainSsh') {
    if (publicSsh.kind === 'closed') final = [];
    else {
      const sourceCidrsFor = (family: number) => publicSsh.sourceCidrs.filter(source => isIP(source.split('/')[0]!) === family);
      final = retained.map(endpoint => endpoint.port === publicSsh.port && native.externalInterfaces.includes(endpoint.interfaceName)
        ? { ...endpoint, sourceCidrs: sourceCidrsFor(isIP(endpoint.hostAddress)) } : endpoint);
      if (native.ownedTable === 'absent') {
        for (const interfaceName of native.externalInterfaces) for (const family of [4, 6]) {
          if (final.some(endpoint => endpoint.interfaceName === interfaceName && endpoint.port === publicSsh.port
            && isIP(endpoint.hostAddress) === family)) continue;
          const sourceCidrs = sourceCidrsFor(family);
          if (sourceCidrs.length) final.push({ interfaceName, hostAddress: family === 4 ? '0.0.0.0' : '::', port: publicSsh.port, sourceCidrs });
        }
      }
    }
  }
  const sshScopes = publicSsh.kind === 'open' ? final : retained;
  if (bindings.some(binding => binding.exposure.protocol === 'tcp' && sshScopes.some(endpoint =>
    binding.exposure.hostPort === endpoint.port && (!binding.interfaces || binding.interfaces.includes(endpoint.interfaceName))
      && overlapsAddress(binding.exposure.hostAddress, endpoint.hostAddress)))
    || intent.kind === 'retainSsh' && native.openedPorts
      && renderMachineFirewallOpenPortPermitsV1(native.openedPorts).tcpPermits.some(permit => sshScopes.some(endpoint =>
        permit.port === endpoint.port && overlapsAddress(permit.hostAddress, endpoint.hostAddress))))
    return { status: 'review_required', reason: 'plan_changed' };
  const candidate = renderTransition(intent.caddy, workloads, final, native.openedPorts);
  return { status: 'ready', steps: [renderNativeFirewallTransitionStep(intent.caddy, workloads, retained, native.openedPorts),
    candidate.step], tcpPermits: candidate.tcpPermits, udpPermits: candidate.udpPermits };
}

/** One renderer for effect candidates and native carryability evidence. */
type TcpPermit = Readonly<{ hostAddress: string; port: number; interfaceName?: string }>;

export function renderNativeFirewallTransitionStep(caddy: MachineFirewallTransitionBindingsV1,
  workloads: readonly MachineFirewallPrivateWorkloadBindingsV1[], sshEndpoints: readonly SshEndpoint[],
  openedPorts?: MachineFirewallOpenPortsV1): Firewall {
  return renderTransition(caddy, workloads, sshEndpoints, openedPorts).step;
}

function renderTransition(caddy: MachineFirewallTransitionBindingsV1,
  workloads: readonly MachineFirewallPrivateWorkloadBindingsV1[], sshEndpoints: readonly SshEndpoint[], openedPorts?: MachineFirewallOpenPortsV1) {
    const tcpPermits: TcpPermit[] = [];
    const udpPermits: TcpPermit[] = [];
    const privateBindings = [...(caddy.privateBinding ? [caddy.privateBinding] : []), ...workloads.flatMap(item => item.bindings)];
    const exposures = [...readCaddyContainerFirewallExposures(caddy), ...workloads.flatMap(item => item.bindings.map(binding => binding.exposure))];
    const host = ['ct state established,related accept', 'iifname "lo" accept'];
    const forward = ['ct state established,related accept'];
    const permit = (exposure: (typeof exposures)[number], interfaceName?: string, source?: string) => {
      (exposure.protocol === 'tcp' ? tcpPermits : udpPermits).push({ hostAddress: exposure.hostAddress, port: exposure.hostPort, ...(interfaceName ? { interfaceName } : {}) });
      const family = isIP(exposure.hostAddress), ip = family === 4 ? 'ip' : 'ip6';
      const wildcard = exposure.hostAddress === '0.0.0.0' || exposure.hostAddress === '::';
      const arrived = `${interfaceName ? `iifname ${JSON.stringify(interfaceName)} ` : ''}${source ? `${ip} saddr ${source} ` : ''}`;
      const original = wildcard ? `meta nfproto ${family === 4 ? 'ipv4' : 'ipv6'}` : `ct original ${ip} daddr ${exposure.hostAddress}`;
      const destination = wildcard ? `meta nfproto ${family === 4 ? 'ipv4' : 'ipv6'}` : `${ip} daddr ${exposure.hostAddress}`;
      host.push(`${arrived}${destination} ${exposure.protocol} dport ${exposure.hostPort} accept`);
      forward.push(`${arrived}meta l4proto ${exposure.protocol} ${original} ct original proto-dst ${exposure.hostPort} accept`);
    };
    // Public is already the reviewed exposure intent. The default-route NIC
    // cannot redefine a concrete declared secondary-address binding as closed.
    for (const exposure of caddy.publicBindings ?? []) permit(exposure);
    for (const privateBinding of privateBindings) for (const source of privateBinding.sourceRanges) {
      if (isIP(source.split('/')[0]!) === isIP(privateBinding.exposure.hostAddress))
        permit(privateBinding.exposure, privateBinding.interfaceName, source);
    }
    for (const endpoint of sshEndpoints) for (const source of endpoint.sourceCidrs) {
      tcpPermits.push({ hostAddress: endpoint.hostAddress, port: endpoint.port, interfaceName: endpoint.interfaceName });
      const family = isIP(endpoint.hostAddress), ip = family === 4 ? 'ip' : 'ip6';
      const wildcard = endpoint.hostAddress === '0.0.0.0' || endpoint.hostAddress === '::';
      // The source expression already selects the family. nft removes a
      // redundant nfproto selector, which would fail exact owned-table proof.
      const destination = wildcard ? '' : `${ip} daddr ${endpoint.hostAddress} `;
      host.push(`iifname ${JSON.stringify(endpoint.interfaceName)} ${destination}${ip} saddr ${source} tcp dport ${endpoint.port} accept`);
    }
    // Machine closure is not a list of interfaces believed to be public.
    // Established/loopback/declared permits precede this one INPUT deny.
    if (openedPorts) {
      const permits = renderMachineFirewallOpenPortPermitsV1(openedPorts);
      host.push(...permits.host); forward.push(...permits.forward);
      tcpPermits.push(...permits.tcpPermits);
      udpPermits.push(...permits.udpPermits);
    }
    host.push('ct state new drop');
    // Supported Docker published-host traffic uses DNAT. Kernel connection
    // state remains correct across address changes/reboot without a retained
    // address projection. Ordinary source-NAT egress and direct inter-bridge
    // traffic do not match; no interface or host-address refresh is needed.
    forward.push('ct state new ct direction original ct status dnat drop');
    const chain = (name: string, rules: readonly string[]) => `  chain ${name} {\n    type filter hook ${name} priority filter - 10; policy accept;\n${rules.map(rule => `    ${rule}\n`).join('')}  }\n`;
    const step: Firewall = { id: nativeFirewallTransitionStepId, kind: 'firewall', exposures,
      rules: `table inet happier\ndelete table inet happier\ntable inet happier {\n${renderNativeFirewallOpenedPortsV1(openedPorts)}${renderNativeFirewallPrivateWorkloads(workloads)}${renderNativeFirewallCaddyBindings(caddy)}${chain('input', host)}${chain('forward', forward)}}\n` };
    return { step, tcpPermits, udpPermits };
}

/** Review consumes FINAL's permit projection, produced while rendering those same rules. */
export function reviewMachineFirewallClosureV1(intent: MachineFirewallTransitionIntentV1,
  native: MachineFirewallTransitionFactsV1, listeners: readonly NativeTcpListener[] | undefined = native.status === 'available' ? native.listeners : undefined): MachineFirewallClosureReviewV1 {
  const candidate = materializeMachineFirewallTransitionV1(intent, native);
  if (candidate.status !== 'ready') return candidate.requiredFact === 'unrepresentedFirewallPermits'
    ? { status: 'refused', code: 'unmanaged_firewall_permits', permits: native.status === 'unavailable' ? native.unrepresentedPermits ?? [] : [] }
    : { status: 'unknown', requiredFact: candidate.requiredFact ?? candidate.reason };
  if (!listeners) return { status: 'unknown', requiredFact: 'listeners' };
  const staysOpen: Extract<MachineFirewallClosureReviewV1, { status: 'closes' }>['staysOpen'] = [];
  const closes: typeof staysOpen = [];
  const planned = [...readCaddyContainerFirewallExposures(intent.caddy), ...(intent.privateWorkloadBindings?.bindings.map(binding => binding.exposure) ?? [])];
  const census = [...listeners];
  for (const exposure of planned) if (!census.some(listener => (listener.protocol ?? 'tcp') === exposure.protocol && listener.hostAddress === exposure.hostAddress && listener.port === exposure.hostPort))
    census.push({ protocol: exposure.protocol, hostAddress: exposure.hostAddress, port: exposure.hostPort, family: isIP(exposure.hostAddress) === 6 ? 6 : 4, ssh: false });
  for (const listener of census) {
    const address = listener.family === 6 ? new URL(`http://[${listener.hostAddress}]`).hostname.slice(1, -1) : listener.hostAddress;
    if (address.startsWith('127.') || address === '::1' || address.startsWith('::ffff:7f')) continue;
    const protocol = listener.protocol ?? 'tcp';
    const matches = (permit: TcpPermit) => permit.port === listener.port && isIP(permit.hostAddress) === listener.family
      && (!listener.interfaceName || !permit.interfaceName || listener.interfaceName === permit.interfaceName)
      && (permit.hostAddress === '0.0.0.0' || permit.hostAddress === '::' || listener.hostAddress === permit.hostAddress
        || listener.hostAddress === '0.0.0.0' || listener.hostAddress === '::');
    const bindingMatches = (binding: MachineFirewallTransitionBindingsV1['publicBindings']) => binding?.some(exposure =>
      exposure.protocol === protocol && matches({ hostAddress: exposure.hostAddress, port: exposure.hostPort }));
    const effectiveCaddy = transitionCaddyBindings(intent, native);
    const kind = listener.ssh && protocol === 'tcp' ? 'ssh' as const
      : bindingMatches(readCaddyContainerFirewallExposures(effectiveCaddy)) ? 'caddy' as const
      : bindingMatches(replaceNativeFirewallPrivateWorkloads(native.status === 'available' ? native.privateWorkloadBindings ?? [] : [], intent.privateWorkloadBindings).flatMap(item => item.bindings.map(binding => binding.exposure))) ? 'privateWorkload' as const
      : native.status === 'available' && native.openedPorts && renderMachineFirewallOpenPortPermitsV1(native.openedPorts)[protocol === 'tcp' ? 'tcpPermits' : 'udpPermits'].some(matches) ? 'openedPort' as const
      : 'hostService' as const;
    const endpoint = { protocol, hostAddress: listener.hostAddress, port: listener.port, kind, ...(listener.name ? { name: listener.name } : {}) };
    ((protocol === 'tcp' ? candidate.tcpPermits : candidate.udpPermits).some(matches) ? staysOpen : closes).push(endpoint);
  }
  const turnsOn = native.status === 'available' && native.ownedTable === 'absent';
  return turnsOn || closes.length ? { status: 'closes', turnsOn, staysOpen, closes } : { status: 'noChange' };
}
