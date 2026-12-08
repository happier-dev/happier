import { markDemoRuntimeInstalled } from '@/sync/domains/state/demoRuntimeInstallation';

function createStorage(): Storage {
    const values = new Map<string, string>();
    const storage: Storage = {
        get length() { return values.size; },
        clear() { values.clear(); },
        getItem(key) { return values.get(String(key)) ?? null; },
        key(index) { return Array.from(values.keys())[index] ?? null; },
        removeItem(key) { values.delete(String(key)); },
        setItem(key, value) { values.set(String(key), String(value)); },
    };
    for (const name of Object.keys(storage)) {
        Object.defineProperty(storage, name, { enumerable: false });
    }
    return new Proxy(storage, {
        get(target, key, receiver) {
            return Reflect.has(target, key) ? Reflect.get(target, key, receiver)
                : typeof key === 'string' ? values.get(key) : undefined;
        },
        has(target, key) {
            return Reflect.has(target, key) || (typeof key === 'string' && values.has(key));
        },
        set(_target, key, value) {
            if (typeof key !== 'string') return false;
            storage.setItem(key, value);
            return true;
        },
        deleteProperty(_target, key) {
            if (typeof key !== 'string') return false;
            storage.removeItem(key);
            return true;
        },
        ownKeys(target) {
            return [...Reflect.ownKeys(target), ...Array.from(values.keys()).filter(key => !Reflect.has(target, key))];
        },
        getOwnPropertyDescriptor(target, key) {
            return Reflect.getOwnPropertyDescriptor(target, key) ?? (typeof key === 'string' && values.has(key)
                ? { configurable: true, enumerable: true, writable: true, value: values.get(key) }
                : undefined);
        },
    });
}

export function installDemoBrowserStorage(): void {
    if (typeof window === 'undefined') throw new Error('The demo runtime requires a browser');
    const localStorage = createStorage();
    const sessionStorage = createStorage();
    for (const realm of new Set([window, globalThis])) {
        Object.defineProperties(realm, {
            localStorage: { configurable: true, value: localStorage },
            sessionStorage: { configurable: true, value: sessionStorage },
            indexedDB: { configurable: true, value: undefined },
        });
    }
    markDemoRuntimeInstalled();
}
