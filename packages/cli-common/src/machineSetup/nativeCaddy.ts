import type { MachineRecipeStepV1, MachineSetupApplyResultV1 } from './index.js';
import { createCaddyContainerSetupDeclarations, nativeCaddyProfile, resolveCaddyHostPaths } from './caddyDeclarations.js';
import { dockerEnginePresenceCheck } from './dockerEngine.js';
import { parseNativeDockerEngineInfo } from './nativeDockerEngine.js';
export { nativeCaddyProfile } from './caddyDeclarations.js';
import { runMachineSetupNativeCommand, type MachineSetupNativeCommand, type MachineSetupNativeCommandResult } from './nativeBackend.js';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { readFile } from 'node:fs/promises';
import { watch } from 'node:fs';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import type { MachinePrivateNetworkObservationV1 } from '@happier-dev/protocol/plugins/contributions/accessProviders';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { checkCaddyPublishedPortConflicts } from './nativeCaddyPorts.js';
import type { DeploymentDomainCaddyRequiredFactV1, DeploymentDomainCaddyFailureV1 } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import type { DeploymentDomainCaddyFailureDetailsV1 } from '@happier-dev/protocol/deployments/deploymentDomainFailureV1';
import type { MachineCaddyFirewallObservationInputV1, MachineCaddyFirewallObservationV1, MachineCaddyPrivateBindingV1 } from '@happier-dev/protocol/machines/setup/machineFirewallV1';

export type NativeCaddyFirewallExposure = NonNullable<Extract<MachineRecipeStepV1, { kind: 'firewall' }>['exposures']>[number];
export type NativeCaddySetupInput = Readonly<{
    dockerHost?: string; containerName: string;
    /** Host paths; setup registers the admin bind directory with the boot owner. */
    stateDirectory: string; adminDirectory: string;
    daemonGroup: string; daemonGroupId: number; rootlessDaemonUsername?: string; initialConfig: string; originPort: number;
    routedNetworks: readonly string[];
    privateBinding?: Readonly<Omit<MachineCaddyPrivateBindingV1, 'sourceRanges'> & { sourceRanges: readonly string[] }>;
    publicBindings?: readonly NativeCaddyFirewallExposure[];
}>;
export type NativeCaddyContainerResult = Readonly<{ status: 'ready'; containerId: string }>
    | Readonly<{ status: 'needs_setup' }>
    | Readonly<{ status: 'unavailable'; reason: 'foreign_effect_conflict' | 'required_fact_unavailable' | 'private_scope_unenforceable' | 'native_effect_failed'; details?: NativeCaddyFailureDetails }>;
type NativeCaddyFailureDetails = Readonly<DeploymentDomainCaddyFailureDetailsV1>;
const caddyFactRemedies = {
    caddyContainer: 'Restore access to the selected Docker engine and inspect the owned Caddy container before retrying.',
    caddyMountedSeed: 'Restore daemon-group read access to the owned Caddy seed and its mounted state directory before retrying.',
    caddyAdminSocket: 'Configure the owned Caddy admin API on its mounted Unix socket, with daemon-group access, before retrying.',
    caddyAdminConfig: 'Check Caddy startup and daemon-group access to its mounted Unix admin socket. Retry the Domain action after Caddy serves its live configuration; preserve the owned container for reconciliation.',
    caddyPublishedBindings: 'Restore Docker observation of the owned Caddy TCP publications before retrying.',
    caddyListeners: 'Inspect the live Caddy HTTP listener configuration before retrying.',
    caddyRoutedNetworks: 'Restore the deployed workload network observation before retrying Caddy setup.',
} satisfies Record<DeploymentDomainCaddyRequiredFactV1, string>;
function caddyFactUnavailable(requiredFact: keyof typeof caddyFactRemedies, error?: unknown) {
    const code = typeof error === 'string' ? error : object(error)?.code;
    const errorCode = typeof code === 'string' && /^(?:E[A-Z]+|HTTP_\d{3})$/.test(code) ? code : undefined;
    return { status: 'unavailable' as const, reason: 'required_fact_unavailable' as const, details: {
        requiredFact,
        failure: { kind: 'native_observation_unavailable' as const, reason: 'required_fact_unavailable' as const,
            requiredFact, ...(errorCode ? { errorCode } : {}) },
        remedy: `Required fact ${requiredFact} is unavailable. ${caddyFactRemedies[requiredFact]}`,
    } };
}
function caddyCreateFailure(stderr: string): Readonly<{ errorCode: string; remedy: string }> | undefined {
    if (/^Error response from daemon: invalid mount config for type "bind": bind source path does not exist: /m.test(stderr)) {
        return { errorCode: 'ENOENT', remedy: 'Restore the Caddy bind sources in the selected Docker engine’s filesystem view, then retry.' };
    }
    if (/^Error response from daemon: invalid mount config for type "bind": stat [^\r\n]+: permission denied\s*$/m.test(stderr)) {
        return { errorCode: 'EACCES', remedy: 'Restore the selected Docker engine’s access to the Caddy bind sources, then retry.' };
    }
    if (/^Error response from daemon: Conflict\. The container name [^\r\n]+ is already in use by container /m.test(stderr)) {
        return { errorCode: 'EEXIST', remedy: 'Inspect the container using the reserved Caddy name on the selected Docker engine and resolve the conflict before retrying.' };
    }
}

/** Native output can contain credentials or workload content. Keep classified
 * causes and fixed remedies, plus the operation and numeric exit status. */
function caddyEffectFailed(phase: NonNullable<DeploymentDomainCaddyFailureV1['nativeCommand']>['phase'], result: MachineSetupNativeCommandResult,
    state?: unknown): Extract<NativeCaddyContainerResult, { status: 'unavailable' }> {
    const container = object(state);
    const containerExitCode = container?.ExitCode;
    const nativeError = typeof container?.Error === 'string' && container.Error ? container.Error : result.stderr;
    const createFailure = phase === 'create' ? caddyCreateFailure(nativeError) : undefined;
    const portInUse = !createFailure && /port is already allocated|address already in use/i.test(nativeError);
    const portText = portInUse ? /(?:Bind for \S+:|bind: \S+:)(\d+)\b/i.exec(nativeError)?.[1] : undefined;
    const port = portText === undefined ? undefined : Number(portText);
    return { status: 'unavailable', reason: 'native_effect_failed', details: {
        failure: { kind: 'native_effect_failed', reason: 'native_effect_failed', requiredFact: 'caddyAdminConfig',
            stepId: `caddy-container-${phase}`, nativeCommand: { command: 'docker', phase, exitCode: result.code },
            ...(createFailure ? { errorCode: createFailure.errorCode } : {}),
            ...(typeof containerExitCode === 'number' && Number.isInteger(containerExitCode) ? { containerExitCode } : {}),
            ...(portInUse || container?.Error ? { containerError: portInUse ? 'port_in_use' : 'container_start_failed' } : {}),
            ...(port !== undefined && port >= 1 && port <= 65535 ? { port } : {}),
        },
        remedy: portInUse ? `Caddy cannot bind${port === undefined ? ' a public port' : ` TCP port ${port}`}. Use Tunnel ingress or stop the other proxy, then retry.`
            : createFailure?.remedy ?? 'Inspect Caddy startup and Docker status, correct the failing native step, then retry; preserve its owned state for reconciliation.',
    } };
}
/** Telemetry-only Caddy routes reach the collector relay by network alias.
 * Docker refuses network-scoped aliases on its default bridge, so Caddy joins
 * this owned user-defined network instead; Docker retains it across restarts. */
