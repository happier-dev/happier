import {
    FEATURE_IDS, getCanonicalFeatureId, getFeatureDependencies, type FeatureId,
} from '@happier-dev/protocol/features/catalog';
import { FeaturesResponseSchema, type FeaturesResponse } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';

const storyFeatures = [
    'sessions', 'sessions.filteredListing', 'sessions.board', 'sessions.conversations', 'workflows', 'deployments', 'teams',
    'plugins', 'plugins.ui', 'plugins.ui.reactNativeBundles', 'terminal.transport.byteStream', 'inbox.global',
    'prompts.library', 'files.editor', 'machines.pools',
] as const satisfies readonly FeatureId[];

export function createDemoFeaturesResponse() {
    const enabled = new Set<FeatureId>();
    function enable(id: FeatureId) {
        const canonical = getCanonicalFeatureId(id);
        if (enabled.has(canonical)) return;
        enabled.add(canonical);
        for (const dependency of getFeatureDependencies(canonical)) enable(dependency);
    }
    for (const id of storyFeatures) enable(id);

    // Schema defaults share disabled leaf objects. Give each serialized feature its own leaf before setting bits.
    // Workflows has no default: a Home that doesn't name it leaves it unknown, and only a named bit can be set.
    const snapshot: FeaturesResponse = JSON.parse(JSON.stringify(FeaturesResponseSchema.parse({
        features: { workflows: { enabled: false } }, capabilities: {},
    })));
    for (const id of FEATURE_IDS) {
        tryWriteServerEnabledBitInPlace(snapshot, id, enabled.has(getCanonicalFeatureId(id)));
    }
    return snapshot;
}
