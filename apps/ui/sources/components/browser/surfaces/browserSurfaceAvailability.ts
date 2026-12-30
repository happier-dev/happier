import { useFeatureDecision, type FeatureDecisionScopeParams } from '@/hooks/server/useFeatureDecision';

import type { BrowserSurfaceUnavailableReason } from './BrowserSurfaceFallback';

export function browserSurfaceFeatureScope(serverId?: string | null): FeatureDecisionScopeParams {
    return serverId ? { scopeKind: 'spawn', serverId } : { scopeKind: 'runtime' };
}

export function useBrowserSurfaceFeatureEnabled(serverId?: string | null): boolean {
    return useFeatureDecision('browser', browserSurfaceFeatureScope(serverId))?.state === 'enabled';
}

export function resolveBrowserSurfaceUnavailableReason(policy: Readonly<{
    browserEnabled: boolean;
    viewTargetsEnabled: boolean;
}>): Extract<BrowserSurfaceUnavailableReason, 'disabled' | 'view_targets_disabled'> | null {
    if (!policy.browserEnabled) return 'disabled';
    if (!policy.viewTargetsEnabled) return 'view_targets_disabled';
    return null;
}