export const nativeCaddyTelemetryNetwork = 'happier-caddy-telemetry';
export const nativeCaddyImage = 'docker.io/library/caddy@sha256:c3d7ee5d2b11f9dc54f947f68a734c84e9c9666c92c88a7f30b9cba5da182adb';
export function createNativeCaddySetupInput(input: Readonly<{
    daemonGroup: string; daemonGroupId: number; rootlessDaemonUsername?: string; routedNetworks: readonly string[]; initialConfig: string;
    bindings: Pick<NativeCaddySetupInput, 'privateBinding' | 'publicBindings'>;
}>): NativeCaddySetupInput {
    const profile = nativeCaddyProfile;
    const rootless = input.rootlessDaemonUsername;
    return { containerName: profile.containerName, ...resolveCaddyHostPaths({ rootlessDaemonUsername: rootless }),
        daemonGroup: input.daemonGroup, daemonGroupId: input.daemonGroupId,
        ...(rootless ? { rootlessDaemonUsername: rootless } : {}),
        originPort: profile.portRequirement.containerPort, routedNetworks: input.routedNetworks, ...input.bindings,
        initialConfig: input.initialConfig,
    };
}

export function createCaddyContainerSetupSteps(input: NativeCaddySetupInput,
    options: Readonly<{ previousInitialConfig?: string }> = {}): MachineRecipeStepV1[] {
    return createCaddyContainerSetupDeclarations({ ...input, stateRootDirectory: dirname(input.stateDirectory),
        ...(options.previousInitialConfig !== undefined ? {
            expectedContentDigest: createHash('sha256').update(options.previousInitialConfig).digest('hex'),
        } : {}),
    }).map(step => 'path' in step ? { ...step, path: join(step.path) } : step);
}
/** Declarations for the existing firewall owner, never evidence of enforcement. */
export function readCaddyContainerFirewallExposures(input: Pick<NativeCaddySetupInput, 'publicBindings' | 'privateBinding'>): NativeCaddyFirewallExposure[] {
    return [...(input.privateBinding ? [input.privateBinding.exposure] : []), ...(input.publicBindings ?? [])];
}

export function createNativeCaddyBindings(input: Readonly<{ originPort: number; exposures: readonly NativeCaddyFirewallExposure[];
    privateNetworks: readonly MachinePrivateNetworkObservationV1[] }>): Readonly<{ status: 'ready'; privateBinding?: NativeCaddySetupInput['privateBinding']; publicBindings: readonly NativeCaddyFirewallExposure[] }>
    | Readonly<{ status: 'unavailable'; reason: 'private_scope_unenforceable' | 'required_fact_unavailable' }> {
    const publicBindings = input.exposures.filter(exposure => exposure.exposure === 'public');
    if (publicBindings.some(exposure => (exposure.containerPort ?? exposure.hostPort) === input.originPort)) {
        return { status: 'unavailable', reason: 'private_scope_unenforceable' };
    }
    const privateExposures = input.exposures.filter(exposure => exposure.exposure === 'privateNetwork');
    if (!privateExposures.length) return { status: 'ready', publicBindings };
    // The setup owner's one selected private binding cannot represent several
    // different reviewed binds. Refuse ambiguity instead of dropping a bind.
    if (privateExposures.length !== 1) return { status: 'unavailable', reason: 'private_scope_unenforceable' };
    const exposure = privateExposures[0]!;
    const network = input.privateNetworks.find(network => network.state === 'ready'
        && privateProviderId(network) === exposure.providerId && network.networkIdentity === exposure.networkIdentity
        && network.addresses.includes(exposure.hostAddress));
    if ((exposure.containerPort ?? exposure.hostPort) !== input.originPort || exposure.protocol !== 'tcp'
        || !network?.interfaceName || !network.sourceRanges.length || ['0.0.0.0', '::'].includes(exposure.hostAddress)) {
        return { status: 'unavailable', reason: 'private_scope_unenforceable' };
    }
    return { status: 'ready', publicBindings, privateBinding: {
        exposure, interfaceName: network.interfaceName, sourceRanges: network.sourceRanges,
    } };
}

export type NativeCaddyPublishedEndpoint = Readonly<{ hostAddress: string; hostPort: number; containerPort: number }>;
export type NativeCaddyAdminExchange = (request: Readonly<{
    method: 'GET' | 'PUT' | 'PATCH' | 'DELETE'; path: string; value?: unknown; etag?: string; signal?: AbortSignal;
}>) => Promise<Readonly<{ status: number; value?: unknown; etag?: string }>>;
export type NativeCaddyServerObservation = Readonly<{
    serverId: string; listen: readonly string[]; tls: boolean; automaticHttpsDisabled: boolean;
    endpoints: readonly NativeCaddyPublishedEndpoint[];
}>;
export type NativeCaddyObservationResult = Readonly<{
    status: 'ready'; containerId: string; containerName: string; adminSocketPath: string;
    networkNames: readonly string[]; servers: readonly NativeCaddyServerObservation[];
    /** Plain listeners reachable by a connector on the observed primary network. */
    containerOrigins?: readonly Readonly<{ serverId: string; networkName: string; service: string }>[];
    privateOrigins?: readonly Readonly<{ serverId: string; endpoint: string; network: MachinePrivateNetworkObservationV1 }>[];
}> | Readonly<{ status: 'needs_setup' }> | Readonly<{ status: 'stopped'; containerId: string;
    publicBindings?: readonly NativeCaddyFirewallExposure[]; }>
    | Readonly<{ status: 'unavailable'; reason: 'required_fact_unavailable' | 'foreign_effect_conflict'; details?: NativeCaddyFailureDetails }>;
type NativeOptions = Readonly<{ run?: (command: MachineSetupNativeCommand) => Promise<MachineSetupNativeCommandResult>; signal?: AbortSignal }>;
type ContainerInput = Readonly<{ dockerHost?: string; containerName?: string }>;

/** Caddy v2.10.2 reads non-TTY stdin through LF and removes only that LF.
 * The admitted owned container supplies bcrypt defaults; no secret enters argv. */
export async function hashNativeCaddyPassword(input: Readonly<{ dockerHost?: string; containerId: string; password: string }>,
    options: NativeOptions = {}): Promise<Readonly<{ status: 'ready'; bcryptHash: string }>
    | Readonly<{ status: 'unavailable'; reason: 'domain_credential_unavailable' | 'native_effect_failed' }>> {
    options.signal?.throwIfAborted();
    if (!input.password || input.password.includes('\n')) return { status: 'unavailable', reason: 'domain_credential_unavailable' };
    const bytes = Buffer.from(input.password + '\n', 'utf8');
    try {
        const result = await nativeDocker(input, options)(['exec', '--interactive', input.containerId,
            'caddy', 'hash-password', '--algorithm', 'bcrypt'], bytes);
        if (result.code !== 0) return { status: 'unavailable', reason: 'native_effect_failed' };
        const bcryptHash = result.stdout.replace(/\r?\n$/, '');
        if (!/^\$2[aby]\$(?:0[4-9]|[12]\d|3[01])\$[./A-Za-z0-9]{53}$/.test(bcryptHash)) {
            return { status: 'unavailable', reason: 'domain_credential_unavailable' };
        }
        return { status: 'ready', bcryptHash };
    } catch {
        options.signal?.throwIfAborted();
        return { status: 'unavailable', reason: 'native_effect_failed' };
    } finally { bytes.fill(0); }
}

/** The caller owns one P30 admission and supplies the captured owned container
 * and actual service-generation networks. Setup and route activation share it. */
export async function connectNativeCaddyNetworks(input: Readonly<{ dockerHost?: string; containerId: string;
    observedNetworkNames: readonly string[]; networkNames: readonly string[] }>, options: NativeOptions = {}): Promise<Readonly<{ status: 'ready' }>
    | Readonly<{ status: 'unavailable'; reason: 'native_effect_failed'; details?: NativeCaddyFailureDetails }>> {
    const run = nativeDocker(input, options);
    for (const network of new Set(input.networkNames)) {
        if (input.observedNetworkNames.includes(network)) continue;
        const connected = await run(['network', 'connect', network, input.containerId]);
        if (connected.code !== 0) {
            return { ...caddyEffectFailed('network-connect', connected), reason: 'native_effect_failed' };
        }
    }
    return { status: 'ready' };
}

