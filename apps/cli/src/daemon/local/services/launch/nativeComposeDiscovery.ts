import type { NativeComposeActivatedServiceFacts } from './nativeComposeLifecycle';
import { projectNativeComposeContainers } from './nativeComposeContainerInventory';
import { resolveNativeComposeCandidateProjectName } from './nativeComposeGeneration';
import { projectNativeComposeReview } from '@/workspaces/projectSetup/nativeComposeReview';
import { isNativeDefinitionRecord as record } from '@/workspaces/projectSetup/nativePackageScripts';
import { readNativeComposePorts } from './nativeComposePorts';
import { readNativeComposeEndpointCopiesRefusal } from './nativeComposeStartFirst';
import { hasNativeComposeWritableVolume } from './nativeComposeStorage';
import { createActionExecuteFailureError, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readPrivateServiceContainerRelayHost } from '@/deployments/targets/ownServer/privateServiceContainerBridge';
import { logger } from '@/ui/logger';
import { readDeploymentSourceForComposeWorkingDirectoryForHost } from '@/deployments/targets/ownServer/paths';

type TelemetryRelayCandidate = Readonly<{ containerId: string; host: string; networkIds: readonly string[] }>;
type NativeComposeSourceIdentity = Readonly<{ deploymentId: string; restorationForDeploymentId?: string; sourcePath: string }>;
type NativeComposeSource = NativeComposeSourceIdentity & Readonly<{ containerIds: readonly string[] }>;
type NativeComposeTarget = Readonly<{ environmentId: string; project: string; containerIds: readonly string[] }>;
type SourcedNativeComposeTarget = NativeComposeTarget & Readonly<{ sources: readonly [NativeComposeSource, ...NativeComposeSource[]] }>;

function projectSingleSource(target: SourcedNativeComposeTarget): NativeComposeTarget & NativeComposeSourceIdentity | null {
    const { sources: [source, ...others], ...identity } = target;
    if (others.length) return null;
    return { ...identity, ...source };
}

/** Native routing labels retain each replica's source, even when Compose scaled without recreating the incumbent. */
function readNativeComposeTargetForHost(rows: NonNullable<ReturnType<typeof projectNativeComposeContainers>>,
    input: Pick<ColdTargetInput, 'deploymentRoot' | 'environmentId' | 'environmentInstanceId'>
        & Readonly<{ composeService: string }>): SourcedNativeComposeTarget | null {
    const selected = rows.flatMap(row => {
        if (row.oneOff || row.service !== input.composeService || !row.workingDirectory) return [];
        const identity = readDeploymentSourceForComposeWorkingDirectoryForHost({
            deploymentRoot: input.deploymentRoot, workingDirectory: row.workingDirectory,
        });
        return identity?.environmentInstanceId === input.environmentInstanceId ? [{ row, identity }] : [];
    });
    const first = selected[0];
    if (!first || selected.some(({ row }) => row.composeProject !== first.row.composeProject)) return null;
    const bySource = new Map<string, NativeComposeSource & { containerIds: string[] }>();
    for (const { row, identity } of selected) {
        let source = bySource.get(identity.rootPath);
        if (!source) {
            source = { deploymentId: identity.deploymentId, sourcePath: identity.rootPath,
                ...(identity.restorationForDeploymentId ? { restorationForDeploymentId: identity.restorationForDeploymentId } : {}),
                containerIds: [] };
            bySource.set(identity.rootPath, source);
        }
        source.containerIds.push(row.id);
    }
    const [source, ...others] = bySource.values();
    if (!source) return null;
    return { environmentId: input.environmentId, project: first.row.composeProject,
        containerIds: selected.map(({ row }) => row.id), sources: [source, ...others] };
}

type ColdTarget<Target extends NativeComposeTarget> = Target & Readonly<{
    configuration: NativeComposeActivatedServiceFacts['configuration'] | undefined;
    containers: NonNullable<ReturnType<typeof projectNativeComposeContainers>>;
    telemetryRelayCandidates?: readonly TelemetryRelayCandidate[];
}>;

/** Native inspection supplies effective ports even when no activation render
 * survives. Never re-open runtime secrets or copy Config.Env/commands/paths. */
