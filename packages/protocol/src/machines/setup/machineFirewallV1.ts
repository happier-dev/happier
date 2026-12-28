import '../../zodRuntimePolicy.js';
import { z } from 'zod';
import { z as mini } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { DeploymentDomainCaddyFailureDetailsV1Schema } from '../../deployments/deploymentDomainCaddyFailureV1.js';
import { MachinePrivateNetworkObservationV1Schema } from '../../plugins/contributions/machinePrivateNetworks.js';
import { zodSchemaToJsonSchemaObject } from '../../actions/actionInputJsonSchema.js';
import { PluginJsonSchemaV2Schema, type PluginJsonSchemaV2 } from '../../plugins/contributions/jsonSchema.js';

/** Moved without validation changes from machineRecipeV1. This leaf has no
 * recipe, posture or provider dependency, so both callers share one schema. */
const exposureFields = () => ({ requirementId: z.string().min(1), hostAddress: z.union([z.ipv4(), z.ipv6()]),
    hostPort: z.number().int().min(1).max(65535), protocol: z.enum(['tcp', 'udp']),
    containerPort: z.number().int().min(1).max(65535).optional() });
const privateExposure = () => z.object({ ...exposureFields(), exposure: z.literal('privateNetwork'),
  providerId: z.string().min(1), networkIdentity: z.string().min(1) }).strict();
export const MachineFirewallExposureV1Schema = lazyZodSchema(() => {
  return z.union([
    privateExposure(),
    z.object({ ...exposureFields(), exposure: z.enum(['public', 'loopback']) }).strict(),
  ]);
});

/** The same closed exposure grammar for cold recipe input declarations. */
export function getMachineFirewallExposureInputSchemaV1(): PluginJsonSchemaV2 {
  return PluginJsonSchemaV2Schema.parse(zodSchemaToJsonSchemaObject(MachineFirewallExposureV1Schema, { target: 'draft-7' }));
}

/** Moved without validation changes from machineReachabilityPostureV1. */
export const MachinePublicSshV1Schema = lazyZodSchema(() => mini.discriminatedUnion('kind', [
  mini.strictObject({ kind: mini.literal('closed') }),
  mini.strictObject({ kind: mini.literal('open'), port: mini.number().check(mini.int(), mini.minimum(1), mini.maximum(65_535)),
    sourceCidrs: mini.array(mini.union([mini.cidrv4(), mini.cidrv6()])).check(mini.minLength(1)) }),
]));

/** Canonical P20 declaration operands, shared by the reviewed reachability
 * basis and root CHECK. It contains neither guessed native facts nor rules. */
export const MachineCaddyPrivateBindingV1Schema = lazyZodSchema(() => z.object({
  exposure: MachineFirewallExposureV1Schema, interfaceName: z.string().min(1),
  sourceRanges: z.array(z.union([z.cidrv4(), z.cidrv6()])),
}).strict());
export type MachineCaddyPrivateBindingV1 = z.infer<typeof MachineCaddyPrivateBindingV1Schema>;
export const MachineFirewallTransitionBindingsV1Schema = lazyZodSchema(() => z.object({
  publicBindings: z.array(MachineFirewallExposureV1Schema).optional(),
  privateBinding: MachineCaddyPrivateBindingV1Schema.optional(),
}).strict());
export type MachineFirewallTransitionBindingsV1 = z.infer<typeof MachineFirewallTransitionBindingsV1Schema>;
/** Host-captured scope for the existing protected Caddy CHECK. */
export const MachineCaddyFirewallObservationInputV1Schema = lazyZodSchema(() => z.object({
  privateNetworks: z.array(MachinePrivateNetworkObservationV1Schema),
  /** What Caddy serves in a Docker of the daemon's own user, which root's Docker does not know. */
  daemonBindings: MachineFirewallTransitionBindingsV1Schema.optional(),
  /** That Docker is rootless, so its answer counts even when it serves nothing. */
  daemonRootless: z.literal(true).optional(),
  /** The ports of the Home this daemon uses. A program that listens there may be that Home. */
  homePorts: z.array(z.number().int().min(1).max(65535)).optional(),
  /** Private shares that are served now, for a firewall that is being turned on. */
  privateWorkloads: z.array(MachineFirewallPrivateWorkloadBindingsV1Schema).optional(),
}).strict());
export type MachineCaddyFirewallObservationInputV1 = z.infer<typeof MachineCaddyFirewallObservationInputV1Schema>;
/** The same native Caddy observation is carried by the existing protected CHECK. */
export const MachineCaddyFirewallObservationV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.object({ status: z.literal('ready'), bindings: MachineFirewallTransitionBindingsV1Schema }).strict(),
  z.object({ status: z.literal('unavailable'),
    reason: z.enum(['required_fact_unavailable', 'foreign_effect_conflict', 'private_scope_unenforceable']),
    details: z.optional(DeploymentDomainCaddyFailureDetailsV1Schema) }).strict(),
]));
export type MachineCaddyFirewallObservationV1 = z.infer<typeof MachineCaddyFirewallObservationV1Schema>;

