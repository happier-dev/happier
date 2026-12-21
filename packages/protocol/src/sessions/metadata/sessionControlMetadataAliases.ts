export const SESSION_MODES_STATE_KEY = 'sessionModesV1';
export const LEGACY_ACP_SESSION_MODES_STATE_KEY = 'acpSessionModesV1';

export const SESSION_MODELS_STATE_KEY = 'sessionModelsV1';
export const LEGACY_ACP_SESSION_MODELS_STATE_KEY = 'acpSessionModelsV1';
const SESSION_MODEL_METADATA_KEYS = [SESSION_MODELS_STATE_KEY, LEGACY_ACP_SESSION_MODELS_STATE_KEY] as const;

export const SESSION_CONFIG_OPTIONS_STATE_KEY = 'sessionConfigOptionsV1';
export const LEGACY_ACP_CONFIG_OPTIONS_STATE_KEY = 'acpConfigOptionsV1';

export function getMetadataKeysForAlias(key: string): readonly string[] {
    switch (key) {
        case SESSION_MODES_STATE_KEY:
        case LEGACY_ACP_SESSION_MODES_STATE_KEY:
            return [SESSION_MODES_STATE_KEY, LEGACY_ACP_SESSION_MODES_STATE_KEY];
        case SESSION_MODELS_STATE_KEY:
        case LEGACY_ACP_SESSION_MODELS_STATE_KEY:
            return [...SESSION_MODEL_METADATA_KEYS];
        case SESSION_CONFIG_OPTIONS_STATE_KEY:
        case LEGACY_ACP_CONFIG_OPTIONS_STATE_KEY:
            return [SESSION_CONFIG_OPTIONS_STATE_KEY, LEGACY_ACP_CONFIG_OPTIONS_STATE_KEY];
        default:
            return [key];
    }
}

export function readMetadataAliasValue<T>(metadata: Readonly<Record<string, unknown>> | null | undefined, ...keys: readonly string[]): T | undefined {
    if (!metadata) return undefined;
    for (const key of keys) {
        if (key in metadata) return metadata[key] as T;
    }
    return undefined;
}

/** The first present alias wins, even when its value is undefined. */
export function readSessionModelsMetadata<T = unknown>(
    metadata: Readonly<Record<string, unknown>> | null | undefined,
): T | undefined {
    return readMetadataAliasValue<T>(metadata, ...SESSION_MODEL_METADATA_KEYS);
}

/** The released Session field is decoded only at the retained metadata boundary. */
export function readSessionPresetIdFromMetadata(
    metadata: unknown,
): string | null | undefined {
    if (!metadata || typeof metadata !== 'object') return undefined;
    const value = 'presetId' in metadata ? metadata.presetId : 'profileId' in metadata ? metadata.profileId : undefined;
    return typeof value === 'string' || value === null ? value : undefined;
}