function readColdConfiguration(rows: readonly unknown[], target: SourcedNativeComposeTarget,
    composeService: string): ColdTarget<SourcedNativeComposeTarget>['configuration'] {
    const selected = rows.filter((row): row is Record<string, unknown> => record(row)
        && typeof row.Id === 'string' && target.containerIds.includes(row.Id));
    const first = selected[0];
    if (!first || selected.length !== target.containerIds.length || !record(first.Config) || !record(first.HostConfig)) return undefined;
    const ports = readNativeComposePorts(selected.map(row => record(row.NetworkSettings) ? row.NetworkSettings.Ports : undefined), value => value);
    if (!ports) return undefined;
    const host = first.HostConfig;
    const policy = record(host.RestartPolicy) ? host.RestartPolicy : undefined;
    const healthcheck = record(first.Config.Healthcheck) ? first.Config.Healthcheck : undefined;
    const mounts = Array.isArray(first.Mounts) ? first.Mounts.filter(record).map(mount => ({
        type: mount.Type, read_only: mount.RW === false, target: mount.Destination,
    })) : [];
    const publishedPorts = Object.values(record(host.PortBindings) ? host.PortBindings : {}).flatMap(bindings =>
        Array.isArray(bindings) ? bindings.filter(record).map(binding => ({ published: binding.HostPort })) : []);
    const copiesUnavailable = readNativeComposeEndpointCopiesRefusal({ network_mode: host.NetworkMode, ports: publishedPorts })
        ?? (hasNativeComposeWritableVolume({ volumes: mounts }) ? 'writable_volume' : undefined);
    // Reuse the warm native structural projector. Cold observations have no
    // activation masking lease, so mount paths remain unknown rather than copied.
    const configuration = projectNativeComposeReview({ services: { [composeService]: {
        deploy: { replicas: selected.length }, restart: policy?.Name,
        cpus: typeof host.NanoCpus === 'number' && host.NanoCpus > 0 ? host.NanoCpus / 1_000_000_000 : undefined,
        mem_limit: typeof host.Memory === 'number' && host.Memory > 0 ? host.Memory : undefined,
        ...(healthcheck ? { healthcheck: { disable: Array.isArray(healthcheck.Test) && healthcheck.Test[0] === 'NONE' } } : {}),
        volumes: mounts.map(({ type, read_only }) => ({ type, read_only })),
    } } }, target.sources[0].sourcePath, value => value).services[0];
    return configuration ? { ...configuration, ports, ...(copiesUnavailable ? { copiesUnavailable } : {}) } : undefined;
}

/** Project only the exact relay origin and network IDs, discarding authored
 * URLs, headers and other environment values at the Docker boundary. */
function readTelemetryRelayCandidates(rows: readonly unknown[], ids: readonly string[]): readonly TelemetryRelayCandidate[] {
    const slot = 'OTEL_EXPORTER_OTLP_ENDPOINT=';
    return rows.flatMap(row => {
        if (!record(row) || typeof row.Id !== 'string' || !ids.includes(row.Id)
            || !record(row.Config) || !Array.isArray(row.Config.Env)) return [];
        const value = row.Config.Env.find((entry: unknown): entry is string => typeof entry === 'string' && entry.startsWith(slot));
        const endpoint = value ? URL.parse(value.slice(slot.length)) : null;
        if (!endpoint || endpoint.href !== `http://${endpoint.hostname}:${endpoint.port}/`) return [];
        const host = readPrivateServiceContainerRelayHost({ host: endpoint.hostname, port: Number(endpoint.port) });
        if (!host) return [];
        const networks = record(row.NetworkSettings) && record(row.NetworkSettings.Networks) ? row.NetworkSettings.Networks : {};
        const networkIds = Object.values(networks).flatMap(network =>
            record(network) && typeof network.NetworkID === 'string' && network.NetworkID ? [network.NetworkID] : []);
        return [{ containerId: row.Id, host, networkIds }];
    });
}

/** Re-read only the admitted exporter containers when their native observation reports a start. */
export async function readNativeComposeTelemetryRelayCandidates(
    ids: readonly string[],
    run: (args: readonly string[]) => Promise<Readonly<{ exitCode: number | null; stdout: string }>>,
): Promise<readonly TelemetryRelayCandidate[]> {
    const inspected = await run(['inspect', '--type', 'container', ...ids]);
    if (inspected.exitCode !== 0) return [];
    try {
        const rows: unknown = JSON.parse(inspected.stdout);
        return Array.isArray(rows) ? readTelemetryRelayCandidates(rows, ids) : [];
    } catch (error) {
        logger.warnLocalFile('[Native Compose] Exporter inspection parse failed',
            projectActionFailureCauseV1(error, 'native_compose.telemetry_relay.parse', { allowUnknownErrorCode: false }));
        return [];
    }
}

type ColdTargetInput = Readonly<{
    deploymentRoot: string;
    environmentId: string;
    environmentInstanceId: string;
    projectName: string;
    composeServices: readonly string[];
    observeTelemetryRelay?: boolean;
    run(args: readonly string[]): Promise<Readonly<{ exitCode: number | null; stdout: string }>>;
}>;

