import type { FeatureId } from '@happier-dev/protocol/features/catalog';
import type { FeatureDecision } from '@happier-dev/protocol/features/decision';

/** Canned Home decisions for fixtures that replace the server feature read. */
export function createServerFeatureDecisionMock(isEnabled: (featureId: FeatureId) => boolean = () => false) {
    const useFeatureDecision = (featureId: FeatureId | null): FeatureDecision | null => {
        if (featureId === null || !isEnabled(featureId)) return null;
        return {
            featureId,
            state: 'enabled',
            blockedBy: null,
            blockerCode: 'none',
            diagnostics: [],
            evaluatedAt: 0,
            scope: { scopeKind: 'main_selection' },
        };
    };

    return {
        useFeatureDecision,
        useBotNewWorkEnabled: (applicable = true) => applicable && isEnabled('bots'),
        useDeploymentNewWorkEnabled: () => isEnabled('deployments'),
    } satisfies Pick<typeof import('@/hooks/server/useFeatureDecision'),
        'useFeatureDecision' | 'useBotNewWorkEnabled' | 'useDeploymentNewWorkEnabled'>;
}
