import type { PluginInvocationContext, PluginProjectNativeAdapterRuntimeV1 } from '@happier-dev/plugin-sdk';
import type { ManagedServiceNativeInstanceV1, ManagedServiceNativeLifecycleV1, ManagedServiceNativeObservationV1 } from '@happier-dev/plugin-sdk/managed-services';

import { MACHINE_SERVICES_PLUGIN_ID } from './healthSetup.js';

export const listenerAdapter = { pluginId: MACHINE_SERVICES_PLUGIN_ID, localId: 'listener' } as const;

export type ListenerSocket = Readonly<{
    address: string;
    port: number;
    protocol: 'tcp';
    pid?: number;
    name?: string;
}>;
/** Discovery-only evidence. The Machine service projection drops it before sending or saving a candidate. */
export type ListenerDiscoveryEvidence = Readonly<{
    processId?: number;
    socketIds?: readonly string[];
}>;
export type ListenerSocketSnapshot = Readonly<{
    sockets: ReadonlyMap<string, ListenerSocket>;
    complete: boolean;
}> | null;
export type ListenerInventory = Readonly<{
    read(): Promise<ListenerSocketSnapshot>;
    observe(listener: (snapshot: ListenerSocketSnapshot) => void): () => void;
}>;
type ListenerInvocationContext = PluginInvocationContext & Readonly<{ listenerInventory?: ListenerInventory; correlateListeners?: boolean }>;

export function isListenerAdapter(adapter: ManagedServiceNativeInstanceV1['adapter']): boolean {
    return adapter.pluginId === listenerAdapter.pluginId && adapter.localId === listenerAdapter.localId;
}

export function listenerResourceId({ protocol, address, port }: ListenerSocket): string {
    return JSON.stringify([protocol, address, port]);
}

export function shouldCorrelateListeners(context?: ListenerInvocationContext): boolean {
    return context?.correlateListeners === true;
}

function observation(snapshot: ListenerSocketSnapshot, instance: ManagedServiceNativeInstanceV1): ManagedServiceNativeObservationV1 {
    return {
        phase: snapshot?.sockets.has(instance.nativeResourceId) ? 'running' : snapshot?.complete ? 'stopped' : 'unknown',
        readiness: 'not_reported',
        endpoint: null,
    };
}

export async function observeListener(instance: ManagedServiceNativeInstanceV1, emit: (value: ManagedServiceNativeObservationV1) => void,
    inventory?: ListenerInventory, signal?: AbortSignal): Promise<{ dispose(): Promise<void> }> {
    signal?.throwIfAborted();
    let phase: ManagedServiceNativeObservationV1['phase'] | undefined;
    const publish = (snapshot: ListenerSocketSnapshot) => {
        if (signal?.aborted) return;
        const next = observation(snapshot, instance);
        if (next.phase === phase) return;
        phase = next.phase;
        emit(next);
    };
    const unsubscribe = inventory?.observe(publish);
    try {
        const initial = await inventory?.read() ?? null;
        signal?.throwIfAborted();
        if (phase === undefined) publish(initial);
        return { async dispose() { unsubscribe?.(); } };
    } catch (error) {
        unsubscribe?.();
        throw error;
    }
}

const lifecycle: ManagedServiceNativeLifecycleV1 = {
    async discover(_machine, _options, context) {
        const snapshot = await (context as ListenerInvocationContext | undefined)?.listenerInventory?.read();
        if (!snapshot) return { kind: 'unavailable', code: 'native_adapter_unavailable' };
        return { kind: 'ready', failures: [], candidates: [...snapshot.sockets].map(([nativeResourceId, socket]) => {
            const host = socket.address.includes(':') ? `[${socket.address}]` : socket.address;
            const instance = { adapter: listenerAdapter, nativeResourceId };
            return { instance, name: socket.name ?? `${host}:${socket.port}`, observation: observation(snapshot, instance), listenerSocket: socket };
        }) };
    },
    async inspect(instance, _options, context) {
        return observation(await (context as ListenerInvocationContext | undefined)?.listenerInventory?.read() ?? null, instance);
    },
    controls: () => ({ start: false, stop: false, restart: false }),
    async stop() { return { kind: 'unsupported', code: 'native_adapter_unsupported' }; },
};

export const listenerRuntime: PluginProjectNativeAdapterRuntimeV1 = { nativeServiceLifecycle: lifecycle };
