import { isIPv4 } from 'node:net';
import type { ProjectNativeContainerObservation, ProjectNativeDockerPort, ProjectNativeRuntimeFacts } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';

/** Docker resolves the admitted tuple's context and host overrides. */
export async function readOwnServerDockerEndpoint(docker: ProjectNativeDockerPort, signal?: AbortSignal): Promise<Readonly<{ host: string | null }> | Readonly<{ parseError: unknown }>> {
    const endpoint = await docker.run(['context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}'], signal);
    try {
        const host: unknown = JSON.parse(endpoint.stdout.trim());
        return { host: endpoint.exitCode === 0 && !endpoint.stdoutTruncated && typeof host === 'string' ? host : null };
    } catch (parseError) { return { parseError }; }
}

type Ports = NonNullable<ProjectNativeRuntimeFacts['configuration']>['ports'];
type PublishedPort = Readonly<{ kind: 'ready'; host: string; port: number } | { kind: 'unavailable'; parseError?: unknown }>;

async function readLocalDocker(docker: ProjectNativeDockerPort, signal: AbortSignal): Promise<Readonly<{ parseError?: unknown }> | null> {
    signal.throwIfAborted();
    const endpoint = await readOwnServerDockerEndpoint(docker, signal);
    if ('parseError' in endpoint) return { parseError: endpoint.parseError };
    return endpoint.host?.startsWith('unix://') || endpoint.host?.startsWith('npipe://') ? null : {};
}

function publishedTcpPorts(ports: Ports, containerPort: number) {
    return ports.filter(port => Number(port.target) === containerPort && port.protocol === 'tcp'
        && Number.isInteger(Number(port.published)) && Number(port.published) > 0 && Number(port.published) <= 65535);
}

/** The admitted Docker transport owns locality and its observed service facts own publication. */
export async function readOwnServerLoopbackPublishedPort(input: Readonly<{
    docker: ProjectNativeDockerPort; ports: Ports; containerPort: number; signal: AbortSignal;
}>): Promise<PublishedPort> {
    const refused = await readLocalDocker(input.docker, input.signal);
    if (refused) return { kind: 'unavailable', ...refused };
    const candidates = publishedTcpPorts(input.ports, input.containerPort)
        .filter(port => port.bindAddress === '127.0.0.1' || port.bindAddress === '::1');
    if (candidates.length !== 1) return { kind: 'unavailable' };
    const selected = candidates[0]!;
    return { kind: 'ready', host: selected.bindAddress!, port: Number(selected.published) };
}

/** Where a tunnel on this machine reaches a service: its published port, or on a native Linux
 * engine its container. Most Compose files and all built images publish no port at all. */
export async function readOwnServerTemporaryOriginEndpoint(input: Readonly<{
    docker: ProjectNativeDockerPort; ports: Ports; containers: readonly ProjectNativeContainerObservation[];
    containerPort: number; platform: NodeJS.Platform; signal: AbortSignal;
}>): Promise<PublishedPort> {
    const refused = await readLocalDocker(input.docker, input.signal);
    if (refused) return { kind: 'unavailable', ...refused };
    const loopback: Readonly<Record<string, string>> = { '127.0.0.1': '127.0.0.1', '0.0.0.0': '127.0.0.1', '::1': '::1', '::': '::1' };
    for (const bindAddress of Object.keys(loopback)) {
        const port = publishedTcpPorts(input.ports, input.containerPort).find(row => row.bindAddress === bindAddress);
        if (port) return { kind: 'ready', host: loopback[bindAddress]!, port: Number(port.published) };
    }
    if (input.platform !== 'linux' || input.docker.engineKind !== 'native' || input.docker.engineRootless) return { kind: 'unavailable' };
    for (const container of input.containers) {
        const inspected = await input.docker.run(['container', 'inspect', '--format', '{{json .NetworkSettings.Networks}}', container.id], input.signal);
        if (inspected.exitCode !== 0) continue;
        let networks: unknown;
        try { networks = JSON.parse(inspected.stdout); } catch (parseError) { return { kind: 'unavailable', parseError }; }
        for (const network of Object.values(networks ?? {})) {
            const address: unknown = (network as { IPAddress?: unknown } | null)?.IPAddress;
            if (typeof address === 'string' && isIPv4(address)) return { kind: 'ready', host: address, port: input.containerPort };
        }
    }
    return { kind: 'unavailable' };
}