/** Target teardown calls after its Environment Domains retire. Release only the
 * selected owned workload networks; shared Caddy and sibling attachments stay. */
export async function disconnectNativeCaddyNetworks(input: ContainerInput & Readonly<{ networkIds: readonly string[]; onlyUnused?: true }>,
    options: NativeOptions = {}): Promise<Readonly<{ status: 'ready' }>
    | Readonly<{ status: 'unavailable'; reason: 'required_fact_unavailable' | 'foreign_effect_conflict' | 'native_effect_failed' }>> {
    if (!input.networkIds.length) return { status: 'ready' };
    const run = nativeDocker(input, options);
    const owned = await inspectOwnedContainer(input, run);
    if (owned.status === 'needs_setup') return { status: 'ready' };
    if (owned.status !== 'observed') return owned;
    const retired = new Set(input.networkIds);
    for (const [networkName, network] of Object.entries(owned.networks)) {
        const networkId = object(network)?.NetworkID;
        if (typeof networkId !== 'string' || !retired.has(networkId)) continue;
        // Docker keeps the primary network in immutable HostConfig.NetworkMode.
        // Retain this Caddy dependency so a later restart can still resolve it.
        if (isNativeCaddyPrimaryNetwork(owned, networkName, networkId)) continue;
        if (input.onlyUnused) {
            const holders = await run(['ps', '--all', '--no-trunc', '--filter', `network=${networkId}`, '--format', '{{.ID}}']);
            if (holders.code !== 0) return { status: 'unavailable', reason: 'required_fact_unavailable' };
            // A replacement generation may still use this network and its ingress.
            // Include stopped containers: network inspect omits their endpoints.
            if (holders.stdout.trim().split('\n').filter(Boolean).some(id => id !== owned.containerId)) continue;
        }
        const disconnected = await run(['network', 'disconnect', networkId, owned.containerId]);
        if (disconnected.code !== 0) return { status: 'unavailable', reason: 'native_effect_failed' };
    }
    return { status: 'ready' };
}

/** A removed app leaves its network to whoever else is on it: another app that joined it, or the
 * shared Caddy container, whose primary network must survive for its next restart. */
export async function observeNativeCaddyRetainedNetwork(input: ContainerInput & Readonly<{ networkId: string }>,
    options: NativeOptions = {}): Promise<'retained' | 'needed' | 'unavailable'> {
    const run = nativeDocker(input, options);
    const owned = await inspectOwnedContainer(input, run);
    if (owned.status === 'unavailable') return 'unavailable';
    // All states matter. A stopped container still needs this network.
    const holders = await run(['ps', '--all', '--no-trunc', '--filter', `network=${input.networkId}`, '--format', '{{.ID}}']);
    if (holders.code !== 0) return 'unavailable';
    const caddyId = owned.status === 'observed' ? owned.containerId : undefined;
    const holderIds = holders.stdout.trim().split(/\r?\n/u).filter(Boolean);
    if (holderIds.some(id => id !== caddyId)) return 'retained';
    return holderIds.length && owned.status === 'observed' && Object.entries(owned.networks).some(([name, endpoint]) =>
        object(endpoint)?.NetworkID === input.networkId && isNativeCaddyPrimaryNetwork(owned, name, input.networkId)) ? 'retained' : 'needed';
}

