import { isPluginError, type Disposable, type PluginCancellationOptions, type PluginInvocationContext,
    type PluginProjectNativeAdapterRuntimeV1, type PluginProjectNativeFailureV1 } from '@happier-dev/plugin-sdk';
import type { ManagedServiceNativeInstanceV1, ManagedServiceNativeLifecycleV1, ManagedServiceNativeObservationV1,
    ManagedServiceNativeLogReadV1, ManagedServiceNativeLogWatchV1,
    ManagedServiceNativeLogResultV1 } from '@happier-dev/plugin-sdk/managed-services';

const adapter = { pluginId: 'happier.machine.services', localId: 'compose' } as const;
const docker = { kind: 'systemTool', id: 'docker' } as const;
type Selection = Readonly<{ engineId: string; project: string; service?: string }>;
type Container = Readonly<{ id: string; project: string; service: string; state: string; health?: string;
    workingDirectory?: string; configFiles?: string }>;
const unknown: ManagedServiceNativeObservationV1 = { phase: 'unknown', readiness: 'not_reported', endpoint: null };

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Same native tuple used by deployment/workspace observation custody. */
function selection(instance: ManagedServiceNativeInstanceV1): Selection | null {
    if (instance.adapter.pluginId !== adapter.pluginId || instance.adapter.localId !== adapter.localId) return null;
    try {
        const value: unknown = JSON.parse(instance.nativeResourceId);
        if (!Array.isArray(value) || value.length !== 2 && value.length !== 3
            || value.some(part => typeof part !== 'string' || !part || part.includes('\0'))) return null;
        return { engineId: value[0], project: value[1], ...(value.length === 3 ? { service: value[2] } : {}) };
    } catch { return null; }
}

function failure(error: unknown, options?: PluginCancellationOptions): PluginProjectNativeFailureV1 {
    if (isPluginError(error) && error.code === 'plugin_exec_termination_incomplete') throw error;
    if (options?.signal?.aborted) return { kind: 'cancelled', code: 'native_adapter_cancelled' };
    return { kind: 'unavailable', code: isPluginError(error) ? error.code : 'compose_native_unavailable' };
}

async function command(args: readonly string[], context: PluginInvocationContext, options?: PluginCancellationOptions,
    maxBytes?: number) {
    const result = await context.services.exec.run({ executable: docker, args,
        ...(maxBytes === undefined ? {} : { maxStdoutBytes: maxBytes, maxStderrBytes: maxBytes }),
    }, options);
    options?.signal?.throwIfAborted();
    const successful = result.termination.requestedBy.kind === 'none'
        && result.termination.observed.kind === 'exit' && result.termination.observed.exitCode === 0;
    return { successful, complete: successful && !result.stdoutTruncated,
        stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr),
        truncated: result.stdoutTruncated || result.stderrTruncated };
}

async function engine(context: PluginInvocationContext, options?: PluginCancellationOptions): Promise<string | null> {
    const result = await command(['info', '--format', '{{json .}}'], context, options);
    if (!result.complete) return null;
    try {
        const value: unknown = JSON.parse(result.stdout);
        return record(value) && typeof value.ID === 'string' && value.ID.trim() ? value.ID.trim() : null;
    } catch { return null; }
}

async function inspectContainers(ids: readonly string[], context: PluginInvocationContext,
    options?: PluginCancellationOptions, project?: string): Promise<readonly Container[] | null> {
    const selectedIds = new Set(ids);
    if (ids.some(id => !/^[a-f0-9]{64}$/u.test(id)) || selectedIds.size !== ids.length) return null;
    if (!ids.length) return [];
    const inspected = await command(['inspect', '--type', 'container', ...ids], context, options);
    if (!inspected.complete) return null;
    try {
        const value: unknown = JSON.parse(inspected.stdout);
        if (!Array.isArray(value) || value.length !== ids.length) return null;
        const rows: Container[] = [];
        for (const item of value) {
            if (!record(item) || typeof item.Id !== 'string' || !selectedIds.has(item.Id)
                || !record(item.Config) || !record(item.Config.Labels) || !record(item.State)
                || typeof item.Config.Labels['com.docker.compose.project'] !== 'string'
                || !item.Config.Labels['com.docker.compose.project']
                || project !== undefined && item.Config.Labels['com.docker.compose.project'] !== project
                || typeof item.Config.Labels['com.docker.compose.service'] !== 'string'
                || !item.Config.Labels['com.docker.compose.service'] || typeof item.State.Status !== 'string'
                || item.State.Health !== undefined && (!record(item.State.Health) || typeof item.State.Health.Status !== 'string')) return null;
            rows.push({ id: item.Id, project: item.Config.Labels['com.docker.compose.project'],
                service: item.Config.Labels['com.docker.compose.service'], state: item.State.Status,
                ...(typeof item.Config.Labels['com.docker.compose.project.working_dir'] === 'string'
                    ? { workingDirectory: item.Config.Labels['com.docker.compose.project.working_dir'] } : {}),
                ...(typeof item.Config.Labels['com.docker.compose.project.config_files'] === 'string'
                    ? { configFiles: item.Config.Labels['com.docker.compose.project.config_files'] } : {}),
                ...(record(item.State.Health) && typeof item.State.Health.Status === 'string' ? { health: item.State.Health.Status } : {}) });
        }
        return new Set(rows.map(row => row.id)).size === ids.length ? rows : null;
    } catch { return null; }
}

