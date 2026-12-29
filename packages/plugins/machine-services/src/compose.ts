import type { PluginCancellationOptions, PluginInvocationContext, PluginProjectNativeAdapterRuntimeV1,
    PluginProjectNativeFailureV1 } from '@happier-dev/plugin-sdk';
import type { ManagedServiceNativeInstanceV1, ManagedServiceNativeLifecycleV1,
    ManagedServiceNativeObservationV1 } from '@happier-dev/plugin-sdk/managed-services';

import { command, composeProjectLabel, createDockerLogs, docker, dockerFailure, engine, inspectDockerContainers,
    observeDockerContainers, unknownDockerObservation as unknown } from './dockerRuntime.js';

const adapter = { pluginId: 'happier.machine.services', localId: 'compose' } as const;
type Selection = Readonly<{ engineId: string; project: string; service?: string }>;
type Container = Readonly<{ id: string; project: string; service: string; state: string; health?: string;
    workingDirectory?: string; configFiles?: string; socketIds?: readonly string[] }>;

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
    return dockerFailure(error, options, 'compose_native_unavailable');
}

async function inspectContainers(ids: readonly string[], context: PluginInvocationContext,
    options?: PluginCancellationOptions, project?: string, discovery = false): Promise<readonly Container[] | null> {
    const inspected = await inspectDockerContainers(ids, context, options, discovery);
    if (!inspected) return null;
    const rows: Container[] = [];
    for (const { id, labels, state, health, socketIds } of inspected) {
        const containerProject = labels[composeProjectLabel];
        const service = labels['com.docker.compose.service'];
        if (typeof containerProject !== 'string' || !containerProject || project !== undefined && containerProject !== project
            || typeof service !== 'string' || !service) return null;
        const workingDirectory = labels['com.docker.compose.project.working_dir'];
        const configFiles = labels['com.docker.compose.project.config_files'];
        rows.push({ id, project: containerProject, service, state,
            ...(socketIds ? { socketIds } : {}),
            ...(health === undefined ? {} : { health }),
            ...(typeof workingDirectory === 'string' ? { workingDirectory } : {}),
            ...(typeof configFiles === 'string' ? { configFiles } : {}) });
    }
    return rows;
}

async function containers(context: PluginInvocationContext, options?: PluginCancellationOptions,
    project?: string, discovery = false): Promise<readonly Container[] | null> {
    const listed = await command(['ps', '--all', '--no-trunc', '--filter',
        `label=${composeProjectLabel}${project === undefined ? '' : `=${project}`}`,
        '--filter', 'label=com.docker.compose.oneoff=False', '--format', '{{.ID}}'], context, options);
    if (!listed.complete) return null;
    const ids = listed.stdout.trim() ? listed.stdout.trim().split(/\r?\n/u) : [];
    return inspectContainers(ids, context, options, project, discovery);
}

function composeServices(rows: readonly Container[]): string[] {
    return [...new Set(rows.map(row => row.service))].sort();
}

function observation(rows: readonly Container[], projectLevel = true): ManagedServiceNativeObservationV1 {
    const first = rows[0];
    if (!first) return unknown;
    return { ...observeDockerContainers(rows, first.project),
        ...(projectLevel ? { composeServices: composeServices(rows) } : {}) };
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

const lifecycle: ManagedServiceNativeLifecycleV1 = {
    logs: createDockerLogs(current),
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
            const [engineId, rows] = await Promise.all([engine(context, options), containers(context, options, undefined, true)]);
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
                listenerEvidence: { socketIds: members.flatMap(member => member.socketIds ?? []) },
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

export const composeAdapterLocalId = 'compose';
export const composeRuntime: PluginProjectNativeAdapterRuntimeV1 = { nativeServiceLifecycle: lifecycle };