const ownerLabel = 'dev.happier.machine-setup.recipe';
const ownerValue = `${nativeCaddyProfile.id}@${nativeCaddyProfile.revision}`;
const command = ['caddy', 'run', '--resume', '--config', '/etc/caddy/happier.json'];
function object(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function privateProviderId(network: MachinePrivateNetworkObservationV1): string {
    return 'kind' in network.provider ? network.provider.id : buildQualifiedPluginContributionKey(network.provider);
}
/** Every joined network answers and none has this address any more. A network that is
 * down or not listed may come back with it, so then the address still counts. */
function hasLeftPrivateAddress(address: string, networks: readonly MachinePrivateNetworkObservationV1[]): boolean {
    return networks.length > 0 && networks.every(network => network.state === 'ready' && network.addresses.length > 0
        && !network.addresses.includes(address));
}
function nativeDocker(input: ContainerInput, options: NativeOptions) {
    return (args: readonly string[], inputBytes?: Uint8Array) => {
        options.signal?.throwIfAborted();
        return (options.run ?? runMachineSetupNativeCommand)({ executable: 'docker', args: [...(input.dockerHost === undefined ? [] : ['--host', input.dockerHost]), ...args],
            ...(options.signal ? { signal: options.signal } : {}), ...(inputBytes ? { inputBytes } : {}) });
    };
}
/** The one decision on which address Caddy publishes 80 and 443. A container that is there
 * keeps its own. Otherwise it is every address, unless only a joined Network's addresses hold
 * one of the ports (Tailscale Serve): then the address of the default route, so that nothing
 * sent to the other one can reach Caddy. Any other holder stays a conflict for the port check. */
export async function chooseNativeCaddyPublicAddress(input: ContainerInput & Readonly<{ privateNetworks: readonly MachinePrivateNetworkObservationV1[] }>,
    options: NativeOptions & Pick<Parameters<typeof checkCaddyPublishedPortConflicts>[1], 'readLocalListeners'>
        & Readonly<{ readDefaultRouteAddress(): Promise<string | undefined> }>): Promise<string> {
    const everyAddress = '0.0.0.0';
    const ports = nativeCaddyProfile.publicPortRequirements;
    const container = await inspectOwnedContainer(input, nativeDocker(input, options));
    const installed = container.status === 'observed' && installedPublicAddress(container);
    if (installed) return installed;
    const holders = (await options.readLocalListeners?.() ?? []).filter(listener => isIP(listener.address) === 4
        && ports.some(port => port.hostPort === listener.port));
    const joined = new Set(input.privateNetworks.flatMap(network => network.addresses));
    if (!holders.length || !holders.every(listener => joined.has(listener.address))) return everyAddress;
    const address = await options.readDefaultRouteAddress();
    return address && !joined.has(address) ? address : everyAddress;
}
/** Admission-time observation only. Docker start remains the final binding
 * authority if another process acquires a port after this finite review. */
export async function checkNativeCaddyPortAvailability(input: Pick<NativeCaddySetupInput, 'dockerHost' | 'containerName' | 'publicBindings'>,
    options: NativeOptions & Pick<Parameters<typeof checkCaddyPublishedPortConflicts>[1], 'readLocalListeners'> = {}) {
    if (!input.publicBindings?.length) return { status: 'ready' as const };
    const run = nativeDocker(input, options);
    const owned = await inspectOwnedContainer(input, run);
    const retained = owned.status === 'observed' && owned.running ? publishedEndpoints(owned.ports) ?? [] : [];
    const requested = input.publicBindings.filter(binding => !retained.some(endpoint => endpoint.hostAddress === binding.hostAddress
        && endpoint.hostPort === binding.hostPort && endpoint.containerPort === (binding.containerPort ?? binding.hostPort)));
    if (!requested.length) return { status: 'ready' as const };
    return checkCaddyPublishedPortConflicts(requested, {
        // Native Domain uses local host mounts and its local Unix admin socket.
        // An explicit network Docker endpoint cannot establish local port ownership.
        docker: run, signal: options.signal, readLocalListeners: options.readLocalListeners,
        probeLocalPorts: input.dockerHost === undefined || /^(?:unix|npipe):/.test(input.dockerHost),
        ...(owned.status === 'observed' && owned.running ? { ownedContainerId: owned.containerId } : {}),
    });
}
type OwnedContainer = Readonly<{ status: 'observed'; containerId: string; containerName: string; config: Record<string, unknown>; host: Record<string, unknown>;
    running: boolean; created: boolean; networks: Record<string, unknown>; ports: unknown }>;
function isNativeCaddyPrimaryNetwork(owned: OwnedContainer, name: string, id: string): boolean {
    return owned.host.NetworkMode === name || owned.host.NetworkMode === id;
}
async function inspectOwnedContainer(input: ContainerInput, run: ReturnType<typeof nativeDocker>): Promise<OwnedContainer
    | Readonly<{ status: 'needs_setup' }> | Readonly<{ status: 'unavailable'; reason: 'required_fact_unavailable' | 'foreign_effect_conflict'; details?: NativeCaddyFailureDetails }>> {
    const unavailable = caddyFactUnavailable('caddyContainer');
    const filter = input.containerName === undefined ? `label=${ownerLabel}=${ownerValue}`
        : `name=^/${input.containerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
    const listed = await run(['container', 'ls', '--all', '--no-trunc', '--filter', filter, '--format', '{{json .ID}}']);
    if (listed.code !== 0) return caddyFactUnavailable('caddyContainer', listed.errorCode);
    let ids: unknown[];
    try { ids = listed.stdout.trim() ? listed.stdout.trim().split('\n').map(line => JSON.parse(line)) : []; }
    catch { return unavailable; }
    if (ids.length > 1 || ids.some(id => typeof id !== 'string' || !id)) return unavailable;
    if (!ids.length) return { status: 'needs_setup' };
    const inspected = await run(['container', 'inspect', '--', String(ids[0])]);
    if (inspected.code !== 0) return caddyFactUnavailable('caddyContainer', inspected.errorCode);
    let raw: unknown;
    try { raw = JSON.parse(inspected.stdout); } catch { return unavailable; }
    return parseOwnedCaddyContainer(Array.isArray(raw) && raw.length === 1 ? raw[0] : undefined);
}

function parseOwnedCaddyContainer(raw: unknown): OwnedContainer | Readonly<{
    status: 'unavailable'; reason: 'required_fact_unavailable' | 'foreign_effect_conflict'; details?: NativeCaddyFailureDetails;
}> {
    const state = object(raw);
    const config = object(state?.Config), host = object(state?.HostConfig), status = object(state?.State);
    const nativeNetwork = object(state?.NetworkSettings), networks = object(nativeNetwork?.Networks);
    if (!state || typeof state.Id !== 'string' || typeof state.Name !== 'string' || !state.Name.startsWith('/') || state.Name.length === 1
        || !config || !host || !status || typeof status.Running !== 'boolean' || !networks) return caddyFactUnavailable('caddyContainer');
    // The label says whose it is. Its image only says which Happier version started it.
    if (object(config.Labels)?.[ownerLabel] !== ownerValue || JSON.stringify(config.Cmd) !== JSON.stringify(command)
        || object(host.RestartPolicy)?.Name !== 'unless-stopped' || Array.isArray(host.Binds) && host.Binds.length > 0
        || !Array.isArray(host.Mounts)) return { status: 'unavailable', reason: 'foreign_effect_conflict' };
    return { status: 'observed', containerId: state.Id, containerName: state.Name.slice(1), config, host,
        running: status.Running, created: status.Status === 'created',
        networks, ports: nativeNetwork?.Ports };
}

/** Recover the recipe-owned occurrence without querying application readiness. */
export async function readNativeCaddyServiceDeclaration(input: ContainerInput, options: NativeOptions = {}) {
    const observed = await inspectOwnedContainer(input, nativeDocker(input, options));
    if (observed.status !== 'observed') return observed;
    return { status: 'declared' as const, recipeId: ownerValue, containerId: observed.containerId, running: observed.running };
}

export function nativeCaddyContainerMatchesDeclaration(raw: unknown): boolean {
    return parseOwnedCaddyContainer(raw).status === 'observed';
}

function mountedPath(host: Record<string, unknown>, containerPath: string): string | undefined {
    if (!posix.isAbsolute(containerPath)) return;
    const matches = (Array.isArray(host.Mounts) ? host.Mounts : []).flatMap(value => {
        const mount = object(value);
        if (mount?.Type !== 'bind' || typeof mount.Source !== 'string' || typeof mount.Target !== 'string') return [];
        const relative = posix.relative(mount.Target, containerPath);
        return relative === '..' || relative.startsWith('../') || posix.isAbsolute(relative) ? []
            : [{ target: mount.Target, path: join(mount.Source, relative) }];
    }).sort((left, right) => right.target.length - left.target.length);
    return matches[0]?.path;
}
function adminSocket(host: Record<string, unknown>, config: Record<string, unknown>): string | undefined {
    const listen = object(config.admin)?.listen;
    if (typeof listen !== 'string' || !listen.startsWith('unix/')) return;
    return mountedPath(host, listen.slice('unix/'.length).split('|')[0]!);
}
/** Permissioned Unix socket only; no TCP admin fallback or request deadline. */
export function createNativeCaddyAdminExchange(socketPath: string): NativeCaddyAdminExchange {
    return input => new Promise((resolve, reject) => {
        const body = input.value === undefined ? undefined : JSON.stringify(input.value);
        const req = request({ socketPath, path: input.path, method: input.method, signal: input.signal,
            agent: false, headers: { Host: 'localhost', ...(input.etag ? { 'If-Match': input.etag } : {}),
                ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }) } }, res => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', chunk => { text += chunk; });
            res.once('error', reject);
            res.once('aborted', () => reject(new Error('native_response_incomplete')));
            res.once('end', () => {
                if (!res.complete) { reject(new Error('native_response_incomplete')); return; }
                try { resolve({ status: res.statusCode ?? 0, ...(text ? { value: JSON.parse(text) as unknown } : {}),
                    ...(typeof res.headers.etag === 'string' ? { etag: res.headers.etag } : {}) }); }
                catch { reject(new Error('native_response_invalid')); }
            });
        });
        req.once('error', reject);
        req.end(body);
    });
}
function publishedEndpoints(value: unknown): NativeCaddyPublishedEndpoint[] | undefined {
    if (value === null) return [];
    const ports = object(value);
    if (!ports) return;
    const endpoints: NativeCaddyPublishedEndpoint[] = [];
    for (const [key, bindings] of Object.entries(ports)) {
        if (bindings === null) continue;
        const match = /^(\d+)\/tcp$/.exec(key);
        if (!match) continue;
        if (!Array.isArray(bindings)) return;
        for (const value of bindings) {
            const binding = object(value);
            const hostPort = typeof binding?.HostPort === 'string' ? Number(binding.HostPort) : NaN;
            const containerPort = Number(match[1]);
            if (typeof binding?.HostIp !== 'string' || !isIP(binding.HostIp) || !Number.isInteger(hostPort)
                || hostPort < 1 || hostPort > 65535 || containerPort < 1 || containerPort > 65535) return;
            endpoints.push({ hostAddress: binding.HostIp, hostPort, containerPort });
        }
    }
    return endpoints;
}

/** What a new Caddy answers on every listener: its terminal 404 serves no address. */
export function isNativeCaddySeedRoute(value: unknown): boolean {
    const route = object(value);
    if (!route || Array.isArray(route.match) && route.match.length > 0) return false;
    const handler = Array.isArray(route.handle) && route.handle.length === 1 ? object(route.handle[0]) : undefined;
    return handler?.handler === 'static_response' && String(handler.status_code) === '404';
}

/** The mounted seed only locates the admin socket; its live answer supplies the listeners. */
async function readLiveCaddyConfig(container: OwnedContainer, options: NativeOptions, reading: (fact: DeploymentDomainCaddyRequiredFactV1) => void) {
    const configPath = mountedPath(container.host, '/etc/caddy/happier.json');
    if (!configPath) return { status: 'unavailable' as const, reason: 'foreign_effect_conflict' as const };
    reading('caddyMountedSeed');
    const seed = object(JSON.parse(await readFile(configPath, 'utf8')) as unknown);
    if (!seed) return caddyFactUnavailable('caddyMountedSeed');
    const socketPath = adminSocket(container.host, seed);
    if (!socketPath) return caddyFactUnavailable('caddyAdminSocket');
    reading('caddyAdminConfig');
    const response = await createNativeCaddyAdminExchange(socketPath)({ method: 'GET', path: '/config/', signal: options.signal });
    if (response.status !== 200) return caddyFactUnavailable('caddyAdminConfig', `HTTP_${response.status}`);
    const config = object(response.value);
    const servers = object(object(object(config?.apps)?.http)?.servers);
    if (!config || adminSocket(container.host, config) !== socketPath || !servers) return caddyFactUnavailable('caddyAdminConfig');
    return { status: 'ready' as const, socketPath, servers };
}

/** Published container ports on which a running Caddy serves no address. A
 * configuration that cannot be read counts as serving, so nothing closes by mistake. */
async function idlePorts(container: OwnedContainer, endpoints: readonly NativeCaddyPublishedEndpoint[], options: NativeOptions): Promise<ReadonlySet<number>> {
    if (!container.running || !endpoints.length) return new Set();
    try {
        const live = await readLiveCaddyConfig(container, options, () => {});
        if (live.status !== 'ready') return new Set();
        const idle = new Set(endpoints.map(endpoint => endpoint.containerPort));
        for (const value of Object.values(live.servers)) {
            const server = object(value);
            if (!server || !Array.isArray(server.listen)) return new Set();
            if (server.routes === undefined || Array.isArray(server.routes) && server.routes.every(isNativeCaddySeedRoute)) continue;
            for (const listener of server.listen) {
                const port = typeof listener === 'string' ? listenerPort(listener, container.networks) : undefined;
                if (port !== undefined) idle.delete(port);
            }
        }
        return idle;
    } catch { options.signal?.throwIfAborted(); return new Set(); }
}

/** The one answer to which published ports no address uses any more. */
export async function observeNativeCaddyIdlePorts(input: ContainerInput, options: NativeOptions = {}): Promise<ReadonlySet<number>> {
    const container = await inspectOwnedContainer(input, nativeDocker(input, options));
    if (container.status !== 'observed') return new Set();
    return idlePorts(container, publishedEndpoints(container.host.PortBindings) ?? [], options);
}

/** The daemon's part of a firewall change: a rootless Docker answers its own user only.
 * Without `daemonBindings` the daemon could not read its Docker. */
export async function captureNativeCaddyFirewallScope(privateNetworks: readonly MachinePrivateNetworkObservationV1[],
    options: NativeOptions = {}): Promise<MachineCaddyFirewallObservationInputV1> {
    const own = await observeNativeCaddyFirewallBindings({ privateNetworks }, options);
    if (own.status !== 'ready') return { privateNetworks: [...privateNetworks] };
    const rootless = !readCaddyContainerFirewallExposures(own.bindings).length
        && parseNativeDockerEngineInfo((await nativeDocker({}, options)(['info', '--format', '{{json .}}'])).stdout)?.rootless;
    return { privateNetworks: [...privateNetworks], daemonBindings: own.bindings, ...(rootless ? { daemonRootless: true as const } : {}) };
}

/** Review the owned publications that serve an address, including stopped
 * Caddy's configured binds. Profile requirements own exposure intent; current
 * private-network facts own scope. An unreadable listener keeps its permit. */
export async function observeNativeCaddyFirewallBindings(input: ContainerInput & Readonly<{
    privateNetworks: readonly MachinePrivateNetworkObservationV1[];
}>, options: NativeOptions = {}): Promise<MachineCaddyFirewallObservationV1> {
    try {
        const container = await inspectOwnedContainer(input, nativeDocker(input, options));
        if (container.status === 'needs_setup') return { status: 'ready', bindings: { publicBindings: [] } };
        if (container.status === 'unavailable' && container.details?.failure?.kind === 'native_observation_unavailable'
            && container.details.failure.errorCode === 'ENOENT' && await localDockerEngineAbsent(input, options)) {
            return { status: 'ready', bindings: { publicBindings: [] } };
        }
        if (container.status !== 'observed') return container;
        const requirements = [nativeCaddyProfile.portRequirement, ...nativeCaddyProfile.publicPortRequirements];
        const configured = container.host.PortBindings;
        const ports = configured === null ? {} : object(configured);
        if (!ports || Object.keys(ports).some(key => !requirements.some(requirement => key === `${requirement.containerPort}/${requirement.protocol}`)))
            return caddyFactUnavailable('caddyPublishedBindings');
        const endpoints = publishedEndpoints(configured);
        if (!endpoints) return caddyFactUnavailable('caddyPublishedBindings');
        const exposures: NativeCaddyFirewallExposure[] = [];
        const idle = await idlePorts(container, endpoints, options);
        for (const endpoint of endpoints) {
            if (idle.has(endpoint.containerPort)) continue;
            const requirement = requirements.find(requirement => requirement.containerPort === endpoint.containerPort)!;
            if (requirement.exposure === 'public') {
                const { id: requirementId, ...declaration } = requirement;
                exposures.push({ ...declaration, ...endpoint, requirementId });
            } else {
                if (hasLeftPrivateAddress(endpoint.hostAddress, input.privateNetworks)) continue;
                const { id: requirementId, ...declaration } = requirement;
                const networks = input.privateNetworks.filter(network => network.state === 'ready'
                    && network.addresses.includes(endpoint.hostAddress));
                if (networks.length !== 1) return { status: 'unavailable', reason: 'private_scope_unenforceable' };
                const network = networks[0]!;
                if (!network.networkIdentity) return { status: 'unavailable', reason: 'private_scope_unenforceable' };
                exposures.push({ ...declaration, ...endpoint, requirementId,
                    providerId: privateProviderId(network), networkIdentity: network.networkIdentity });
            }
        }
        const bindings = createNativeCaddyBindings({ originPort: nativeCaddyProfile.portRequirement.containerPort,
            exposures, privateNetworks: input.privateNetworks });
        if (bindings.status !== 'ready') return bindings;
        return { status: 'ready', bindings: { publicBindings: [...bindings.publicBindings],
            ...(bindings.privateBinding ? { privateBinding: { ...bindings.privateBinding,
                sourceRanges: [...bindings.privateBinding.sourceRanges] } } : {}) } };
    } catch (error) {
        options.signal?.throwIfAborted();
        return caddyFactUnavailable('caddyContainer', error);
    }
}

/** Missing Docker CLI alone cannot prove that the selected engine has no
 * publications. Only an absent local server with no selected context can. */
async function localDockerEngineAbsent(input: ContainerInput, options: NativeOptions): Promise<boolean> {
    if (input.dockerHost !== undefined || process.env.DOCKER_HOST || process.env.DOCKER_CONTEXT) return false;
    try {
        const config = object(JSON.parse(await readFile(join(process.env.DOCKER_CONFIG || join(homedir(), '.docker'), 'config.json'), 'utf8')));
        if (!config || config.currentContext !== undefined && config.currentContext !== '' && config.currentContext !== 'default') return false;
    } catch (error) {
        if (object(error)?.code !== 'ENOENT') return false;
    }
    const check = dockerEnginePresenceCheck.check;
    const presence = await (options.run ?? runMachineSetupNativeCommand)({ executable: check.executable, args: check.args,
        ...(options.signal ? { signal: options.signal } : {}) });
    return presence.code !== null && !presence.errorCode && check.unsatisfiedExitCodes.includes(presence.code);
}

function listenerPort(listener: string, networks: Record<string, unknown>, endpointAddress?: string): number | undefined {
    // Caddy network addresses may have a network prefix. Only TCP HTTP
    // listeners correspond to Docker's TCP publications; Unix/UDP do not.
    const match = /^(?:(tcp[46]?)\/)?(\[[^\]]+\]|[^:/]*):(\d+)$/.exec(listener);
    if (!match) return;
    const host = match[2]!.replace(/^\[|\]$/g, '');
    if (host && host !== '0.0.0.0' && host !== '::' && !Object.values(networks).some(value => {
        const network = object(value);
        return network?.IPAddress === host || network?.GlobalIPv6Address === host;
    })) return;
    if (endpointAddress !== undefined) {
        const family = isIP(endpointAddress);
        if (!family || (match[1] === 'tcp4' || host === '0.0.0.0') && family !== 4
            || (match[1] === 'tcp6' || host === '::') && family !== 6
            || host && host !== '0.0.0.0' && host !== '::' && host !== endpointAddress) return;
    }
    const port = Number(match[3]);
    return port >= 1 && port <= 65535 ? port : undefined;
}

/** Read-only native facts. The mounted seed locates the socket; the live admin
 * response alone supplies listeners. No setup, TCP fallback or polling occurs. */
export async function observeNativeCaddyContainer(input: ContainerInput & Readonly<{
    privateNetworks?: readonly MachinePrivateNetworkObservationV1[];
    privateBinding?: NativeCaddySetupInput['privateBinding'];
}>,
    options: NativeOptions = {}): Promise<NativeCaddyObservationResult> {
    let requiredFact: keyof typeof caddyFactRemedies = 'caddyContainer';
    try {
        const container = await inspectOwnedContainer(input, nativeDocker(input, options));
        if (container.status !== 'observed') return container.status === 'unavailable' && container.reason === 'required_fact_unavailable'
            ? caddyFactUnavailable(requiredFact) : container;
        if (!container.running) {
            const configured = container.created ? [] : publishedEndpoints(container.host.PortBindings) ?? [];
            const publicBindings = nativeCaddyProfile.publicPortRequirements.flatMap(({ id, ...requirement }) => configured
                .filter(endpoint => endpoint.containerPort === requirement.containerPort)
                .map(endpoint => ({ ...requirement, ...endpoint, requirementId: id })));
            return { status: 'stopped', containerId: container.containerId, ...(publicBindings.length ? { publicBindings } : {}) };
        }
        const live = await readLiveCaddyConfig(container, options, fact => { requiredFact = fact; });
        if (live.status !== 'ready') return live;
        const { socketPath, servers: httpServers } = live;
        const endpoints = publishedEndpoints(container.ports);
        if (!endpoints) return caddyFactUnavailable('caddyPublishedBindings');
        const servers: NativeCaddyServerObservation[] = [];
        for (const [serverId, value] of Object.entries(httpServers)) {
            const server = object(value);
            if (!server || !Array.isArray(server.listen) || !server.listen.every((value): value is string => typeof value === 'string')) {
                return caddyFactUnavailable('caddyListeners');
            }
            const ports = server.listen.map(listener => listenerPort(listener, container.networks));
            servers.push({ serverId, listen: server.listen, tls: Array.isArray(server.tls_connection_policies) && server.tls_connection_policies.length > 0,
                automaticHttpsDisabled: object(server.automatic_https)?.disable === true,
                endpoints: endpoints.filter(endpoint => ports.includes(endpoint.containerPort)) });
        }
        const privateBinding = input.privateBinding;
        const networkName = typeof container.host.NetworkMode === 'string'
            && Object.hasOwn(container.networks, container.host.NetworkMode) ? container.host.NetworkMode : undefined;
        const primaryNetwork = networkName === undefined ? undefined : object(container.networks[networkName]);
        const containerOrigins: Array<{ serverId: string; networkName: string; service: string }> = [];
        if (networkName !== undefined && primaryNetwork) {
            const networks = { [networkName]: primaryNetwork };
            const addresses = [primaryNetwork.IPAddress, primaryNetwork.GlobalIPv6Address]
                .filter((address): address is string => typeof address === 'string' && isIP(address) !== 0);
            for (const server of servers.filter(server => !server.tls && server.automaticHttpsDisabled)) {
                const services = new Set<string>();
                for (const listener of server.listen) {
                    for (const address of addresses) {
                        const port = listenerPort(listener, networks, address);
                        if (port === undefined) continue;
                        services.add(`http://${isIP(address) === 6 ? `[${address}]` : address}:${port}`);
                        break;
                    }
                }
                containerOrigins.push(...[...services].map(service => ({ serverId: server.serverId, networkName, service })));
            }
        }
        return { status: 'ready', containerId: container.containerId, containerName: container.containerName,
            adminSocketPath: socketPath, networkNames: Object.keys(container.networks), servers, containerOrigins,
            ...(input.privateNetworks ? { privateOrigins: servers.filter(server => !server.tls && server.automaticHttpsDisabled).flatMap(server =>
                server.endpoints.flatMap(endpoint => input.privateNetworks!.filter(network => privateBinding
                    && privateBinding.exposure.exposure === 'privateNetwork'
                    && endpoint.hostAddress === privateBinding.exposure.hostAddress && endpoint.hostPort === privateBinding.exposure.hostPort
                    && endpoint.containerPort === (privateBinding.exposure.containerPort ?? privateBinding.exposure.hostPort)
                    && network.state === 'ready' && privateProviderId(network) === privateBinding.exposure.providerId
                    && network.networkIdentity === privateBinding.exposure.networkIdentity && network.sourceRanges.length
                    && network.interfaceName === privateBinding.interfaceName && network.addresses.includes(endpoint.hostAddress)).map(network => ({ serverId: server.serverId,
                        endpoint: `${isIP(endpoint.hostAddress) === 6 ? `[${endpoint.hostAddress}]` : endpoint.hostAddress}:${endpoint.hostPort}`, network })))) } : {}),
        };
    } catch (error) {
        options.signal?.throwIfAborted();
        return caddyFactUnavailable(requiredFact, error);
    }
}
function mounts(input: NativeCaddySetupInput) {
    return [
        ...['data', 'config', 'logs'].map(name => ({ source: join(input.stateDirectory, name), target: name === 'logs' ? '/var/log/happier-caddy' : `/${name}`, readOnly: false })),
        { source: input.adminDirectory, target: '/run/happier-caddy', readOnly: false },
        { source: join(input.stateDirectory, 'initial.json'), target: '/etc/caddy/happier.json', readOnly: true },
    ];
}

