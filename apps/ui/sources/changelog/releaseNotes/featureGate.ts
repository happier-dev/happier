import type { FeatureId } from '@happier-dev/protocol/features/catalog';

import { getFeatureBuildPolicyDecision } from '@/sync/domains/features/featureBuildPolicy';

const RELEASE_NOTES_FEATURE_ID = 'app.ui.releaseNotes' as const satisfies FeatureId;

const CHANGELOG_FEATURE_ID = 'app.ui.changelog' as const satisfies FeatureId;

export function isChangelogHistoryEnabled(): boolean {
    return getFeatureBuildPolicyDecision(CHANGELOG_FEATURE_ID) !== 'deny';
}

export function isReleaseNotesFeatureEnabled(): boolean {
    return getFeatureBuildPolicyDecision(RELEASE_NOTES_FEATURE_ID) !== 'deny';
}

export function isReleaseNotesStoryCardsEnabled(): boolean {
    return getFeatureBuildPolicyDecision(RELEASE_NOTES_FEATURE_ID) === 'allow';
}