async function containers(context: PluginInvocationContext, options?: PluginCancellationOptions,
    project?: string): Promise<readonly Container[] | null> {
    const listed = await command(['ps', '--all', '--no-trunc', '--filter',
        `label=com.docker.compose.project${project === undefined ? '' : `=${project}`}`,
        '--filter', 'label=com.docker.compose.oneoff=False', '--format', '{{.ID}}'], context, options);
    if (!listed.complete) return null;
    const ids = listed.stdout.trim() ? listed.stdout.trim().split(/\r?\n/u) : [];
    return inspectContainers(ids, context, options, project);
}

function composeServices(rows: readonly Container[]): string[] {
    return [...new Set(rows.map(row => row.service))].sort();
}

function observation(rows: readonly Container[], projectLevel = true): ManagedServiceNativeObservationV1 {
    if (!rows.length) return unknown;
    const displayName = rows[0]!.project;
    const members = projectLevel ? { composeServices: composeServices(rows) } : {};
    if (rows.every(row => ['created', 'exited', 'dead'].includes(row.state))) {
        return { phase: 'stopped', readiness: 'not_reported', endpoint: null, displayName, ...members };
    }
    if (rows.some(row => row.state !== 'running')) return { ...unknown, displayName, ...members };
    return { phase: 'running', readiness: rows.every(row => row.health === 'healthy') ? 'ready'
        : rows.some(row => row.health === 'unhealthy' || row.health === 'starting') ? 'not_ready' : 'not_reported', endpoint: null, displayName, ...members };
}

async function current(instance: ManagedServiceNativeInstanceV1, context: PluginInvocationContext,
    options?: PluginCancellationOptions): Promise<readonly Container[] | null> {
    const selected = selection(instance);
    if (!selected) return null;
    const [engineId, rows] = await Promise.all([engine(context, options), containers(context, options, selected.project)]);
    if (engineId !== selected.engineId) return null;
    return rows && selected.service ? rows.filter(row => row.service === selected.service) : rows;
}

async function control(verb: 'start' | 'stop' | 'restart', instance: ManagedServiceNativeInstanceV1,
    options?: PluginCancellationOptions, context?: PluginInvocationContext): Promise<ManagedServiceNativeObservationV1 | PluginProjectNativeFailureV1> {
    if (!context) return { kind: 'unavailable', code: 'native_adapter_invocation_unavailable' };
    let issued = false;
    try {
        const selected = selection(instance);
        const rows = await current(instance, context, options);
        if (!selected || !rows?.length) return { kind: 'unavailable', code: 'compose_service_unavailable' };
        // Control only existing members. Exec retains the admitted service's
        // cancellation and process settlement; no Compose launcher runs here.
        const ids = rows.map(row => row.id).sort();
        issued = true;
        const result = await command([verb, ...ids], context, options);
        if (!result.successful) return { kind: 'failed', code: 'compose_native_unavailable' };
        const inspected = await inspectContainers(ids, context, options, selected.project);
        const observed = inspected && selected.service ? inspected.filter(row => row.service === selected.service) : inspected;
        return observed ? observation(observed, !selected.service) : unknown;
    } catch (error) {
        const cause = failure(error, options);
        // After dispatch, an unavailable Docker read cannot establish that Stop was refused.
        return verb === 'stop' && issued && cause.kind !== 'cancelled' ? unknown : cause;
    }
}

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
        const fetched = await Promise.all(rows.map(row =>
            // Match the native codec's on-demand diagnostic window. The host's
            // byte budget also bounds the genuine Exec output at its owner.
            command(['logs', '--tail', String(request.maxBytes), row.id], context, request, request.maxBytes)));
        if (fetched.some(result => !result.successful)) return { kind: 'unavailable', reason: 'unavailable' };
        const parts = fetched.map(result => result.stdout + result.stderr);
        const truncated = fetched.some(result => result.truncated);
        const bytes = new TextEncoder().encode(parts.join('\n'));
        return { kind: 'page', page: { sourceRevision,
            text: new TextDecoder('utf-8').decode(bytes.subarray(0, request.maxBytes), { stream: true }),
            nextCursor: null, truncated: truncated || bytes.byteLength > request.maxBytes } };
    } catch (error) {
        failure(error, request);
        return unavailable({ kind: 'unavailable', reason: request.signal?.aborted ? 'cancelled' : 'unavailable' });
    }
}

