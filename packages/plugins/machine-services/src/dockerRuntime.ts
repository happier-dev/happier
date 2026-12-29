import { isPluginError, PluginError, type Disposable, type PluginCancellationOptions, type PluginInvocationContext,
    type PluginProjectNativeFailureV1 } from '@happier-dev/plugin-sdk';
import type { ManagedServiceNativeInstanceV1, ManagedServiceNativeLogReadV1, ManagedServiceNativeLogWatchV1,
    ManagedServiceNativeLogResultV1, ManagedServiceNativeObservationV1 } from '@happier-dev/plugin-sdk/managed-services';
import { shouldCorrelateListeners, listenerResourceId } from './listener.js';

export const docker = { kind: 'systemTool', id: 'docker' } as const;
export const composeProjectLabel = 'com.docker.compose.project';
export const dockerContainerId = /^[a-f0-9]{64}$/u;

export type DockerContainer = Readonly<{
    id: string;
    name?: string;
    labels: Readonly<Record<string, unknown>>;
    state: string;
    health?: string;
    socketIds?: readonly string[];
}>;

export const unknownDockerObservation: ManagedServiceNativeObservationV1 =
    { phase: 'unknown', readiness: 'not_reported', endpoint: null };

export function observeDockerContainers(rows: readonly Pick<DockerContainer, 'state' | 'health'>[],
    displayName: string): ManagedServiceNativeObservationV1 {
    if (!rows.length) return unknownDockerObservation;
    if (rows.every(row => ['created', 'exited', 'dead'].includes(row.state))) {
        return { phase: 'stopped', readiness: 'not_reported', endpoint: null, displayName };
    }
    if (rows.some(row => row.state !== 'running')) return { ...unknownDockerObservation, displayName };
    return { phase: 'running', readiness: rows.every(row => row.health === 'healthy') ? 'ready'
        : rows.some(row => row.health === 'unhealthy' || row.health === 'starting') ? 'not_ready' : 'not_reported',
        endpoint: null, displayName };
}

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Docker inspect's effective publications, including exposed but unpublished targets. */
export function readDockerPortBindings(published: unknown): readonly {
    target: number; published: string | null; host_ip: string | null; protocol: string;
}[] | null {
    if (published === null) return [];
    if (!record(published)) return null;
    const ports = [];
    for (const [key, bindings] of Object.entries(published)) {
        const port = /^([0-9]+)\/([^/]+)$/u.exec(key);
        if (!port) return null;
        const target = Number(port[1]);
        const protocol = port[2]!;
        if (bindings === null) {
            ports.push({ target, published: null, host_ip: null, protocol });
            continue;
        }
        if (!Array.isArray(bindings)) return null;
        for (const binding of bindings) {
            if (!record(binding) || typeof binding.HostIp !== 'string' || typeof binding.HostPort !== 'string') return null;
            ports.push({ target, published: binding.HostPort, host_ip: binding.HostIp, protocol });
        }
    }
    return ports;
}

async function localDockerEngine(context: PluginInvocationContext, options?: PluginCancellationOptions): Promise<boolean> {
    const result = await command(['context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}'], context, options);
    if (!result.complete) return false;
    try {
        const endpoint: unknown = JSON.parse(result.stdout);
        return typeof endpoint === 'string' && (endpoint.startsWith('unix:///') || endpoint.startsWith('npipe:////./pipe/'));
    } catch { return false; }
}

export function dockerFailure(error: unknown, options?: PluginCancellationOptions,
    unavailableCode = 'docker_native_unavailable'): PluginProjectNativeFailureV1 {
    if (isPluginError(error) && error.code === 'plugin_exec_termination_incomplete') throw error;
    if (options?.signal?.aborted) return { kind: 'cancelled', code: 'native_adapter_cancelled' };
    return { kind: 'unavailable', code: isPluginError(error) ? error.code : unavailableCode };
}

export async function command(args: readonly string[], context: PluginInvocationContext, options?: PluginCancellationOptions) {
    const result = await context.services.exec.run({ executable: docker, args }, options);
    options?.signal?.throwIfAborted();
    const successful = result.termination.requestedBy.kind === 'none'
        && result.termination.observed.kind === 'exit' && result.termination.observed.exitCode === 0;
    return { successful, complete: successful && !result.stdoutTruncated,
        stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr) };
}

