import { setTimeout as delay } from 'node:timers/promises';
import type { MachineRecipeStepV1, MachineSetupApplyResultV1 } from './index.js';
import type { MachineSetupNativeCommand, MachineSetupNativeCommandResult } from './nativeBackend.js';
import { CLOUDFLARE_TUNNEL_CONNECTOR_LIMIT, DEFAULT_CLOUDFLARE_TUNNEL_CONNECTORS_PER_MACHINE } from '@happier-dev/protocol/deployments/cloudflareTunnelConnectorsV1';
import { compareVersions } from '../update/compareVersions.js';

/** Actor-selected private Domain config, never a host-selected image default. */
export type NativeCloudflareConnectorSelection = Readonly<{ imageRef: string; version: string }>;
export type NativeCloudflareConnectorInput = Readonly<{
    tunnelId: string; connector: NativeCloudflareConnectorSelection;
    connectorsPerMachine?: number;
    /** P41's captured container origin supplies this exact network. */
    networkName: string; grantRef: string;
}>;
export type NativeCloudflareConnectorObservation =
    | Readonly<{ status: 'ready' | 'stopped'; containerId: string }>
    | Readonly<{ status: 'needs_setup' }>
    | Readonly<{ status: 'unavailable'; reason: 'required_fact_unavailable' | 'foreign_effect_conflict' | 'native_effect_failed';
        details?: Readonly<{ requiredFact: string }> }>;
export type NativeCloudflareConnectorResult = NativeCloudflareConnectorObservation
    | Readonly<{ status: 'outcome_unknown'; reason: 'native_effect_failed'; details?: Readonly<{ requiredFact: 'cloudflare_connector_running' }> }>;
export type NativeCloudflareConnectorRemovalResult =
    | Readonly<{ status: 'removed' }>
    | Extract<NativeCloudflareConnectorObservation, { status: 'unavailable' }>
    | Readonly<{ status: 'outcome_unknown'; reason: 'native_effect_failed' }>;
type ContainerInput = Omit<NativeCloudflareConnectorInput, 'grantRef'>;
type NativeOptions = Readonly<{
    /** The containing P30 admission supplies its already-selected Docker transport. */
    run(command: MachineSetupNativeCommand): Promise<MachineSetupNativeCommandResult>;
    signal?: AbortSignal;
}>;
const ownerLabel = 'dev.happier.machine-setup.recipe';
const ownerValue = 'cloudflare-connector@1';
export const nativeCloudflareConnectorProfile = {
    id: 'cloudflared',
    revision: 1,
    recipeId: ownerValue,
} as const;
const tokenStepId = 'cloudflare-connector-token';
// The vendor's documented first metrics port, fixed only inside this private
// connector namespace. No host publish, host listener, allocator or poller.
const metricsAddress = '127.0.0.1:20241';
// cloudflared answers /ready with 503 until its first edge connection
// registers, ~1 s after start (real 2026.10.0, 2026-11-15), and retries its
// own edge connection from 1 s. Ask at that pace; this is not a deadline.
const readinessPaceMs = 1_000;
const unavailable = (reason: Extract<NativeCloudflareConnectorObservation, { status: 'unavailable' }>['reason'], requiredFact?: string) =>
    ({ status: 'unavailable' as const, reason, ...(requiredFact ? { details: { requiredFact } } : {}) });
function isObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function object(value: unknown): Record<string, unknown> | undefined { return isObject(value) ? value : undefined; }
function tokenPath(tunnelId: string): string {
    return `/etc/cloudflared/happier-${encodeURIComponent(tunnelId)}.token`;
}
function containerName(tunnelId: string, index = 1): string {
    const base = `happier-cloudflared-${tunnelId}`;
    return index === 1 ? base : `${base}-${index}`;
}
function command(input: ContainerInput): string[] {
    // The empty CLI token overrides image env/config token defaults. The
    // vendor then reads token-file; no credential bytes occur in arguments.
    return ['tunnel', '--no-autoupdate', '--metrics', metricsAddress, 'run', '--token=', '--token-file', tokenPath(input.tunnelId)];
}
function supportedVersion(version: string): boolean {
    // compareVersions has a lexical fallback for other consumers. Admit this
    // native numeric release spelling before asking it for the ordered floor.
    return /^\d+\.\d+\.\d+$/.test(version) && compareVersions(version, '2025.4.0') >= 0;
}
function runDocker(options: NativeOptions, args: readonly string[]) {
    options.signal?.throwIfAborted();
    return options.run({ executable: 'docker', args, ...(options.signal ? { signal: options.signal } : {}) });
}
/** P20 alone opens the grant and applies its normal protected-file writer. */
export function createCloudflareConnectorSetupSteps(input: Pick<NativeCloudflareConnectorInput, 'tunnelId' | 'grantRef'>): MachineRecipeStepV1[] {
    return [
        { id: 'cloudflare-connector-directory', kind: 'directory', path: '/etc/cloudflared', owner: 'root', group: 'root',
            mode: 0o755, protectedAncestors: true },
        { id: tokenStepId, kind: 'file', path: tokenPath(input.tunnelId), owner: 'root', group: 'root', mode: 0o600,
            content: { kind: 'secretGrant', grantRef: input.grantRef } },
    ];
}
/** The reviewed parent selected this exact connector for retirement. P20
 * opens the expected bytes privately and removes only an exact protected-file
 * match; the consumer neither hashes nor unlinks the token. Keep the shared
 * /etc/cloudflared directory and every other connector's file intact. */