/** An explicit private publication for one Environment. The native writer
 * retains other Environments; an empty list withdraws this Environment's permits. */
export const MachineFirewallPrivateWorkloadBindingsV1Schema = lazyZodSchema(() => z.object({
  environmentId: z.string().min(1),
  bindings: z.array(z.object({
    exposure: privateExposure(),
    interfaceName: z.string().min(1), sourceRanges: z.array(z.union([z.cidrv4(), z.cidrv6()])),
  }).strict()),
}).strict());
export type MachineFirewallPrivateWorkloadBindingsV1 = z.infer<typeof MachineFirewallPrivateWorkloadBindingsV1Schema>;

/** Reviewed SSH transition versus Domain reconciliation:
 * A retains every observed SSH endpoint exactly. preserveSsh keeps those same
 * scopes in FINAL, regardless of the declared posture. Only retainSsh
 * applies an explicitly reviewed publicSsh change: closed removes the retained
 * scopes, while open additionally ensures its scalar on a fresh firewall.
 * Protected native facts may be unknown until the one approved root CHECK. */
export const MachineFirewallTransitionIntentV1Schema = lazyZodSchema(() => mini.strictObject({
  v: mini.literal(1), kind: mini.enum(['retainSsh', 'preserveSsh']),
  caddy: MachineFirewallTransitionBindingsV1Schema,
  caddyObservation: mini.optional(MachineCaddyFirewallObservationInputV1Schema),
  privateWorkloadBindings: mini.optional(MachineFirewallPrivateWorkloadBindingsV1Schema),
  publicSsh: MachinePublicSshV1Schema,
}));
export type MachineFirewallTransitionIntentV1 = mini.infer<typeof MachineFirewallTransitionIntentV1Schema>;

/** One browser-safe shape for native CHECK facts, the shared boundary reader
 * and Inspect's protected-facts presentation. Native readiness is separate. */
export const MachineFirewallTransitionFactsV1Schema = lazyZodSchema(() => {
  const name = z.string().min(1);
  const address = z.union([z.ipv4(), z.ipv6()]);
  const endpoint = z.object({ interfaceName: name, hostAddress: address,
    port: z.number().int().min(1).max(65535), sourceCidrs: z.array(z.union([z.cidrv4(), z.cidrv6()])),
  }).strict().refine(value => value.sourceCidrs.every(source => source.includes(':') === value.hostAddress.includes(':')));
  return z.discriminatedUnion('status', [
    z.object({ status: z.literal('available'), ownedTable: z.enum(['absent', 'present']), externalInterfaces: z.array(name),
      privateInterfaces: z.array(z.object({ providerId: name, networkIdentity: name, hostAddress: address, interfaceName: name }).strict()),
      retainedSshEndpoints: z.array(endpoint),
      openedPorts: MachineFirewallOpenPortsV1Schema.optional(),
      keptPorts: MachineFirewallKeptPortsV1Schema.optional(),
      privateWorkloadBindings: z.array(MachineFirewallPrivateWorkloadBindingsV1Schema).optional(),
      caddy: MachineCaddyFirewallObservationV1Schema.optional(),
    }).strict(),
    z.object({ status: z.literal('unavailable'), requiredFact: name, remedy: name.optional(),
      caddy: MachineCaddyFirewallObservationV1Schema.optional() }).strict(),
  ]);
});
export type MachineFirewallTransitionFactsV1 = z.infer<typeof MachineFirewallTransitionFactsV1Schema>;
/** Public SSH needs an external listener with at least one permitted source. */
export function selectPublicSshEndpointsV1(facts: Extract<MachineFirewallTransitionFactsV1, { status: 'available' }>) {
  return facts.retainedSshEndpoints.filter(endpoint =>
    facts.externalInterfaces.includes(endpoint.interfaceName) && endpoint.sourceCidrs.length > 0);
}

