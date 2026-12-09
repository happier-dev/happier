import {
    createUsageSessionWidgetPresets as createProtocolUsageSessionWidgetPresets,
    createUsageWidgetPresetFragments,
    createUsageWidgetPresets as createProtocolUsageWidgetPresets,
    USAGE_SESSION_WIDGET_AREA,
    USAGE_SESSION_WIDGET_PRESET_ID,
    USAGE_WIDGET_PRESET_IDS,
    type UsageWidgetPresetId,
} from '@happier-dev/protocol/widgets';

export {
    createUsageWidgetPresetFragments,
    USAGE_SESSION_WIDGET_AREA,
    USAGE_SESSION_WIDGET_PRESET_ID,
    USAGE_WIDGET_PRESET_IDS,
    type UsageWidgetPresetId,
};

const MAX_CACHED_USAGE_PRESET_VARIANTS = 16;
const usageWidgetPresetsCache = new Map<string, ReturnType<typeof createProtocolUsageWidgetPresets>>();
const usageSessionWidgetPresetsCache = new Map<string, ReturnType<typeof createProtocolUsageSessionWidgetPresets>>();

function readCachedLru<V>(cache: Map<string, V>, key: string, build: () => V): V {
    const existing = cache.get(key);
    if (existing !== undefined) {
        cache.delete(key);
        cache.set(key, existing);
        return existing;
    }
    const created = build();
    cache.set(key, created);
    if (cache.size > MAX_CACHED_USAGE_PRESET_VARIANTS) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
    }
    return created;
}

/** Usage composition comes from the same host-owned metadata that headless widget Actions read. */
export function createUsageWidgetPresets(
    ...args: Parameters<typeof createProtocolUsageWidgetPresets>
): ReturnType<typeof createProtocolUsageWidgetPresets> {
    const [names, options] = args;
    const key = JSON.stringify([
        options?.initialMetric ?? null,
        names ? USAGE_WIDGET_PRESET_IDS.map((id) => names[id]) : null,
    ]);
    return readCachedLru(usageWidgetPresetsCache, key, () => createProtocolUsageWidgetPresets(...args));
}

export function createUsageSessionWidgetPresets(
    ...args: Parameters<typeof createProtocolUsageSessionWidgetPresets>
): ReturnType<typeof createProtocolUsageSessionWidgetPresets> {
    const [name] = args;
    const key = name === undefined ? '\u0000default' : name;
    return readCachedLru(usageSessionWidgetPresetsCache, key, () => createProtocolUsageSessionWidgetPresets(...args));
}