type ColdGenerationInput = ColdTargetInput & Readonly<{ candidateForDeploymentId?: string }>;

/** Cold logs and serving-generation proofs require one source per service. */
export async function readColdNativeComposeTargetsForHost(input: ColdGenerationInput) {
    return (await readColdNativeComposeInventory(input, projectSingleSource))?.targets ?? null;
}

/** Retained service recovery proves every replica source before restoring an observation. */
export function readRetainedNativeComposeTargetsForHost(input: ColdGenerationInput) {
    return readColdNativeComposeInventory(input, target => target);
}

/** The deployment identifies the allowed candidate project. Each native row
 * identifies its own retained source, which can belong to an earlier release. */
async function readColdNativeComposeInventory<Target extends NativeComposeTarget>(input: ColdGenerationInput,
    project: (target: SourcedNativeComposeTarget) => Target | null): Promise<Readonly<{
    presentServices: ReadonlySet<string>;
    targets: readonly (ColdTarget<Target> | null)[];
}> | null> {
    const presentServices = new Set<string>();
    let selected: readonly (ColdTarget<Target> | null)[] | undefined;
    const projects = new Set([input.projectName]);
    if (input.candidateForDeploymentId !== undefined)
        projects.add(resolveNativeComposeCandidateProjectName(input.projectName, input.candidateForDeploymentId));
    for (const projectName of projects) {
        const inventory = await readColdNativeComposeProjectInventory({ ...input, projectName }, project,
            input.composeServices.length === 1 ? input.composeServices[0] : undefined);
        if (!inventory) return null;
        for (const service of inventory.presentServices) presentServices.add(service);
        const { targets } = inventory;
        if (!targets.some(Boolean)) continue;
        if (selected) throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_conflict',
            error: 'Native service generation is ambiguous' });
        selected = targets;
    }
    return { presentServices, targets: selected ?? input.composeServices.map(() => null) };
}

/** Retain the single-source proof used to settle interrupted releases. */
export function readColdNativeComposeProjectInventoryForHost(input: ColdTargetInput, onlyComposeService?: string) {
    return readColdNativeComposeProjectInventory(input, projectSingleSource, onlyComposeService);
}

async function readColdNativeComposeProjectInventory<Target extends NativeComposeTarget>(input: ColdTargetInput,
    project: (target: SourcedNativeComposeTarget) => Target | null, onlyComposeService?: string): Promise<Readonly<{
    hasContainers: boolean;
    presentServices: ReadonlySet<string>;
    targets: readonly (ColdTarget<Target> | null)[];
}> | null> {
    const listed = await input.run(['ps', '--all', '--no-trunc', '--filter', `label=com.docker.compose.project=${input.projectName}`,
        ...(onlyComposeService !== undefined ? ['--filter', `label=com.docker.compose.service=${onlyComposeService}`] : []),
        '--format', '{{.ID}}']);
    const ids = listed.stdout.trim().split('\n').filter(Boolean);
    if (listed.exitCode !== 0 || ids.some(id => !/^[a-f0-9]{64}$/u.test(id)) || new Set(ids).size !== ids.length) return null;
    const presentServices = new Set<string>();
    if (!ids.length) return { hasContainers: false, presentServices, targets: input.composeServices.map(() => null) };
    const inspected = await input.run(['inspect', '--type', 'container', ...ids]);
    if (inspected.exitCode !== 0) return null;
    let rows: unknown;
    try { rows = JSON.parse(inspected.stdout); } catch (error) {
        logger.warnLocalFile('[Native Compose] Discovery parse failed', projectActionFailureCauseV1(error, 'native_compose.discovery.parse', { allowUnknownErrorCode: false }));
        return null;
    }
    if (!Array.isArray(rows)) return null;
    const inspectedRows: readonly unknown[] = rows;
    const containers = projectNativeComposeContainers(inspectedRows, input.projectName);
    if (!containers || containers.length !== ids.length || containers.some(row => !ids.includes(row.id))) return null;
    for (const row of containers) {
        if (!row.oneOff && row.service !== undefined) presentServices.add(row.service);
    }
    const targets = input.composeServices.map(composeService => {
        const sourced = readNativeComposeTargetForHost(containers, { ...input, composeService });
        if (!sourced) return null;
        const target = project(sourced);
        return target ? { ...target, configuration: readColdConfiguration(inspectedRows, sourced, composeService),
            containers: containers.filter(row => target.containerIds.includes(row.id)),
            ...(input.observeTelemetryRelay ? { telemetryRelayCandidates: readTelemetryRelayCandidates(inspectedRows, target.containerIds) } : {}),
        } : null;
    });
    return { hasContainers: true, presentServices, targets };
}
