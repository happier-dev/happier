import type { PluginProjectedActionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

export type PluginProjectedActionReviewPresentation = Pick<
    PluginProjectedActionV2,
    'title' | 'description' | 'dangerLevel' | 'inputHints' | 'confirmation' | 'confirmVerb' | 'irreversible'
>;