export async function engine(context: PluginInvocationContext, options?: PluginCancellationOptions): Promise<string | null> {
    const result = await command(['info', '--format', '{{json .}}'], context, options);
    if (!result.successful && /permission denied while trying to connect to the docker/iu.test(result.stderr))
        throw new PluginError({ code: 'deployment_docker_socket_access_denied', message: 'Docker refused access to its socket' });
    if (!result.complete) return null;
    try {
        const value: unknown = JSON.parse(result.stdout);
        return record(value) && typeof value.ID === 'string' && value.ID.trim() ? value.ID.trim() : null;
    } catch { return null; }
}

export async function inspectDockerContainers(ids: readonly string[], context: PluginInvocationContext,
    options?: PluginCancellationOptions, discovery = false): Promise<readonly DockerContainer[] | null> {
    const selectedIds = new Set(ids);
    if (ids.some(id => !dockerContainerId.test(id)) || selectedIds.size !== ids.length) return null;
    if (!ids.length) return [];
    const [inspected, local] = await Promise.all([
        command(['inspect', '--type', 'container', ...ids], context, options),
        discovery && shouldCorrelateListeners(context) ? localDockerEngine(context, options).catch(error => {
            dockerFailure(error, options);
            options?.signal?.throwIfAborted();
            return false;
        }) : false,
    ]);
    if (!inspected.complete) return null;
    try {
        const value: unknown = JSON.parse(inspected.stdout);
        if (!Array.isArray(value) || value.length !== ids.length) return null;
        const rows: DockerContainer[] = [];
        for (const item of value) {
            if (!record(item) || typeof item.Id !== 'string' || !selectedIds.delete(item.Id)
                || !record(item.Config) || item.Config.Labels !== null && !record(item.Config.Labels)
                || !record(item.State) || typeof item.State.Status !== 'string'
                || item.State.Health !== undefined && (!record(item.State.Health) || typeof item.State.Health.Status !== 'string')) return null;
            const bindings = local && item.State.Status === 'running' && record(item.NetworkSettings)
                ? readDockerPortBindings(item.NetworkSettings.Ports) : null;
            const socketIds = bindings?.flatMap(binding => {
                if (binding.protocol !== 'tcp' || !binding.host_ip || !binding.published || !/^\d+$/u.test(binding.published)) return [];
                return [listenerResourceId({ protocol: 'tcp', address: binding.host_ip, port: Number(binding.published) })];
            });
            rows.push({ id: item.Id, labels: item.Config.Labels ?? {}, state: item.State.Status,
                ...(socketIds?.length ? { socketIds } : {}),
                ...(typeof item.Name === 'string' ? { name: item.Name.replace(/^\//u, '') } : {}),
                ...(record(item.State.Health) && typeof item.State.Health.Status === 'string' ? { health: item.State.Health.Status } : {}) });
        }
        return rows;
    } catch { return null; }
}

export function createDockerLogs(current: (instance: ManagedServiceNativeInstanceV1, context: PluginInvocationContext,
    options: PluginCancellationOptions) => Promise<readonly { id: string }[] | null>) {
    function logs(instance: ManagedServiceNativeInstanceV1, request: ManagedServiceNativeLogReadV1,
        context?: PluginInvocationContext): Promise<ManagedServiceNativeLogResultV1>;
    function logs(instance: ManagedServiceNativeInstanceV1, request: ManagedServiceNativeLogWatchV1,
        context?: PluginInvocationContext): Promise<Disposable>;
    async function logs(instance: ManagedServiceNativeInstanceV1, request: ManagedServiceNativeLogReadV1 | ManagedServiceNativeLogWatchV1,
        context?: PluginInvocationContext): Promise<ManagedServiceNativeLogResultV1 | Disposable> {
        const unavailable = (result: Exclude<ManagedServiceNativeLogResultV1, { kind: 'page' }>) => {
            if (request.kind === 'read') return result;
            request.emit(result);
            return { dispose() {} };
        };
        if (!context) return unavailable({ kind: 'unavailable', reason: 'admission_unavailable' });
        try {
            const rows = await current(instance, context, request);
            if (!rows?.length) return unavailable({ kind: 'unavailable', reason: 'unavailable' });
            const sourceRevision = JSON.stringify(rows.map(row => row.id).sort());
            if (request.cursor && request.cursor.sourceRevision !== sourceRevision) return unavailable({ kind: 'source-changed', sourceRevision });
            if (request.kind === 'watch') return followLogs(rows, sourceRevision, request, context);
            const fetched = await Promise.all(rows.map(row => readDockerLogTail(row.id, request, context)));
            if (fetched.some(result => !result.successful)) return { kind: 'unavailable', reason: 'unavailable' };
            const text = fetched.map(result => result.text).join('\n');
            const tail = logSuffix(Buffer.from(text), request.maxBytes);
            return { kind: 'page', page: { sourceRevision, text: tail.toString('utf8'),
                nextCursor: null, truncated: fetched.some(result => result.truncated) || Buffer.byteLength(text) > tail.length } };
        } catch (error) {
            dockerFailure(error, request);
            return unavailable({ kind: 'unavailable', reason: request.signal?.aborted ? 'cancelled' : 'unavailable' });
        }
    }
    return logs;
}

function logSuffix(bytes: Buffer, maxBytes: number): Buffer {
    if (bytes.length <= maxBytes) return bytes;
    let start = bytes.length - maxBytes;
    // A clipped UTF-8 character may leave continuation bytes at the beginning.
    while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++;
    return bytes.subarray(start);
}

async function readDockerLogTail(id: string, request: ManagedServiceNativeLogReadV1, context: PluginInvocationContext) {
    const child = await context.services.exec.spawn({ executable: docker,
        args: ['logs', '--tail', String(request.maxBytes), id], maxStdoutBytes: 0, maxStderrBytes: 0 }, { signal: request.signal });
    const decoders = { stdout: new TextDecoder('utf-8', { ignoreBOM: true }), stderr: new TextDecoder('utf-8', { ignoreBOM: true }) };
    let tail = Buffer.alloc(0);
    let truncated = false;
    const append = (text: string) => {
        if (!text) return;
        const data = Buffer.from(text);
        truncated ||= tail.length + data.length > request.maxBytes;
        tail = Buffer.concat([logSuffix(tail, Math.max(0, request.maxBytes - data.length)), logSuffix(data, request.maxBytes)]);
    };
    // A code point can span output events on one pipe while the other pipe emits.
    const output = child.onOutput(({ stream, data }) => append(decoders[stream].decode(data, { stream: true })));
    try {
        const result = await child.wait();
        request.signal?.throwIfAborted();
        const successful = result.termination.requestedBy.kind === 'none'
            && result.termination.observed.kind === 'exit' && result.termination.observed.exitCode === 0;
        append(decoders.stdout.decode());
        append(decoders.stderr.decode());
        return { successful, text: tail.toString('utf8'), truncated };
    } finally { await output.dispose(); await child.dispose(); }
}

function followLogs(rows: readonly { id: string }[], sourceRevision: string, request: ManagedServiceNativeLogWatchV1,
    context: PluginInvocationContext): Disposable {
    const lifetime = new AbortController();
    const signal = request.signal ? AbortSignal.any([request.signal, lifetime.signal]) : lifetime.signal;
    let sequence = 0;
    const settled = Promise.allSettled(rows.map(async row => {
        try {
            const child = await context.services.exec.spawn({ executable: docker,
                args: ['logs', '--follow', '--tail', '0', row.id], maxStdoutBytes: 0, maxStderrBytes: 0 }, { signal });
            const decoders = { stdout: new TextDecoder(), stderr: new TextDecoder() };
            const output = child.onOutput(({ stream, data }) => {
                for (let offset = 0; offset < data.length && !signal.aborted; offset += request.maxBytes) {
                    const text = decoders[stream].decode(data.subarray(offset, offset + request.maxBytes), { stream: true });
                    if (text) request.emit({ kind: 'page', page: { sourceRevision, text, nextCursor: null, truncated: false,
                        rowId: String(++sequence) } });
                }
            });
            try { await child.wait(); }
            finally { await output.dispose(); await child.dispose(); }
        } catch (error) {
            dockerFailure(error, { signal });
        }
    })).then(results => {
        if (!signal.aborted) {
            try { request.emit({ kind: 'unavailable', reason: 'unavailable' }); }
            catch (reason) { results.push({ status: 'rejected', reason }); }
        }
        return results;
    });
    return { async dispose() {
        lifetime.abort();
        const failed = (await settled).find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
    } };
}