/** Docker start acknowledges the process, not its admin API. Observe socket
 * creation/chmod and container exit under the admitted operation's cancellation;
 * no polling, retry budget or competing readiness deadline is introduced. */
async function startNativeCaddyContainer(input: NativeCaddySetupInput, containerId: string, options: NativeOptions): Promise<NativeCaddyContainerResult> {
    const seed = object(JSON.parse(input.initialConfig) as unknown);
    const host = { Mounts: mounts(input).map(mount => ({ Type: 'bind', Source: mount.source, Target: mount.target })) };
    const socketPath = seed && adminSocket(host, seed);
    if (!socketPath) return caddyFactUnavailable('caddyAdminSocket');
    let changed = false, wake: (() => void) | undefined, watchError: unknown;
    const notify = () => { changed = true; wake?.(); };
    const lifetime = new AbortController();
    let watcher: ReturnType<typeof watch>;
    try { watcher = watch(dirname(socketPath), notify); }
    catch (error) { return caddyFactUnavailable('caddyAdminSocket', error); }
    watcher.on('error', error => { watchError = error; lifetime.abort(); notify(); });
    const abort = () => { lifetime.abort(options.signal?.reason); notify(); };
    options.signal?.addEventListener('abort', abort, { once: true });
    let exited: MachineSetupNativeCommandResult | undefined, exitError: unknown;
    let exit: Promise<void> | undefined;
    try {
        options.signal?.throwIfAborted();
        const started = await nativeDocker(input, options)(['container', 'start', '--', containerId]);
        if (started.code !== 0) {
            let state: unknown;
            try {
                const inspected = await nativeDocker(input, options)(['container', 'inspect', '--format', '{{json .State}}', '--', containerId]);
                if (inspected.code === 0) state = JSON.parse(inspected.stdout);
            } catch { options.signal?.throwIfAborted(); /* The start status remains authoritative. */ }
            return caddyEffectFailed('start', started, state);
        }
        exit = nativeDocker(input, { ...options, signal: lifetime.signal })(['container', 'wait', '--', containerId])
            .then(result => { exited = result; lifetime.abort(); notify(); }, error => { exitError = error; lifetime.abort(); notify(); });
        const exchange = createNativeCaddyAdminExchange(socketPath);
        while (true) {
            options.signal?.throwIfAborted();
            if (watchError) return caddyFactUnavailable('caddyAdminSocket', watchError);
            if (exitError) return caddyFactUnavailable('caddyContainer', exitError);
            if (exited?.code !== undefined && exited.code !== 0) return caddyEffectFailed('wait', exited);
            if (exited) return caddyEffectFailed('wait', exited, /^\d+\s*$/.test(exited.stdout)
                ? { ExitCode: Number(exited.stdout) } : undefined);
            changed = false;
            try {
                const response = await exchange({ method: 'GET', path: '/config/', signal: lifetime.signal });
                if (response.status !== 200) return caddyFactUnavailable('caddyAdminConfig', `HTTP_${response.status}`);
                if (!object(response.value)) return caddyFactUnavailable('caddyAdminConfig');
                return { status: 'ready', containerId };
            } catch (error) {
                options.signal?.throwIfAborted();
                if (lifetime.signal.aborted) continue;
                const code = object(error)?.code;
                // Caddy binds with the process umask before applying the seed's
                // socket mode. A daemon in its group can see EACCES until that
                // chmod wakes this existing startup watcher (Caddy 2.10.2).
                if (code !== 'ENOENT' && code !== 'ECONNREFUSED' && code !== 'EACCES') return caddyFactUnavailable('caddyAdminConfig', error);
                if (!changed) await new Promise<void>(resolve => { wake = resolve; });
                wake = undefined;
            }
        }
    } finally {
        watcher.close();
        options.signal?.removeEventListener('abort', abort);
        lifetime.abort();
        await exit;
    }
}
function installedPublicAddress(container: OwnedContainer): string | undefined {
    return publishedEndpoints(container.host.PortBindings)?.find(endpoint =>
        nativeCaddyProfile.publicPortRequirements.some(port => port.containerPort === endpoint.containerPort))?.hostAddress;
}
function portBindings(exposures: readonly NativeCaddyFirewallExposure[]) {
    const ports: Record<string, Array<{ HostIp: string; HostPort: string }>> = {};
    for (const exposure of exposures) {
        const key = `${exposure.containerPort ?? exposure.hostPort}/${exposure.protocol}`;
        (ports[key] ??= []).push({ HostIp: exposure.hostAddress, HostPort: String(exposure.hostPort) });
    }
    return ports;
}
function matchingPorts(actual: unknown, expected: ReturnType<typeof portBindings>): boolean {
    const ports = actual === null ? {} : object(actual);
    return ports !== undefined && Object.keys(ports).length === Object.keys(expected).length
        && Object.entries(expected).every(([key, bindings]) => {
            const current = ports[key];
            return Array.isArray(current) && current.length === bindings.length
                && bindings.every(binding => current.some(value => {
                    const item = object(value);
                    return item?.HostIp === binding.HostIp && item.HostPort === binding.HostPort;
                }));
        });
}

