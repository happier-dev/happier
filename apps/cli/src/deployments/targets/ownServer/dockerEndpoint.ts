import type { ProjectNativeDockerPort, ProjectNativeRuntimeFacts } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';

/** Docker resolves the admitted tuple's context and host overrides. */
export async function readOwnServerDockerEndpoint(docker: ProjectNativeDockerPort, signal?: AbortSignal): Promise<Readonly<{ host: string | null }> | Readonly<{ parseError: unknown }>> {
    const endpoint = await docker.run(['context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}'], signal);
    try {
        const host: unknown = JSON.parse(endpoint.stdout.trim());
        return { host: endpoint.exitCode === 0 && !endpoint.stdoutTruncated && typeof host === 'string' ? host : null };
    } catch (parseError) { return { parseError }; }
}

/** The admitted Docker transport owns locality and its observed service facts own publication. */
export async function readOwnServerLoopbackPublishedPort(input: Readonly<{
    docker: ProjectNativeDockerPort;
    ports: NonNullable<ProjectNativeRuntimeFacts['configuration']>['ports'];
    containerPort: number;
    signal: AbortSignal;
}>): Promise<Readonly<{ kind: 'ready'; host: string; port: number } | { kind: 'unavailable'; parseError?: unknown }>> {
    input.signal.throwIfAborted();
    const endpoint = await readOwnServerDockerEndpoint(input.docker, input.signal);
    if ('parseError' in endpoint) return { kind: 'unavailable', parseError: endpoint.parseError };
    if (!endpoint.host || (!endpoint.host.startsWith('unix://') && !endpoint.host.startsWith('npipe://')))
        return { kind: 'unavailable' };
    const candidates = input.ports.filter(port => Number(port.target) === input.containerPort
        && port.protocol === 'tcp' && (port.bindAddress === '127.0.0.1' || port.bindAddress === '::1')
        && Number.isInteger(Number(port.published)) && Number(port.published) > 0 && Number(port.published) <= 65535);
    if (candidates.length !== 1) return { kind: 'unavailable' };
    const selected = candidates[0]!;
    return { kind: 'ready', host: selected.bindAddress!, port: Number(selected.published) };
}
