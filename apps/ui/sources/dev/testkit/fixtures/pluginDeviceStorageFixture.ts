import { createPluginDeviceState } from '../../../components/plugins/surfaces/pluginDeviceState';

/** Keeps the device store in memory while using the app's real scoped request owner. */
export function createPluginDeviceStorageFixture() {
    const values = new Map<string, string>();
    const storage = {
        getString: (key: string) => values.get(key),
        set: (key: string, value: string) => { values.set(key, value); },
        delete: (key: string) => { values.delete(key); },
    };
    return { values, request: createPluginDeviceState(storage, ['home', 'account', 'plugin'], 'contribution') };
}
