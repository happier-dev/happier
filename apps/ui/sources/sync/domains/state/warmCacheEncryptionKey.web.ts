export type WarmCacheEncryptionKeyResolution =
    | Readonly<{ kind: 'ready'; key: string }>
    | Readonly<{ kind: 'unavailable'; reason: 'unsupported-platform' | 'keystore-unavailable' }>;

const WEB_UNAVAILABLE_RESOLUTION: WarmCacheEncryptionKeyResolution = Object.freeze({
    kind: 'unavailable',
    reason: 'unsupported-platform',
});

export function prepareWarmCacheEncryptionKey(): Promise<WarmCacheEncryptionKeyResolution> {
    return Promise.resolve(WEB_UNAVAILABLE_RESOLUTION);
}

export function readResolvedWarmCacheEncryptionKey(): string | null {
    return null;
}
