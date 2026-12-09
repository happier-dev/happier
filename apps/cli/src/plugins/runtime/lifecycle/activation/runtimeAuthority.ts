import { PluginRuntimeCapabilityFamilyV1Schema } from '@happier-dev/protocol/plugins/runtime/api';
import type { PluginRuntimeCapabilityFamilyV1 } from '@happier-dev/protocol';
import { z } from 'zod/mini';

export type PluginRuntimeAuthoritySnapshotV1 = Readonly<{
    runtimeCapabilities: readonly PluginRuntimeCapabilityFamilyV1[];
}>;

type RuntimeAuthorityRegistryProjection = Readonly<{
    runtimeCapabilitiesByPluginId?: ReadonlyMap<string, ReadonlySet<string>>;
}>;

const RUNTIME_CAPABILITY_FAMILIES_SCHEMA = z.array(PluginRuntimeCapabilityFamilyV1Schema);

export function snapshotActivatedPluginRuntimeAuthority(
    registry: RuntimeAuthorityRegistryProjection | null,
    pluginId: string,
): PluginRuntimeAuthoritySnapshotV1 | null {
    const runtimeCapabilities =
        registry?.runtimeCapabilitiesByPluginId?.get(pluginId);
    if (!runtimeCapabilities) return null;
    return Object.freeze({
        runtimeCapabilities: Object.freeze(
            RUNTIME_CAPABILITY_FAMILIES_SCHEMA.parse(
                [...runtimeCapabilities].sort(),
            ),
        ),
    });
}

export function materializePluginRuntimeAuthority(
    authority: PluginRuntimeAuthoritySnapshotV1 | null | undefined,
): Readonly<{
    capabilities: ReadonlySet<string>;
}> {
    return Object.freeze({
        capabilities: new Set(authority?.runtimeCapabilities ?? []),
    });
}
