import { machineServiceNativeIdentityKeyV1 } from '@happier-dev/protocol/machines/machineServiceWatchesV1';
import type { MachineServiceRowV1, MachineServicesListInputV1 } from '@happier-dev/protocol/actions/specs/machine/services';

/** Sample the incumbent native readers once per advisory demand. Only the queried literals leave the Machine. */
export async function readMachineServicePreflightNativeMatches(
    query: NonNullable<MachineServicesListInputV1['preflight']>, signal: AbortSignal,
) {
    const ports = new Set(query.nativeTcpPorts ?? query.ports);
    const names = new Set(query.displayNames?.filter(name => /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/u.test(name)));
    const [listeners, containers] = await Promise.allSettled([
        ports.size === 0 ? [] : import('../inventory/platform/scan').then(async ({ scanPlatformLocalServices }) => (
            await scanPlatformLocalServices({ includeProcessFacts: false, listenerOwnerPids: [] })
        ).listeners.map(listener => listener.port)),
        names.size === 0 ? [] : readDockerNames(names, signal),
    ]);
    signal.throwIfAborted();
    const observedPorts = new Set(listeners.status === 'fulfilled' ? listeners.value : []);
    const observedNames = new Set(containers.status === 'fulfilled' ? containers.value : []);
    return { ports: [...ports].filter(port => observedPorts.has(port)), names: [...names].filter(name => observedNames.has(name)) };
}

async function readDockerNames(names: ReadonlySet<string>, signal: AbortSignal): Promise<string[]> {
    const [{ configuration }, { createOwnServerNativeRuntime }] = await Promise.all([
        import('@/configuration'), import('@/deployments/targets/ownServer/nativeRuntime'),
    ]);
    const cwd = configuration.happyHomeDir;
    const { exec } = createOwnServerNativeRuntime({ cwd, signal, isCurrent: () => !signal.aborted });
    const tool = await exec.systemTools.resolve({ toolId: 'docker', purpose: 'deployment-add-advisory', cwd, signal });
    // Docker container names reserve their literal names even after the container stops.
    const filters = [...names].flatMap(name => ['--filter', `name=^/${name.replaceAll('.', '\\.')}$`]);
    const result = await exec.run({ executable: tool.executable, cwd,
        args: ['container', 'ls', '--all', '--format', '{{.Names}}', ...filters] }, { signal });
    const termination = result.termination.observed;
    if (termination.kind !== 'exit' || termination.exitCode !== 0 || result.stdoutTruncated) return [];
    return new TextDecoder().decode(result.stdout).trim().split(/\r?\n/u);
}

/** P30 matches visible labels, retained container names, and native facts separately. Display names do not identify native instances. */
export function createMachineServicePreflightMatcher(query: MachineServicesListInputV1['preflight']) {
    if (!query) return (_row: MachineServiceRowV1 | null, _containerNames?: readonly string[]) => true;
    const ports = new Set(query.ports.map(String));
    const names = new Set(query.nativeNames.map(machineServiceNativeIdentityKeyV1));
    const displayNames = new Set(query.displayNames);
    return (row: MachineServiceRowV1 | null, containerNames?: readonly string[]): boolean => row !== null && (
        displayNames.has(row.name)
        || containerNames?.some(name => displayNames.has(name)) === true
        || row.nativeInstance !== undefined && names.has(machineServiceNativeIdentityKeyV1(row.nativeInstance))
        || row.port != null && ports.has(String(row.port))
        || row.configuration?.ports.some(port => port.published != null && ports.has(String(port.published))) === true
    );
}

/**
 * Projects the matched native container name onto the existing `native.displayName` field during a preflight read
 * so approval presenters display the colliding literal rather than an unrelated incumbent host port.
 */
export function projectMachineServicePreflightRow(
    row: MachineServiceRowV1,
    query: MachineServicesListInputV1['preflight'],
    containerNames?: readonly string[],
): MachineServiceRowV1 {
    if (!query || !containerNames?.length) return row;
    const displayNames = new Set(query.displayNames);
    const matchedContainerName = containerNames.find(name => displayNames.has(name));
    if (!matchedContainerName || row.native?.displayName === matchedContainerName) return row;
    return {
        ...row,
        native: {
            phase: row.native?.phase ?? 'unknown',
            readiness: row.native?.readiness ?? 'not_reported',
            ...(row.native?.composeServices ? { composeServices: row.native.composeServices } : {}),
            displayName: matchedContainerName,
        },
    };
}
