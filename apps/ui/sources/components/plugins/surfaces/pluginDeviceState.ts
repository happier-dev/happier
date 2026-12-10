import { PluginUiJsonValueV1Schema, type PluginUiDeviceStateRequestV1, type PluginUiDeviceStateResultV1 } from '@happier-dev/protocol/plugins/ui';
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
        if (request.operation === 'write') {
            const serialized = JSON.stringify(request.value);
            if (storage.getString(key) !== serialized) storage.set(key, serialized);
        } else if (request.operation === 'remove') {
            if (storage.getString(key) !== undefined) storage.delete(key);
        }
        else {
            const current = storage.getString(key);
            const saved = current ?? (shared ? storage.getString(storageKeyFor(contributionNamespace, request.key)) : undefined);
            if (saved === undefined) return { status: 'ready', value: null };
            const value = PluginUiJsonValueV1Schema.parse(JSON.parse(saved));
            if (current === undefined) storage.set(key, saved);
            return { status: 'ready', value };
        }
        return { status: 'ready', value: null };
    };
}
