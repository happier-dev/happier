import type { PluginCancellationOptions, PluginInvocationContext, PluginProjectNativeAdapterRuntimeV1,
    PluginProjectNativeFailureV1 } from '@happier-dev/plugin-sdk';
import type { ManagedServiceNativeInstanceV1, ManagedServiceNativeLifecycleV1,
    ManagedServiceNativeObservationV1 } from '@happier-dev/plugin-sdk/managed-services';

import { command, composeProjectLabel, createDockerLogs, dockerContainerId, dockerFailure, engine, inspectDockerContainers,
    observeDockerContainers, unknownDockerObservation as unknown, type DockerContainer } from './dockerRuntime.js';
import { MACHINE_SERVICES_PLUGIN_ID } from './healthSetup.js';

const adapter = { pluginId: MACHINE_SERVICES_PLUGIN_ID, localId: 'docker-container' } as const;
const invocationUnavailable = { kind: 'unavailable', code: 'native_adapter_invocation_unavailable' } as const;

function selection(instance: ManagedServiceNativeInstanceV1): { engineId: string; id: string } | null {
    if (instance.adapter.pluginId !== adapter.pluginId || instance.adapter.localId !== adapter.localId) return null;
    try {
        const value: unknown = JSON.parse(instance.nativeResourceId);
        if (!Array.isArray(value) || value.length !== 2) return null;
        const [engineId, id] = value;
        return typeof engineId === 'string' && engineId && !engineId.includes('\0') &&
            typeof id === 'string' && dockerContainerId.test(id) ? { engineId, id } : null;
    } catch { return null; }
}

function isStandalone(row: DockerContainer): boolean {
    return !Object.hasOwn(row.labels, composeProjectLabel);
}

function displayName(row: DockerContainer): string {
    return row.name || row.id.slice(0, 12);
}

function observe(row: DockerContainer): ManagedServiceNativeObservationV1 {
    return observeDockerContainers([row], displayName(row));
}

async function current(instance: ManagedServiceNativeInstanceV1, context: PluginInvocationContext,
    options?: PluginCancellationOptions): Promise<readonly DockerContainer[] | null> {
    const selected = selection(instance);
    if (!selected) return null;
    const [engineId, rows] = await Promise.all([engine(context, options), inspectDockerContainers([selected.id], context, options)]);
    return engineId === selected.engineId && rows?.every(isStandalone) ? rows : null;
}

async function control(verb: 'start' | 'stop' | 'restart', instance: ManagedServiceNativeInstanceV1,
    options?: PluginCancellationOptions, context?: PluginInvocationContext): Promise<ManagedServiceNativeObservationV1 | PluginProjectNativeFailureV1> {
    if (!context) return invocationUnavailable;
    let issued = false;
    try {
        const row = (await current(instance, context, options))?.[0];
        if (!row) return { kind: 'unavailable', code: 'docker_container_unavailable' };
        issued = true;
        const result = await command([verb, row.id], context, options);
        if (!result.successful) return { kind: 'failed', code: 'docker_native_unavailable' };
        const updated = (await inspectDockerContainers([row.id], context, options))?.[0];
        return updated && isStandalone(updated) ? observe(updated) : unknown;
    } catch (error) {
        const cause = dockerFailure(error, options);
        return verb === 'stop' && issued && cause.kind !== 'cancelled' ? unknown : cause;
    }
}

const lifecycle: ManagedServiceNativeLifecycleV1 = {
    logs: createDockerLogs(current),
    async discover(_machine, options, context) {
        if (!context) return invocationUnavailable;
        try {
            const [engineId, listed] = await Promise.all([engine(context, options),
                command(['ps', '--all', '--no-trunc', '--format', `{{.ID}}\t{{.Label "${composeProjectLabel}"}}`], context, options)]);
            if (!engineId) return { kind: 'unavailable', code: 'docker_engine_unavailable' };
            if (!listed.complete) return { kind: 'unavailable', code: 'docker_discovery_unavailable' };
            const ids = listed.stdout.split(/\r?\n/u).filter(Boolean).map(line => line.split('\t', 2))
                .filter(([, project]) => !project).map(([id]) => id!);
            const rows = await inspectDockerContainers(ids, context, options, true);
            if (!rows) return { kind: 'unavailable', code: 'docker_discovery_unavailable' };
            return { kind: 'ready', failures: [], candidates: rows.filter(isStandalone).map(row => ({
                instance: { adapter, nativeResourceId: JSON.stringify([engineId, row.id]) },
                name: displayName(row), observation: observe(row),
                ...(row.socketIds ? { listenerEvidence: { socketIds: row.socketIds } } : {}),
            })) };
        } catch (error) { return dockerFailure(error, options); }
    },
    async inspect(instance, options, context) {
        if (!context) return unknown;
        try {
            const row = (await current(instance, context, options))?.[0];
            return row ? observe(row) : unknown;
        } catch (error) { dockerFailure(error, options); options?.signal?.throwIfAborted(); return unknown; }
    },
    start: (instance, options, context) => control('start', instance, options, context),
    restart: (instance, options, context) => control('restart', instance, options, context),
    async stop(instance, options, context) {
        const result = await control('stop', instance, options, context);
        if ('kind' in result && result.kind !== 'failed') return result;
        return { status: 'phase' in result && result.phase === 'stopped' ? 'stopped' : 'termination_incomplete' };
    },
};

export const dockerRuntime: PluginProjectNativeAdapterRuntimeV1 = { nativeServiceLifecycle: lifecycle };