/** PUT creates only missing keys; it cannot overwrite another Domain's config.
 * Caddy persists these additions for --resume: https://caddyserver.com/docs/api#put-configpath */
async function ensurePublicCaddyConfig(input: NativeCaddySetupInput, host: Record<string, unknown>, options: NativeOptions): Promise<boolean> {
    if (!input.publicBindings?.length) return true;
    const seed = object(JSON.parse(input.initialConfig) as unknown);
    const socketPath = seed && adminSocket(host, seed);
    if (!seed || !socketPath) return false;
    const exchange = createNativeCaddyAdminExchange(socketPath);
    const response = await exchange({ method: 'GET', path: '/config/', signal: options.signal });
    const current = response.status === 200 ? object(response.value) : undefined;
    const apps = object(current?.apps), desiredApps = object(seed.apps);
    const servers = object(object(apps?.http)?.servers), desiredServers = object(object(desiredApps?.http)?.servers);
    if (!apps || !servers || !desiredApps || !desiredServers || adminSocket(host, current!) !== socketPath) return false;
    const create = async (path: string, value: unknown) => (await exchange({ method: 'PUT', path, value, signal: options.signal })).status === 200;
    if (apps.tls === undefined && desiredApps.tls !== undefined && !await create('/config/apps/tls', desiredApps.tls)) return false;
    const ports = new Set(input.publicBindings.map(binding => binding.containerPort ?? binding.hostPort));
    for (const [id, value] of Object.entries(desiredServers)) {
        const server = object(value);
        if (servers[id] !== undefined || !Array.isArray(server?.listen)
            || !server.listen.some(listener => typeof listener === 'string' && ports.has(Number(listener.slice(listener.lastIndexOf(':') + 1))))) continue;
        if (!await create(`/config/apps/http/servers/${encodeURIComponent(id)}`, server)) return false;
    }
    return true;
}