export const MachineFirewallReviewFactsV1Schema = lazyZodSchema(() => z.union([
  MachineFirewallTransitionFactsV1Schema,
  z.object({ status: z.literal('readWhenApproved') }).strict(),
]));
export type MachineFirewallReviewFactsV1 = z.infer<typeof MachineFirewallReviewFactsV1Schema>;

const portPattern = '^(?:[1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5])$';
/** The guided Firewall form: the ports a person opens, as typed, and who may reach them. */
export const MachineFirewallOpenPortsV1Schema = lazyZodSchema(() => {
  const ports = z.array(z.string().regex(new RegExp(portPattern)));
  return z.object({ tcp: ports.min(1), udp: ports.optional(),
    from: z.array(z.union([z.cidrv4(), z.cidrv6()])).optional() }).strict();
});
export type MachineFirewallOpenPortsV1 = z.infer<typeof MachineFirewallOpenPortsV1Schema>;
/** Ports that stay open without anyone having opened them: a Home's and WireGuard's on this computer.
 * `ssh` are the ports where SSH answers everywhere; closing or limiting SSH ends them. */
const MachineFirewallKeptPortsV1Schema = lazyZodSchema(() => {
  const ports = z.array(z.number().int().min(1).max(65535));
  return z.object({ tcp: ports, udp: ports, ssh: ports.optional() }).strict();
});
export type MachineFirewallKeptPortsV1 = z.infer<typeof MachineFirewallKeptPortsV1Schema>;
type MachineFirewallExposureV1 = z.infer<typeof MachineFirewallExposureV1Schema>;

/** The open-ports input schema a recipe declares; the same grammar the renderer parses. */
export function getMachineFirewallOpenPortsInputSchemaV1(): PluginJsonSchemaV2 {
  return PluginJsonSchemaV2Schema.parse(zodSchemaToJsonSchemaObject(MachineFirewallOpenPortsV1Schema, { target: 'draft-7' }));
}

/** What every table lets in first. A DHCPv6 server answers a question that went to a group address,
 * so its answer is no established connection, and without it the computer loses its IPv6 address. */
export const machineFirewallHostBaseRulesV1 = ['ct state established,related accept', 'iifname "lo" accept',
  'ip6 saddr fe80::/10 udp dport 546 accept'] as const;

/**
 * The one lowering from opened ports to the owned table the native firewall owner stages verbatim. Rule shapes are
 * the reachability transition's own (established/loopback first, one permit per port and source, then the one
 * INPUT deny and the DNAT FORWARD deny that covers Docker-published ports), so nothing here is a second policy.
 * Exposures are the review's facts: each opened port is reachable from outside, from the listed sources or anywhere.
 */
export function renderMachineFirewallOpenPortsV1(value: unknown): Readonly<{ rules: string; exposures: MachineFirewallExposureV1[] }> {
  const open = MachineFirewallOpenPortsV1Schema.parse(value);
  const { host: permits, forward: forwarded, opened } = renderMachineFirewallOpenPortPermitsV1(open);
  const host = [...machineFirewallHostBaseRulesV1, ...permits];
  const forward = ['ct state established,related accept', ...forwarded];
  host.push('ct state new drop');
  forward.push('ct state new ct direction original ct status dnat drop');
  const chain = (name: string, rules: readonly string[]) => `  chain ${name} {\n    type filter hook ${name} priority filter - 10; policy accept;\n${rules.map(rule => `    ${rule}\n`).join('')}  }\n`;
  return {
    rules: `table inet happier\ndelete table inet happier\ntable inet happier {\n${renderNativeFirewallOpenedPortsV1(open)}${chain('input', host)}${chain('forward', forward)}}\n`,
    exposures: opened.map(({ protocol, port }) => ({ requirementId: `open-${protocol}-${port}`, hostAddress: '0.0.0.0',
      hostPort: port, protocol, exposure: 'public' as const })),
  };
}