export function createCloudflareConnectorRemovalSteps(input: Pick<NativeCloudflareConnectorInput, 'tunnelId' | 'grantRef'>): MachineRecipeStepV1[] {
    return [{ id: tokenStepId, kind: 'file', state: 'absent', path: tokenPath(input.tunnelId),
        owner: 'root', group: 'root', mode: 0o600,
        content: { kind: 'secretGrant', grantRef: input.grantRef } }];
}
function escapeDockerName(name: string): string { return name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

type OwnedConnectorDeclaration = Readonly<{
    status: 'observed';
    containerId: string;
    containerName: string;
    tunnelId: string;
    replicaIndex: number;
    running: boolean;
}>;

function parseOwnedCloudflareConnectorContainer(raw: unknown): OwnedConnectorDeclaration | Readonly<{
    status: 'unavailable'; reason: 'required_fact_unavailable' | 'foreign_effect_conflict';
}> {
    const row = object(raw);
    const config = object(row?.Config), host = object(row?.HostConfig), state = object(row?.State);
    const networks = object(object(row?.NetworkSettings)?.Networks);
    if (!row || typeof row.Id !== 'string' || !/^[a-f0-9]{64}$/u.test(row.Id)
        || typeof row.Name !== 'string' || !row.Name.startsWith('/') || row.Name.length === 1
        || typeof state?.Running !== 'boolean' || !config || !host || !networks) {
        return { status: 'unavailable', reason: 'required_fact_unavailable' };
    }
    const mounts = Array.isArray(host.Mounts) ? host.Mounts : [];
    const mount = mounts.length === 1 ? object(mounts[0]) : undefined;
    const ports = host.PortBindings === null ? {} : object(host.PortBindings);
    const capAdd = host.CapAdd === null ? [] : host.CapAdd;
    const tokenMatch = typeof mount?.Target === 'string'
        ? /^\/etc\/cloudflared\/happier-([^/]+)\.token$/u.exec(mount.Target)
        : null;
    if (!tokenMatch) return { status: 'unavailable', reason: 'foreign_effect_conflict' };
    let tunnelId: string;
    try { tunnelId = decodeURIComponent(tokenMatch[1]!); } catch { return { status: 'unavailable', reason: 'foreign_effect_conflict' }; }
    if (!tunnelId || tokenPath(tunnelId) !== mount?.Target) return { status: 'unavailable', reason: 'foreign_effect_conflict' };
    const name = row.Name.slice(1);
    const primary = containerName(tunnelId);
    let replicaIndex = 1;
    if (name !== primary) {
        if (!name.startsWith(`${primary}-`)) return { status: 'unavailable', reason: 'foreign_effect_conflict' };
        const parsedIndex = Number(name.slice(primary.length + 1));
        if (!Number.isInteger(parsedIndex) || parsedIndex < 2 || parsedIndex > CLOUDFLARE_TUNNEL_CONNECTOR_LIMIT
            || name !== containerName(tunnelId, parsedIndex)) {
            return { status: 'unavailable', reason: 'foreign_effect_conflict' };
        }
        replicaIndex = parsedIndex;
    }
    const expectedCmd = ['tunnel', '--no-autoupdate', '--metrics', metricsAddress, 'run', '--token=', '--token-file', tokenPath(tunnelId)];
    if (object(config.Labels)?.[ownerLabel] !== ownerValue
        || config.User !== '0:0'
        || JSON.stringify(config.Entrypoint) !== JSON.stringify(['cloudflared'])
        || JSON.stringify(config.Cmd) !== JSON.stringify(expectedCmd)
        || object(host.RestartPolicy)?.Name !== 'unless-stopped'
        || typeof host.NetworkMode !== 'string' || !host.NetworkMode
        || Object.keys(networks).length !== 1 || !Object.hasOwn(networks, host.NetworkMode)
        || host.Privileged !== false || host.ReadonlyRootfs !== true || host.PublishAllPorts !== false
        || !ports || Object.keys(ports).length !== 0 || Array.isArray(host.Binds) && host.Binds.length > 0
        || !Array.isArray(capAdd) || capAdd.length !== 0
        || !Array.isArray(host.CapDrop) || !host.CapDrop.includes('ALL')
        || !Array.isArray(host.SecurityOpt) || !host.SecurityOpt.includes('no-new-privileges')
        || mount?.Type !== 'bind' || mount.Source !== tokenPath(tunnelId)
        || mount.Target !== tokenPath(tunnelId) || mount.ReadOnly !== true) {
        return { status: 'unavailable', reason: 'foreign_effect_conflict' };
    }
    return { status: 'observed', containerId: row.Id, containerName: name, tunnelId, replicaIndex, running: state.Running };
}

/** Recover positively recipe-owned cloudflared containers without launching or querying edge readiness. */
export async function readNativeCloudflareConnectorDeclarations(options: NativeOptions): Promise<
    | Readonly<{ status: 'declared'; recipeId: string; connectors: readonly Omit<OwnedConnectorDeclaration, 'status'>[] }>
    | Readonly<{ status: 'needs_setup' }>
    | Readonly<{ status: 'unavailable'; reason: 'required_fact_unavailable' }>
> {
    const listed = await runDocker(options, ['container', 'ls', '--all', '--no-trunc', '--filter',
        `label=${ownerLabel}=${ownerValue}`, '--format', '{{json .ID}}']);
    if (listed.code !== 0) return { status: 'unavailable', reason: 'required_fact_unavailable' };
    let ids: unknown[];
    try { ids = listed.stdout.trim() ? listed.stdout.trim().split('\n').map(line => JSON.parse(line)) : []; }
    catch { return { status: 'unavailable', reason: 'required_fact_unavailable' }; }
    const containerIds = ids.filter((id): id is string => typeof id === 'string' && /^[a-f0-9]{64}$/u.test(id));
    if (containerIds.length === 0) return { status: 'needs_setup' };
    const inspected = await runDocker(options, ['container', 'inspect', '--', ...containerIds]);
    if (inspected.code !== 0) return { status: 'unavailable', reason: 'required_fact_unavailable' };
    let rows: unknown;
    try { rows = JSON.parse(inspected.stdout); } catch { return { status: 'unavailable', reason: 'required_fact_unavailable' }; }
    if (!Array.isArray(rows)) return { status: 'unavailable', reason: 'required_fact_unavailable' };
    const connectors: Omit<OwnedConnectorDeclaration, 'status'>[] = [];
    for (const raw of rows) {
        const parsed = parseOwnedCloudflareConnectorContainer(raw);
        if (parsed.status === 'observed') {
            const { status: _status, ...connector } = parsed;
            connectors.push(connector);
        }
    }
    if (connectors.length === 0) return { status: 'needs_setup' };
    connectors.sort((a, b) => a.containerId.localeCompare(b.containerId));
    return { status: 'declared', recipeId: ownerValue, connectors };
}

export function nativeCloudflareConnectorContainerMatchesDeclaration(raw: unknown): boolean {
    return parseOwnedCloudflareConnectorContainer(raw).status === 'observed';
}

type OwnedContainer = Readonly<{ status: 'observed'; containerId: string; running: boolean; restarts: number }>;
async function inspect(input: ContainerInput, options: NativeOptions, name: string): Promise<OwnedContainer
    | Exclude<NativeCloudflareConnectorObservation, { status: 'ready' | 'stopped' }>> {
    const listed = await runDocker(options, ['container', 'ls', '--all', '--no-trunc', '--filter',
        `name=^/${escapeDockerName(name)}$`, '--format', '{{json .ID}}']);
    if (listed.code !== 0) return unavailable('required_fact_unavailable', 'cloudflare_connector_inventory');
    let ids: unknown[];
    try { ids = listed.stdout.trim() ? listed.stdout.trim().split('\n').map(line => JSON.parse(line)) : []; }
    catch { return unavailable('required_fact_unavailable', 'cloudflare_connector_inventory'); }
    if (ids.length !== 1) return ids.length === 0 ? { status: 'needs_setup' } : unavailable('required_fact_unavailable', 'unique_cloudflare_connector');
    if (typeof ids[0] !== 'string' || !ids[0]) return unavailable('required_fact_unavailable', 'cloudflare_connector_identity');
    const result = await runDocker(options, ['container', 'inspect', '--', ids[0]]);
    if (result.code !== 0) return unavailable('required_fact_unavailable', 'cloudflare_connector_inspection');
    let raw: unknown;
    try { raw = JSON.parse(result.stdout); } catch { return unavailable('required_fact_unavailable', 'cloudflare_connector_inspection'); }
    const row = Array.isArray(raw) && raw.length === 1 ? object(raw[0]) : undefined;
    const config = object(row?.Config), host = object(row?.HostConfig), state = object(row?.State);
    const networks = object(object(row?.NetworkSettings)?.Networks);
    if (!row || row.Id !== ids[0] || typeof state?.Running !== 'boolean' || !config || !host || !networks) {
        return unavailable('required_fact_unavailable', 'cloudflare_connector_configuration');
    }
    const mounts = Array.isArray(host.Mounts) ? host.Mounts : [];
    const mount = mounts.length === 1 ? object(mounts[0]) : undefined;
    const ports = host.PortBindings === null ? {} : object(host.PortBindings);
    const capAdd = host.CapAdd === null ? [] : host.CapAdd;
    if (row.Name !== `/${name}` || object(config.Labels)?.[ownerLabel] !== ownerValue
        || config.Image !== input.connector.imageRef || config.User !== '0:0'
        || JSON.stringify(config.Entrypoint) !== JSON.stringify(['cloudflared'])
        || JSON.stringify(config.Cmd) !== JSON.stringify(command(input))
        || object(host.RestartPolicy)?.Name !== 'unless-stopped' || host.NetworkMode !== input.networkName
        || Object.keys(networks).length !== 1 || !Object.hasOwn(networks, input.networkName)
        || host.Privileged !== false || host.ReadonlyRootfs !== true || host.PublishAllPorts !== false
        || !ports || Object.keys(ports).length !== 0 || Array.isArray(host.Binds) && host.Binds.length > 0
        || !Array.isArray(capAdd) || capAdd.length !== 0
        || !Array.isArray(host.CapDrop) || !host.CapDrop.includes('ALL')
        || !Array.isArray(host.SecurityOpt) || !host.SecurityOpt.includes('no-new-privileges')
        || mount?.Type !== 'bind' || mount.Source !== tokenPath(input.tunnelId)
        || mount.Target !== tokenPath(input.tunnelId) || mount.ReadOnly !== true) return unavailable('foreign_effect_conflict');
    // A manual start resets Docker's policy RestartCount, so after our start any
    // count means cloudflared exited and the unless-stopped policy relaunched it.
    return { status: 'observed', containerId: ids[0], running: state.Running,
        restarts: typeof state.RestartCount === 'number' ? state.RestartCount : 0 };
}
type Connecting = Readonly<{ status: 'connecting' }>;
async function observeContainer(
    input: NativeCloudflareConnectorInput,
    options: NativeOptions,
    container: OwnedContainer,
    started = false,
): Promise<NativeCloudflareConnectorObservation | Connecting> {
    options.signal?.throwIfAborted();
    if (!container.running || started && container.restarts > 0) return { status: 'stopped', containerId: container.containerId };
    const version = await runDocker(options, ['exec', '--user', '0:0', container.containerId, 'cloudflared', '--version']);
    const observed = /^cloudflared version (\d+\.\d+\.\d+)(?:[ \t].*)?\r?\n?$/.exec(version.stdout)?.[1];
    if (version.code !== 0 || observed !== input.connector.version) return unavailable('required_fact_unavailable', 'cloudflare_connector_version');
    const ready = await runDocker(options, ['exec', '--user', '0:0', container.containerId,
        'cloudflared', 'tunnel', '--metrics', metricsAddress, 'ready']);
    if (ready.code !== 0) return started ? { status: 'connecting' } : unavailable('native_effect_failed');
    return { status: 'ready', containerId: container.containerId };
}
async function observe(input: NativeCloudflareConnectorInput, options: NativeOptions, name: string): Promise<NativeCloudflareConnectorObservation>;
async function observe(input: NativeCloudflareConnectorInput, options: NativeOptions, name: string,
    started: true): Promise<NativeCloudflareConnectorObservation | Connecting>;
async function observe(input: NativeCloudflareConnectorInput, options: NativeOptions, name: string,
    started = false): Promise<NativeCloudflareConnectorObservation | Connecting> {
    options.signal?.throwIfAborted();
    try {
        const container = await inspect(input, options, name);
        if (container.status !== 'observed') return container;
        return await observeContainer(input, options, container, started);
    } catch {
        options.signal?.throwIfAborted();
        return unavailable('required_fact_unavailable', 'cloudflare_native_observation');
    }
}
/** Config.User is reviewed intent, not a rootless/userns access proof. The
 * fixed entrypoint and empty-token override make native readiness depend on
 * token-file startup; the real unreadable-mount counterexample is required. */
export async function observeNativeCloudflareConnector(input: NativeCloudflareConnectorInput,
    options: NativeOptions): Promise<NativeCloudflareConnectorObservation> {
    if (!supportedVersion(input.connector.version)) return unavailable('required_fact_unavailable', 'supported_cloudflare_connector_version');
    const count = input.connectorsPerMachine ?? DEFAULT_CLOUDFLARE_TUNNEL_CONNECTORS_PER_MACHINE;
    const names = Array.from({ length: count }, (_, idx) => containerName(input.tunnelId, idx + 1));
    const observations = await Promise.all(names.map(name => observe(input, options, name)));
    return observations.find(observed => observed.status !== 'ready') ?? observations[0]!;
}
/** Same admitted native operation, after the real P20 file result. No service
 * process belongs to Happier's daemon lifetime, and no local retry is added.
 * An image change requires explicit reviewed retirement using the OLD captured
 * selection, then recreation with the NEW one; config mismatch never authorizes
 * deleting a container. Actual version/readiness failure after start stays an
 * honest partial outcome rather than pretending the root file was not written. */
type ApplyOptions = NativeOptions & Readonly<{ setupResult: MachineSetupApplyResultV1 }>;
export async function ensureNativeCloudflareConnector(input: NativeCloudflareConnectorInput,
    options: ApplyOptions): Promise<NativeCloudflareConnectorResult> {
    options.signal?.throwIfAborted();
    if (options.setupResult.status !== 'applied') return { status: 'needs_setup' };
    if (!supportedVersion(input.connector.version)) return unavailable('required_fact_unavailable', 'supported_cloudflare_connector_version');
    const count = input.connectorsPerMachine ?? DEFAULT_CLOUDFLARE_TUNNEL_CONNECTORS_PER_MACHINE;
    const names = Array.from({ length: count }, (_, idx) => containerName(input.tunnelId, idx + 1));
    const results = await Promise.all(names.map(name => ensureReplica(input, options, name)));
    const failed = results.find(result => result.status !== 'ready');
    if (failed) return failed;
    const retired = await removeReplicas(input, options, count);
    return retired.status === 'removed' ? results[0]! : retired;
}
async function ensureReplica(input: NativeCloudflareConnectorInput, options: ApplyOptions, name: string): Promise<NativeCloudflareConnectorResult> {
    let issued = false;
    try {
        const container = await inspect(input, options, name);
        if (container.status === 'unavailable') return container;
        let id: string;
        if (container.status === 'needs_setup') {
            issued = true;
            const created = await runDocker(options, ['container', 'create', '--name', name,
                '--label', `${ownerLabel}=${ownerValue}`, '--restart', 'unless-stopped', '--user', '0:0',
                '--network', input.networkName, '--entrypoint', 'cloudflared', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
                '--mount', `type=bind,src=${tokenPath(input.tunnelId)},dst=${tokenPath(input.tunnelId)},readonly`,
                '--', input.connector.imageRef, ...command(input)]);
            id = created.stdout.trim();
            if (created.code !== 0 || !id) return { status: 'outcome_unknown', reason: 'native_effect_failed' };
            const started = await runDocker(options, ['container', 'start', '--', id]);
            if (started.code !== 0) return { status: 'outcome_unknown', reason: 'native_effect_failed' };
        } else {
            id = container.containerId;
            if (!container.running || options.setupResult.completedStepIds.includes(tokenStepId)) {
                issued = true;
                // P20's atomic file replacement creates a new inode. Restart
                // re-establishes the bind mount at the same exact private path.
                const settled = await runDocker(options, ['container', container.running ? 'restart' : 'start', '--', id]);
                if (settled.code !== 0) return { status: 'outcome_unknown', reason: 'native_effect_failed' };
            }
        }
        if (!issued && container.status === 'observed') {
            return await observeContainer(input, options, container, false) as NativeCloudflareConnectorObservation;
        }
        // The started container's own exit and the operation's cancel bound
        // this wait; a connector that never connects stays visibly pending.
        for (;;) {
            const verified = await observe(input, options, name, true);
            if (verified.status === 'ready') return verified;
            if (verified.status === 'stopped') return { status: 'outcome_unknown', reason: 'native_effect_failed',
                details: { requiredFact: 'cloudflare_connector_running' } };
            if (verified.status !== 'connecting') return { status: 'outcome_unknown', reason: 'native_effect_failed' };
            await delay(readinessPaceMs, undefined, options.signal ? { signal: options.signal } : undefined);
        }
    } catch {
        options.signal?.throwIfAborted();
        return issued ? { status: 'outcome_unknown', reason: 'native_effect_failed' } : unavailable('required_fact_unavailable', 'cloudflare_native_observation');
    }
}
/** Call only after the owning reviewed Domain operation chose retirement.
 * No shared/last-consumer policy is re-decided here. Root file removal follows
 * this settlement through P20's private secretGrant absence operand;
 * never unlink the protected file from this container adapter. */
export async function removeNativeCloudflareConnector(input: ContainerInput,
    options: NativeOptions): Promise<NativeCloudflareConnectorRemovalResult> {
    return removeReplicas(input, options, 0);
}

async function removeReplicas(input: ContainerInput, options: NativeOptions, retained: number): Promise<NativeCloudflareConnectorRemovalResult> {
    options.signal?.throwIfAborted();
    let names: unknown[];
    const primary = containerName(input.tunnelId);
    try {
        const listed = await runDocker(options, ['container', 'ls', '--all', '--filter',
            `name=^/${escapeDockerName(primary)}(-[0-9]+)?$`, '--format', '{{json .Names}}']);
        if (listed.code !== 0) return unavailable('required_fact_unavailable', 'cloudflare_connector_inventory');
        names = listed.stdout.trim() ? listed.stdout.trim().split('\n').map(line => JSON.parse(line)) : [];
    } catch {
        options.signal?.throwIfAborted();
        return unavailable('required_fact_unavailable', 'cloudflare_connector_inventory');
    }
    const ownedNames = new Set<string>();
    for (const name of names) {
        if (typeof name !== 'string' || name !== primary && !name.startsWith(`${primary}-`)) {
            return unavailable('required_fact_unavailable', 'cloudflare_connector_inventory');
        }
        const index = name === primary ? 1 : Number(name.slice(primary.length + 1));
        if (Number.isInteger(index) && index > retained && index <= CLOUDFLARE_TUNNEL_CONNECTOR_LIMIT
            && name === containerName(input.tunnelId, index)) ownedNames.add(name);
    }
    const removals = await Promise.all([...ownedNames].map(name => removeReplica(input, options, name)));
    return removals.find(removed => removed.status !== 'removed') ?? { status: 'removed' };
}

async function removeReplica(input: ContainerInput, options: NativeOptions, name: string): Promise<NativeCloudflareConnectorRemovalResult> {
    let issued = false;
    try {
        const container = await inspect(input, options, name);
        if (container.status === 'unavailable') return container;
        if (container.status === 'needs_setup') return { status: 'removed' };
        issued = true;
        if (container.running) {
            const stopped = await runDocker(options, ['container', 'stop', '--', container.containerId]);
            if (stopped.code !== 0) return { status: 'outcome_unknown', reason: 'native_effect_failed' };
        }
        const removed = await runDocker(options, ['container', 'rm', '--', container.containerId]);
        return removed.code === 0 ? { status: 'removed' } : { status: 'outcome_unknown', reason: 'native_effect_failed' };
    } catch {
        options.signal?.throwIfAborted();
        return issued ? { status: 'outcome_unknown', reason: 'native_effect_failed' } : unavailable('required_fact_unavailable', 'cloudflare_native_observation');
    }
}