function followLogs(rows: readonly Container[], sourceRevision: string, request: ManagedServiceNativeLogWatchV1,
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
            failure(error, { signal });
        } finally {
            if (!signal.aborted) {
                try { request.emit({ kind: 'unavailable', reason: 'unavailable' }); }
                finally { lifetime.abort(); }
            }
        }
    }));
    return { async dispose() {
        lifetime.abort();
        const failed = (await settled).find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
    } };
}

const lifecycle: ManagedServiceNativeLifecycleV1 = {
    logs,
    async composeSource(instance, options, context) {
        if (!context) return { kind: 'unavailable', code: 'native_adapter_invocation_unavailable' };
        const selected = selection(instance);
        if (!selected || selected.service) return { kind: 'unsupported', code: 'compose_project_required' };
        try {
            const rows = await current(instance, context, options);
            const first = rows?.[0];
            if (!first?.workingDirectory || !first.configFiles || first.workingDirectory.includes('\0')
                || first.configFiles.includes('\0') || rows!.some(row => row.workingDirectory !== first.workingDirectory
                    || row.configFiles !== first.configFiles)) return { kind: 'unavailable', code: 'compose_source_unavailable' };
            const configFiles = first.configFiles.split(',');
            if (configFiles.some(file => !file.trim())) return { kind: 'unavailable', code: 'compose_source_unavailable' };
            return { kind: 'ready', source: { projectName: selected.project, engineId: selected.engineId,
                workingDirectory: first.workingDirectory, configFiles, containerIds: rows!.map(row => row.id).sort() } };
        } catch (error) { return failure(error, options); }
    },
    async discover(_machine, options, context) {
        if (!context) return { kind: 'unavailable', code: 'native_adapter_invocation_unavailable' };
        try {
            const [engineId, rows] = await Promise.all([engine(context, options), containers(context, options)]);
            if (!engineId) return { kind: 'unavailable', code: 'compose_engine_unavailable' };
            if (!rows) return { kind: 'unavailable', code: 'compose_discovery_unavailable' };
            const projects = new Map<string, Container[]>();
            for (const row of rows) {
                const group = projects.get(row.project) ?? [];
                group.push(row); projects.set(row.project, group);
            }
            return { kind: 'ready', candidates: [...projects].map(([project, members]) => ({
                instance: { adapter, nativeResourceId: JSON.stringify([engineId, project]) },
                name: project, observation: observation(members),
            })), failures: [] };
        } catch (error) {
            const result = failure(error, options);
            if (result.code === 'plugin_exec_system_tool_unavailable') {
                return { kind: 'unavailable', code: 'compose_docker_tool_unavailable' };
            }
            return result;
        }
    },
    async inspect(instance, options, context) {
        if (!context) return unknown;
        try { const rows = await current(instance, context, options); return rows ? observation(rows, !selection(instance)?.service) : unknown; }
        catch (error) { failure(error, options); options?.signal?.throwIfAborted(); return unknown; }
    },
    async serviceExec(instance, request, options, context) {
        if (!context) return { kind: 'unavailable', code: 'native_adapter_invocation_unavailable' };
        try {
            const rows = await current(instance, context, options);
            if (!rows?.length) return { kind: 'unavailable', code: 'compose_service_unavailable' };
            // Members are the watched resource's own Compose services, never a caller list.
            const services = composeServices(rows);
            const service = request.service ?? (services.length === 1 ? services[0] : undefined);
            if (!service || !services.includes(service)) return { kind: 'unsupported', code: 'service_selection_invalid' };
            const member = rows.filter(row => row.service === service && row.state === 'running').map(row => row.id).sort()[0];
            if (!member) return { kind: 'unavailable', code: 'compose_service_unavailable' };
            if (request.kind === 'command' && (!request.argv.length || request.argv.some(arg => arg.includes('\0'))))
                return { kind: 'unsupported', code: 'invalid_request' };
            return { kind: 'ready', launch: { executable: docker, args: request.kind === 'shell'
                ? ['exec', '-it', member, '/bin/sh'] : ['exec', member, ...request.argv] } };
        } catch (error) { return failure(error, options); }
    },
    start: (instance, options, context) => control('start', instance, options, context),
    restart: (instance, options, context) => control('restart', instance, options, context),
    async stop(instance, options, context) {
        const result = await control('stop', instance, options, context);
        if ('kind' in result && result.kind !== 'failed') return result;
        return { status: 'phase' in result && result.phase === 'stopped' ? 'stopped' : 'termination_incomplete' };
    },
};

export const composeRuntime: PluginProjectNativeAdapterRuntimeV1 = { nativeServiceLifecycle: lifecycle };