const firewallEndpoint = () => z.object({ protocol: z.enum(['tcp', 'udp']), port: z.number().int().min(1).max(65535),
  /** The program or container that uses the port. */
  name: z.string().optional() }).strict();
/** What a reviewed firewall does to the ports that are open now. Shown beside the
 * plan, never part of what is approved: a program may start or stop meanwhile. */
export const MachineFirewallClosureReviewV1Schema = lazyZodSchema(() => z.object({
  staysOpen: z.array(firewallEndpoint()), closes: z.array(firewallEndpoint()) }).strict());
export type MachineFirewallClosureReviewV1 = z.infer<typeof MachineFirewallClosureReviewV1Schema>;

/** Both the recipe and transition render these exact permits. */
export function renderMachineFirewallOpenPortPermitsV1(open: MachineFirewallKeptPortsV1 & { from?: undefined } | MachineFirewallOpenPortsV1) {
  const sorted = (ports: readonly (string | number)[] | undefined) => [...new Set((ports ?? []).map(Number))].sort((a, b) => a - b);
  const opened = [...sorted(open.tcp).map(port => ({ protocol: 'tcp' as const, port })),
    ...sorted(open.udp).map(port => ({ protocol: 'udp' as const, port }))];
  const sources = [...new Set(open.from ?? [])];
  const host: string[] = [];
  const forward: string[] = [];
  const tcpPermits: { hostAddress: string; port: number }[] = [];
  const udpPermits: { hostAddress: string; port: number }[] = [];
  for (const { protocol, port } of opened) {
    if (sources.length === 0) for (const family of ['ipv4', 'ipv6']) {
      (protocol === 'tcp' ? tcpPermits : udpPermits).push({ hostAddress: family === 'ipv4' ? '0.0.0.0' : '::', port });
      host.push(`meta nfproto ${family} ${protocol} dport ${port} accept`);
      forward.push(`meta l4proto ${protocol} meta nfproto ${family} ct original proto-dst ${port} accept`);
    }
    // The source expression already selects the family; nft drops a redundant nfproto selector.
    for (const source of sources) {
      const ip = source.includes(':') ? 'ip6' : 'ip';
      (protocol === 'tcp' ? tcpPermits : udpPermits).push({ hostAddress: ip === 'ip' ? '0.0.0.0' : '::', port });
      host.push(`${ip} saddr ${source} ${protocol} dport ${port} accept`);
      forward.push(`${ip} saddr ${source} meta l4proto ${protocol} ct original proto-dst ${port} accept`);
    }
  }
  return { host, forward, opened, tcpPermits, udpPermits };
}
const openedPortsMarker = '  # happier-opened-ports ';
export function renderNativeFirewallOpenedPortsV1(open: MachineFirewallOpenPortsV1 | undefined): string {
  return open ? `${openedPortsMarker}${JSON.stringify(open)}\n` : '';
}
/** Read only from the native owner's protected, reconciled saved rules. */
export function readMachineFirewallOpenedPortsV1(rules: string): MachineFirewallOpenPortsV1 | undefined {
  const lines = rules.split('\n').filter(line => line.startsWith(openedPortsMarker));
  if (!lines.length) return undefined;
  if (lines.length !== 1) throw new Error('Invalid opened-port declarations');
  return MachineFirewallOpenPortsV1Schema.parse(JSON.parse(lines[0]!.slice(openedPortsMarker.length)));
}
const keptPortsMarker = '  # happier-kept-ports ';
/** They stay with the rules, so that a later writer keeps them without having to find a Home or a tunnel again. */
export function renderNativeFirewallKeptPortsV1(kept: MachineFirewallKeptPortsV1 | undefined): string {
  return kept ? `${keptPortsMarker}${JSON.stringify(kept)}\n` : '';
}
/** Read only from the native owner's protected, reconciled saved rules. */
export function readMachineFirewallKeptPortsV1(rules: string): MachineFirewallKeptPortsV1 | undefined {
  const line = rules.split('\n').find(value => value.startsWith(keptPortsMarker));
  return line ? MachineFirewallKeptPortsV1Schema.parse(JSON.parse(line.slice(keptPortsMarker.length))) : undefined;
}
