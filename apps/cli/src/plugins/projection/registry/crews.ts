import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { definePluginProjectionFamilyV2 } from '@/plugins/projection/families';

export const crewsProjectionFamily = definePluginProjectionFamilyV2({
    family: 'crews',
    project: ({ registry }) => ({
        family: 'crews',
        entriesById: Object.freeze(Object.fromEntries((registry.crews ?? []).flatMap(entry => {
            if (!entry.pluginVersion) return [];
            const id = buildQualifiedPluginContributionKey(entry.identity);
            return [[id, Object.freeze({ id, pluginId: entry.pluginId, pluginVersion: entry.pluginVersion,
                definition: entry.definition })]];
        }))),
    }),
});