function withoutPrivatePort(actual: unknown, input: Pick<NativeCaddySetupInput, 'originPort'>): unknown {
    const ports = object(actual);
    return ports && Object.fromEntries(Object.entries(ports).filter(([key]) => key !== `${input.originPort}/tcp`));
}

function canReconfigurePorts(container: OwnedContainer, input: NativeCaddySetupInput, privateNetworks: readonly MachinePrivateNetworkObservationV1[]): boolean {
    const published = container.host.PortBindings;
    const left = input.privateBinding && publishedEndpoints(published)?.some(endpoint =>
        endpoint.containerPort === input.originPort && hasLeftPrivateAddress(endpoint.hostAddress, privateNetworks));
    // Nobody reaches a Domain at an address this computer has left, so the new one takes its place.
    const actual = left ? withoutPrivatePort(published, input) : published;
    // A failed first public start has never served routes. Its exact owned
    // profile can become private without stopping a live public Domain.
    if (container.created && !container.running && !input.publicBindings?.length
        && matchingPorts(actual, portBindings(nativeCaddyProfile.publicPortRequirements.map(({ id, ...requirement }) => ({
            ...requirement, requirementId: id, hostAddress: installedPublicAddress(container) ?? '',
        }))))) return true;
    const ports = actual === null ? {} : object(actual);
    if (!ports) return false;
    const expected = portBindings(readCaddyContainerFirewallExposures(input));
    const allowedAdditions = portBindings([
        ...(input.publicBindings ?? []),
        ...(input.privateBinding ? [input.privateBinding.exposure] : []),
    ]);
    return Object.entries(ports).every(([key, values]) => matchingPorts({ [key]: values }, { [key]: expected[key] ?? [] }))
        && Object.entries(expected).every(([key, values]) => matchingPorts({ [key]: ports[key] ?? [] }, { [key]: values })
            || matchingPorts({ [key]: values }, { [key]: allowedAdditions[key] ?? [] }));
}

/** Setup is settled before entry; binding effects settle after the existing
 * ownership checks and before Docker writes in the same admitted operation.
 * P41 alone owns route content, health and incumbent-network drain. */
