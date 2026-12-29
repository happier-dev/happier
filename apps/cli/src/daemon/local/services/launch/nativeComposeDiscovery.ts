import { projectNativeComposeContainers, resolveNativeComposeCandidateProjectName, type NativeComposeActivatedServiceFacts } from './nativeComposeLifecycle';
import { projectNativeComposeReview } from '@/workspaces/projectSetup/nativeComposeReview';
import { isNativeDefinitionRecord as record } from '@/workspaces/projectSetup/nativePackageScripts';
import { readNativeComposePorts } from './nativeComposePorts';
import { readNativeComposeEndpointCopiesRefusal } from './nativeComposeStartFirst';
import { hasNativeComposeWritableVolume } from './nativeComposeStorage';
import { createActionExecuteFailureError, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readPrivateServiceContainerRelayHost } from '@/deployments/targets/ownServer/privateServiceContainerBridge';
import { logger } from '@/ui/logger';
import { readDeploymentSourceForComposeWorkingDirectoryForHost } from '@/deployments/targets/ownServer/paths';

type TelemetryRelayCandidate = Readonly<{ host: string; networkIds: readonly string[] }>;

type NativeComposeLogTarget = Readonly<{
    environmentId: string; deploymentId: string; restorationForDeploymentId?: string;
    sourcePath: string; project: string; containerIds: readonly string[];
}>;

/** Cold logs consume native routing labels, never source or control custody. */
function readNativeComposeLogTargetForHost(rows: NonNullable<ReturnType<typeof projectNativeComposeContainers>>,
    input: Readonly<{ deploymentRoot: string; environmentId: string; environmentInstanceId: string;
        composeService: string }>): NativeComposeLogTarget | null {
    const selected = rows.flatMap(row => {
        if (row.oneOff || row.service !== input.composeService || !row.workingDirectory) return [];
        const identity = readDeploymentSourceForComposeWorkingDirectoryForHost({
            deploymentRoot: input.deploymentRoot, workingDirectory: row.workingDirectory,
        });
        return identity?.environmentInstanceId === input.environmentInstanceId ? [{ row, identity }] : [];
    });
    const first = selected[0];
    if (!first || selected.some(({ row, identity }) => row.composeProject !== first.row.composeProject
        || identity.deploymentId !== first.identity.deploymentId
        || identity.restorationForDeploymentId !== first.identity.restorationForDeploymentId)) return null;
    return { environmentId: input.environmentId, deploymentId: first.identity.deploymentId,
        ...(first.identity.restorationForDeploymentId ? { restorationForDeploymentId: first.identity.restorationForDeploymentId } : {}),
        sourcePath: first.identity.rootPath,
        project: first.row.composeProject, containerIds: selected.map(({ row }) => row.id) };
}

type ColdTarget = NativeComposeLogTarget & Readonly<{
    configuration: NativeComposeActivatedServiceFacts['configuration'] | undefined;
    containers: NonNullable<ReturnType<typeof projectNativeComposeContainers>>;
    telemetryRelayCandidates?: readonly TelemetryRelayCandidate[];
}>;

/** Native inspection supplies effective ports even when no activation render
 * survives. Never re-open runtime secrets or copy Config.Env/commands/paths. */
function readColdConfiguration(rows: readonly unknown[], target: NativeComposeLogTarget,
    composeService: string): ColdTarget['configuration'] {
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
    } } }, target.sourcePath, value => value).services[0];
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
        return [{ host, networkIds }];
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

/** Read-only generation selection shared by cold logs and retained observations.
 * The deployment identifies the allowed candidate project. Each native row
 * identifies its own retained source, which can belong to an earlier release. */
export async function readColdNativeComposeTargetsForHost(input: ColdTargetInput & Readonly<{
    candidateForDeploymentId?: string;
}>): Promise<readonly (ColdTarget | null)[] | null> {
    let selected: readonly (ColdTarget | null)[] | undefined;
    const projects = new Set([input.projectName]);
    if (input.candidateForDeploymentId !== undefined)
        projects.add(resolveNativeComposeCandidateProjectName(input.projectName, input.candidateForDeploymentId));
    for (const projectName of projects) {
        const inventory = await readColdNativeComposeProjectInventoryForHost({ ...input, projectName },
            input.composeServices.length === 1 ? input.composeServices[0] : undefined);
        if (!inventory) return null;
        const { targets } = inventory;
        if (!targets.some(Boolean)) continue;
        if (selected) throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_conflict',
            error: 'Native service generation is ambiguous' });
        selected = targets;
    }
    return selected ?? input.composeServices.map(() => null);
}

/** Read the whole project unless the caller only needs a specific service's inventory. */
export async function readColdNativeComposeProjectInventoryForHost(input: ColdTargetInput, onlyComposeService?: string): Promise<Readonly<{
    hasContainers: boolean;
    targets: readonly (ColdTarget | null)[];
}> | null> {
    const listed = await input.run(['ps', '--all', '--no-trunc', '--filter', `label=com.docker.compose.project=${input.projectName}`,
        ...(onlyComposeService !== undefined ? ['--filter', `label=com.docker.compose.service=${onlyComposeService}`] : []),
        '--format', '{{.ID}}']);
    const ids = listed.stdout.trim().split('\n').filter(Boolean);
    if (listed.exitCode !== 0 || ids.some(id => !/^[a-f0-9]{64}$/u.test(id)) || new Set(ids).size !== ids.length) return null;
    if (!ids.length) return { hasContainers: false, targets: input.composeServices.map(() => null) };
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
    const targets = input.composeServices.map(composeService => {
        const target = readNativeComposeLogTargetForHost(containers, { ...input, composeService });
        return target ? { ...target, configuration: readColdConfiguration(inspectedRows, target, composeService),
            containers: containers.filter(row => target.containerIds.includes(row.id)),
            ...(input.observeTelemetryRelay ? { telemetryRelayCandidates: readTelemetryRelayCandidates(inspectedRows, target.containerIds) } : {}),
        } : null;
    });
    return { hasContainers: true, targets };
}
