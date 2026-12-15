import { MachineReachabilityInspectInputV1Schema } from '@happier-dev/protocol/machines/reachability/actionsV1';
import { describe, expect, it } from 'vitest';
import * as owner from './nativeFirewallTransition.js';
import { MachineFirewallClosureReviewV1Schema } from '@happier-dev/protocol/machines/setup/machineFirewallV1';
import type { MachineFirewallTransitionIntentV1, MachineFirewallTransitionFactsV1 } from '@happier-dev/protocol/machines/setup/machineFirewallV1';
const intent: MachineFirewallTransitionIntentV1 = { v: 1, kind: 'preserveSsh', caddy: {}, publicSsh: { kind: 'closed' } };
const native: MachineFirewallTransitionFactsV1 = { status: 'available', ownedTable: 'absent', externalInterfaces: ['eth0'], privateInterfaces: [], retainedSshEndpoints: [] };
const listeners = [{ hostAddress: '0.0.0.0', port: 8080, family: 4 as const, ssh: false },
  { hostAddress: '127.0.0.1', port: 9000, family: 4 as const, ssh: false }];
describe('closure review from the transition owner', () => {
  it('reports closed listeners without treating loopback as public closure', () => {
    expect(MachineFirewallClosureReviewV1Schema.parse(owner.reviewMachineFirewallClosureV1(intent, native, listeners)))
      .toEqual({ status: 'closes', turnsOn: true, staysOpen: [], closes: [{ protocol: 'tcp', hostAddress: '0.0.0.0', port: 8080, kind: 'hostService' }] });
  });
  it('reports no change when all external listeners retain permits', () => {
    expect(owner.reviewMachineFirewallClosureV1(intent, { ...native, ownedTable: 'present', openedPorts: { tcp: ['8080'] } }, listeners)).toEqual({ status: 'noChange' });
  });
  it('carries the native unmanaged refusal and unavailable facts', () => {
    expect(owner.reviewMachineFirewallClosureV1(intent, { status: 'unavailable', requiredFact: 'unrepresentedFirewallPermits' }, listeners))
      .toEqual({ status: 'refused', permits: [], code: 'unmanaged_firewall_permits' });
    expect(owner.reviewMachineFirewallClosureV1(intent, { status: 'unavailable', requiredFact: 'sshListeners' }, listeners))
      .toEqual({ status: 'unknown', requiredFact: 'sshListeners' });
  });
});

 it('uses the materialized FINAL rather than the observed SSH permits', () => {
   const ssh = { hostAddress: '0.0.0.0', port: 22, family: 4 as const, ssh: true };
   const facts = { ...native, retainedSshEndpoints: [{ interfaceName: 'eth0', hostAddress: ssh.hostAddress, port: 22, sourceCidrs: ['0.0.0.0/0'] }] };
   expect(owner.reviewMachineFirewallClosureV1({ ...intent, kind: 'retainSsh' }, facts, [ssh])).toMatchObject({ status: 'closes', turnsOn: true, closes: [expect.objectContaining({ port: 22, kind: 'ssh' })] });
   expect(owner.reviewMachineFirewallClosureV1(intent, { ...facts, ownedTable: 'present' }, [ssh])).toEqual({ status: 'noChange' });
 });

it('accepts a planned-share read without a posture mutation', () => {
  expect(MachineReachabilityInspectInputV1Schema.parse({ machineId: 'machine', plannedShare: intent })).toHaveProperty('plannedShare', intent);
});

it('reads the protected native listener projection when callers do not supply a separate census', () => {
  expect(owner.reviewMachineFirewallClosureV1(intent, { ...native, listeners: listeners.map(listener => ({ ...listener, protocol: 'tcp' as const })) })).toMatchObject({ status: 'closes', closes: [expect.objectContaining({ port: 8080 })] });
  expect(owner.reviewMachineFirewallClosureV1(intent, native)).toEqual({ status: 'unknown', requiredFact: 'listeners' });
});

it('reviews UDP from FINAL permits and planned Domain ports even before Caddy exists', () => {
 const udp = { protocol: 'udp' as const, hostAddress: '0.0.0.0', port: 27015, family: 4 as const, ssh: false };
 const domain = { ...intent, caddy: { publicBindings: [80, 443].map(port => ({ requirementId: `domain-${port}`, protocol: 'tcp' as const, hostAddress: '0.0.0.0', hostPort: port, exposure: 'public' as const })) } };
 const census = [udp, ...[80,443].map(port => ({ protocol: 'tcp' as const, hostAddress: '0.0.0.0', port, family: 4 as const, ssh: false }))];
 expect(owner.reviewMachineFirewallClosureV1(domain, { ...native, listeners: census })).toMatchObject({ status: 'closes', turnsOn: true, closes: [expect.objectContaining({ protocol: 'udp', port: 27015 })], staysOpen: [expect.objectContaining({ port: 80, kind: 'caddy' }), expect.objectContaining({ port: 443, kind: 'caddy' })] });
 expect(owner.reviewMachineFirewallClosureV1(domain, { ...native, openedPorts: { tcp: ['80'], udp: ['27015'] }, listeners: census })).toMatchObject({ status: 'closes', turnsOn: true, closes: [], staysOpen: expect.arrayContaining([expect.objectContaining({ protocol: 'udp', port: 27015, kind: 'openedPort' })]) });
});

it('keeps the planned Domain permits when the protected Caddy observation is empty', () => {
 const domain = { ...intent, caddyObservation: { privateNetworks: [] }, caddy: { publicBindings: [80,443].map(port => ({ requirementId: `domain-${port}`, protocol: 'tcp' as const, hostAddress: '0.0.0.0', hostPort: port, exposure: 'public' as const })) } };
 expect(owner.reviewMachineFirewallClosureV1(domain, { ...native, caddy: { status: 'ready', bindings: {} }, listeners: [] })).toMatchObject({ status: 'closes', turnsOn: true, closes: [], staysOpen: [expect.objectContaining({ port: 80 }), expect.objectContaining({ port: 443 })] });
});
it('distinguishes existing-firewall closure from turning it on', () => {
 expect(owner.reviewMachineFirewallClosureV1(intent, { ...native, ownedTable: 'present', listeners: [{ protocol: 'udp', hostAddress: '0.0.0.0', port: 51820, family: 4, ssh: false }] })).toEqual({ status: 'closes', turnsOn: false, staysOpen: [], closes: [{ protocol: 'udp', hostAddress: '0.0.0.0', port: 51820, kind: 'hostService' }] });
});