export async function ensureNativeCaddyContainer(input: NativeCaddySetupInput, options: Readonly<{
    /** The existing combined setup/firewall interpreter has settled this admission. */
    setupResult: MachineSetupApplyResultV1;
    /** Settle the admitted firewall declaration before any container mutation. */
    settleBindings?: () => Promise<void>;
    /** The networks this computer has joined, to tell a changed private address from another network. */
    privateNetworks?: readonly MachinePrivateNetworkObservationV1[];
    run?: (command: MachineSetupNativeCommand) => Promise<MachineSetupNativeCommandResult>; signal?: AbortSignal;
}>): Promise<NativeCaddyContainerResult> {
    options.signal?.throwIfAborted();
    if (options.setupResult.status !== 'applied') return { status: 'needs_setup' };
    const unavailable = (reason: Extract<NativeCaddyContainerResult, { status: 'unavailable' }>['reason']): NativeCaddyContainerResult => ({ status: 'unavailable', reason });
    const privateBinding = input.privateBinding;
    if (privateBinding && (!privateBinding.interfaceName || !privateBinding.sourceRanges.length
        || privateBinding.exposure.exposure !== 'privateNetwork' || !privateBinding.exposure.providerId || !privateBinding.exposure.networkIdentity
        || !isIP(privateBinding.exposure.hostAddress) || ['0.0.0.0', '::'].includes(privateBinding.exposure.hostAddress)
        || privateBinding.exposure.protocol !== 'tcp'
        || (privateBinding.exposure.containerPort ?? privateBinding.exposure.hostPort) !== input.originPort)) return unavailable('private_scope_unenforceable');
    if (input.publicBindings?.some(binding => (binding.containerPort ?? binding.hostPort) === input.originPort)) return unavailable('private_scope_unenforceable');
    if (!input.routedNetworks.length || input.publicBindings?.some(binding => binding.exposure !== 'public'))
        return caddyFactUnavailable(input.routedNetworks.length ? 'caddyPublishedBindings' : 'caddyRoutedNetworks');
    const exposures = readCaddyContainerFirewallExposures(input);
    const expectedMounts = mounts(input);
    // Rootless Docker maps namespace UID/GID 0 to its host user and primary group.
    const containerUser = input.rootlessDaemonUsername ? '0:0' : `0:${input.daemonGroupId}`;
    const run = nativeDocker(input, options);
    if (input.routedNetworks.includes(nativeCaddyTelemetryNetwork)) {
        const listed = await run(['network', 'ls', '--no-trunc', '--format', '{{.ID}} {{.Name}}']);
        if (listed.code !== 0) return caddyFactUnavailable('caddyRoutedNetworks');
        if (!listed.stdout.trim().split('\n').some(line => line.split(' ')[1] === nativeCaddyTelemetryNetwork)) {
            const created = await run(['network', 'create', '--driver', 'bridge', '--label', `${ownerLabel}=${ownerValue}`, nativeCaddyTelemetryNetwork]);
            if (created.code !== 0) return caddyEffectFailed('network-connect', created);
        }
    }
    // An explicit read failure is unknown, never evidence of absence. Exact
    // name selection also avoids interpreting inspect's shared error exit as
    // either a missing container or a permission/transport failure.
    const container = await inspectOwnedContainer(input, run);
    if (container.status === 'unavailable') return container.reason === 'required_fact_unavailable'
        ? caddyFactUnavailable('caddyContainer') : container;
    let id = container.status === 'observed' ? container.containerId : '';
    let running = false;
    let networks: Record<string, unknown> = {};
    let create = container.status !== 'observed';
    if (container.status === 'observed') {
        const { config, host } = container;
        if (config.User !== containerUser
            || !Array.isArray(host.Mounts) || host.Mounts.length !== expectedMounts.length
            || !expectedMounts.every(expected => (host.Mounts as unknown[]).some(value => {
                const mount = object(value);
                return mount?.Type === 'bind' && mount.Source === expected.source && mount.Target === expected.target
                    && (mount.ReadOnly ?? false) === expected.readOnly;
            }))) return unavailable('foreign_effect_conflict');
        // Without a private network to ask for, a private port that is there stays as it is.
        const bindingsMatch = matchingPorts(privateBinding || host.PortBindings === null ? host.PortBindings
            : withoutPrivatePort(host.PortBindings, input), portBindings(exposures));
        if (!bindingsMatch && !canReconfigurePorts(container, input, options.privateNetworks ?? [])) return unavailable('foreign_effect_conflict');
        id = container.containerId;
        running = container.running;
        networks = container.networks;
        await options.settleBindings?.();
        // Detaching a running Caddy before Environment teardown leaves its
        // immutable NetworkMode behind. State.Error describes the previous
        // start, so compare with live inventory on every admitted setup.
        const listed = await run(['network', 'ls', '--no-trunc', '--format', '{{.ID}} {{.Name}}']);
        if (listed.code !== 0) return caddyFactUnavailable('caddyRoutedNetworks');
        const existing = new Set(listed.stdout.trim().split(/\s+/));
        const surviving = Object.fromEntries(Object.entries(networks).filter(([name, attachment]) => {
            const networkId = object(attachment)?.NetworkID;
            return existing.has(typeof networkId === 'string' && networkId ? networkId : name);
        }));
        const missingNetwork = Object.keys(surviving).length !== Object.keys(networks).length
            || typeof host.NetworkMode === 'string' && !existing.has(host.NetworkMode);
        networks = surviving;
        if (!bindingsMatch || missingNetwork) {
            // Docker publications and the primary network mode are immutable.
            // A deleted primary network prevents even an attached replacement
            // network from starting this container. Retain its durable mounts
            // and surviving attachments through the existing owned transition.
            // The current image is here before the running one goes away.
            if (config.Image !== nativeCaddyImage && (await run(['image', 'inspect', '--format', '{{.Id}}', nativeCaddyImage])).code !== 0) {
                const pulled = await run(['image', 'pull', '--quiet', nativeCaddyImage]);
                if (pulled.code !== 0) return caddyEffectFailed('create', pulled);
            }
            if (running) {
                const stopped = await run(['container', 'stop', '--', id]);
                if (stopped.code !== 0) return caddyEffectFailed('stop', stopped);
            }
            const removed = await run(['container', 'rm', '--', id]);
            if (removed.code !== 0) return caddyEffectFailed('rm', removed);
            create = true;
            running = false;
        }
    }
    if (create) {
        if (container.status !== 'observed') await options.settleBindings?.();
        const retainedNetworks = Object.keys(networks);
        const created = await run(['container', 'create', '--name', input.containerName, '--label', `${ownerLabel}=${ownerValue}`,
            '--restart', 'unless-stopped', '--user', containerUser, '--network', input.routedNetworks[0]!,
            ...expectedMounts.flatMap(mount => ['--mount', `type=bind,src=${mount.source},dst=${mount.target},readonly=${mount.readOnly}`]),
            ...exposures.flatMap(exposure => ['--publish', `${isIP(exposure.hostAddress) === 6 ? `[${exposure.hostAddress}]` : exposure.hostAddress}:${exposure.hostPort}:${exposure.containerPort ?? exposure.hostPort}/${exposure.protocol}`]),
            nativeCaddyImage, ...command]);
        if (created.code !== 0) return created.errorCode === 'ENOENT' ? caddyFactUnavailable('caddyContainer', created.errorCode)
            : caddyEffectFailed('create', created);
        id = created.stdout.trim();
        if (!id) throw new Error('Native Caddy creation outcome is unknown');
        networks = { [input.routedNetworks[0]!]: {} };
        const retained = await connectNativeCaddyNetworks({ dockerHost: input.dockerHost, containerId: id,
            observedNetworkNames: Object.keys(networks), networkNames: retainedNetworks }, options);
        if (retained.status !== 'ready') return retained;
        networks = Object.fromEntries([...retainedNetworks, input.routedNetworks[0]!].map(name => [name, {}]));
    }
    // Keep incumbent attachments for P41's all-replica drain. Existing route
    // content stays in Caddy's durable autosave through publication changes.
    const connected = await connectNativeCaddyNetworks({ dockerHost: input.dockerHost, containerId: id,
        observedNetworkNames: Object.keys(networks), networkNames: input.routedNetworks }, options);
    if (connected.status !== 'ready') return connected;
    if (!running) {
        const started = await startNativeCaddyContainer(input, id, options);
        if (started.status !== 'ready') return started;
    }
    if (container.status === 'observed' && input.publicBindings?.length) {
        try {
            if (!await ensurePublicCaddyConfig(input, container.host, options)) return caddyFactUnavailable('caddyAdminConfig');
        } catch (error) {
            options.signal?.throwIfAborted();
            return caddyFactUnavailable('caddyAdminConfig', error);
        }
    }
    return { status: 'ready', containerId: id };
}
