import { PluginUiJsonValueV1Schema, type PluginUiDeviceStateRequestV1, type PluginUiDeviceStateResultV1 } from '@happier-dev/protocol/plugins/ui';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { Platform } from 'react-native';

export type PluginDeviceStorage = Readonly<{ getString(key: string): string | undefined; set(key: string, value: string): void; delete(key: string): void }>;
export function createPluginDeviceState(storage: PluginDeviceStorage, namespace: readonly string[], contributionId: string) {
    function storageKeyFor(parts: readonly string[], authoredKey: string): string {
        const tuple = JSON.stringify([...parts, authoredKey]);
        // MMKV web reserves backslashes. Encoded tuples start with %5B, keeping them distinct from existing [ tuples.
        const storageKey = Platform.OS === 'web' && tuple.includes('\\') ? encodeURIComponent(tuple) : tuple;
        return `plugin-device-state:${storageKey}`;
    }
    const contributionNamespace = [...namespace, contributionId];
    return (request: PluginUiDeviceStateRequestV1): PluginUiDeviceStateResultV1 => {
        const shared = request.operation !== 'remove' && request.scope === 'plugin';
        const key = storageKeyFor(shared ? namespace : contributionNamespace, request.key);
        const current = storage.getString(key);
        const ready = { status: 'ready', value: null } as const;
        if (request.operation === 'write') {
            const serialized = JSON.stringify(request.value);
            if (current !== serialized) storage.set(key, serialized);
            return ready;
        }
        if (request.operation === 'remove') {
            if (current !== undefined) storage.delete(key);
            return ready;
        }

        const saved = current ?? (shared ? storage.getString(storageKeyFor(contributionNamespace, request.key)) : undefined);
        const value = saved === undefined ? null : PluginUiJsonValueV1Schema.parse(JSON.parse(saved));
        if (request.operation === 'read') {
            if (current === undefined && saved !== undefined) storage.set(key, saved);
            return { status: 'ready', value };
        }

        // The synchronous store reads and updates the scoped key in one host request.
        const base = saved === undefined ? request.initial : value;
        if (!isJsonObject(base)) throw new TypeError('Device state update requires a stored object');
        let next = { ...base, ...request.set };
        for (const field of request.unset ?? []) delete next[field];
        if (request.append) {
            const { field, items } = request.append;
            const previous = Object.hasOwn(next, field) ? next[field] : undefined;
            if (previous !== undefined && !Array.isArray(previous)) throw new TypeError('Device state append requires an array field');
            next = { ...next, [field]: [...(previous ?? []), ...items] };
        }
        const serialized = JSON.stringify(next);
        if (current !== serialized) storage.set(key, serialized);
        return ready;
    };
}
