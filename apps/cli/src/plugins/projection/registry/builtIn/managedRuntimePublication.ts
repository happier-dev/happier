import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { resolveCliRuntimeAssetPath } from '@/packagedRuntime/assets/resolveCliRuntimeAssetPath';

export function managedProviderKey(pluginId: string, providerId: string): string {
    return `${pluginId}\u0000${providerId}`;
}

let cachedUnavailableManagedProviderKeys: Readonly<{
    path: string;
    dev: number;
    ino: number;
    size: number;
    mtimeMs: number;
    ctimeMs: number;
    keys: ReadonlySet<string>;
}> | null = null;

export function readUnavailableManagedProviderKeys(runtimeRoot?: string): ReadonlySet<string> {
    const packageJsonPath = runtimeRoot ? join(runtimeRoot, 'package.json') : resolveCliRuntimeAssetPath('package.json');
    const info = statSync(packageJsonPath);
    if (
        cachedUnavailableManagedProviderKeys
        && cachedUnavailableManagedProviderKeys.path === packageJsonPath
        && cachedUnavailableManagedProviderKeys.dev === info.dev
        && cachedUnavailableManagedProviderKeys.ino === info.ino
        && cachedUnavailableManagedProviderKeys.size === info.size
        && cachedUnavailableManagedProviderKeys.mtimeMs === info.mtimeMs
        && cachedUnavailableManagedProviderKeys.ctimeMs === info.ctimeMs
    ) {
        return cachedUnavailableManagedProviderKeys.keys;
    }
    const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as Readonly<{
        happier?: Readonly<{ managedRuntimePublication?: unknown }>;
    }>;
    const metadata = packageJson.happier?.managedRuntimePublication;
    // An unmaterialized source checkout has no pack claim and retains its normal
    // developer runtime. Every tarball produced by packTarball carries metadata.
    if (metadata === undefined) {
        const empty: ReadonlySet<string> = new Set();
        cachedUnavailableManagedProviderKeys = {
            path: packageJsonPath,
            dev: info.dev,
            ino: info.ino,
            size: info.size,
            mtimeMs: info.mtimeMs,
            ctimeMs: info.ctimeMs,
            keys: empty,
        };
        return empty;
    }
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
        throw new Error('Invalid CLI managed runtime publication metadata');
    }
    const record = metadata as Readonly<Record<string, unknown>>;
    if (
        record.v !== 1
        || (record.mode !== 'source-only' && record.mode !== 'complete')
        || !Array.isArray(record.unavailableProviderRefs)
        || Object.keys(record).sort().join(',') !== 'mode,unavailableProviderRefs,v'
    ) {
        throw new Error('Invalid CLI managed runtime publication metadata');
    }
    const keys = new Set<string>();
    for (const value of record.unavailableProviderRefs) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new Error('Invalid CLI managed runtime publication provider reference');
        }
        const ref = value as Readonly<Record<string, unknown>>;
        const pluginId = typeof ref.pluginId === 'string' ? ref.pluginId.trim() : '';
        const providerId = typeof ref.providerId === 'string' ? ref.providerId.trim() : '';
        if (!pluginId || !providerId || Object.keys(ref).sort().join(',') !== 'pluginId,providerId') {
            throw new Error('Invalid CLI managed runtime publication provider reference');
        }
        const key = managedProviderKey(pluginId, providerId);
        if (keys.has(key)) {
            throw new Error(`Duplicate CLI managed runtime publication provider reference '${pluginId}:${providerId}'`);
        }
        keys.add(key);
    }
    if (record.mode === 'complete' && keys.size > 0) {
        throw new Error('Complete CLI managed runtime publication cannot suppress provider facets');
    }
    if (record.mode === 'source-only' && keys.size === 0) {
        throw new Error('Source-only CLI managed runtime publication must identify unavailable provider facets');
    }
    const resolvedKeys: ReadonlySet<string> = record.mode === 'source-only' ? keys : new Set();
    cachedUnavailableManagedProviderKeys = {
        path: packageJsonPath,
        dev: info.dev,
        ino: info.ino,
        size: info.size,
        mtimeMs: info.mtimeMs,
        ctimeMs: info.ctimeMs,
        keys: resolvedKeys,
    };
    return resolvedKeys;
}
