import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, type ManagedServiceNativeInstanceV1 } from '@happier-dev/plugin-sdk/managed-services';

export const composeAdapterLocalId = 'compose';
export const listenerAdapter = { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'listener' } as const;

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
    controlGroup?: string;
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

export function isListenerAdapter(adapter: ManagedServiceNativeInstanceV1['adapter']): boolean {
    return adapter.pluginId === listenerAdapter.pluginId && adapter.localId === listenerAdapter.localId;
}

export function listenerResourceId({ protocol, address, port }: ListenerSocket): string {
    return JSON.stringify([protocol, address, port]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Docker inspect's effective publications, including exposed but unpublished targets. */
export function readDockerPortBindings(published: unknown): readonly {
    target: number; published: string | null; host_ip: string | null; protocol: string;
}[] | null {
    if (published === null) return [];
    if (!isRecord(published)) return null;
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
            if (!isRecord(binding) || typeof binding.HostIp !== 'string' || typeof binding.HostPort !== 'string') return null;
            ports.push({ target, published: binding.HostPort, host_ip: binding.HostIp, protocol });
        }
    }
    return ports;
}
