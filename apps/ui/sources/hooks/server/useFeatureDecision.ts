import * as React from 'react';
import type { FeatureDecision} from '@happier-dev/protocol/features/decision';
import type { FeatureId } from '@happier-dev/protocol/features/catalog';

import {
    resolveMainSelectionFeatureDecision,
    resolveRuntimeFeatureDecisionFromSnapshot,
    useServerFeaturesMainSelectionSnapshot,
    useServerFeaturesRuntimeSnapshot,
    useServerFeaturesSnapshotForServerId,
} from '@/sync/domains/features/featureDecisionRuntime';
import { resolveFeatureDecisionSnapshotStrategy } from '@/sync/domains/features/featureDecisionProbeStrategy';
import { useEffectiveServerSelection } from '@/hooks/server/useEffectiveServerSelection';
import type { FeatureScopeParams } from './featureScope';
import { useFeatureLocalPolicySettings } from './useFeatureLocalPolicySettings';

export type FeatureDecisionScopeParams = FeatureScopeParams;

export function useFeatureDecision(featureId: FeatureId | null, scope?: FeatureDecisionScopeParams): FeatureDecision | null {
    const ids = React.useMemo(() => featureId === null ? [] : [featureId], [featureId]);
    const decisions = useFeatureDecisions(ids, scope);
    return featureId === null ? null : decisions[featureId] ?? null;
}

export function useBotNewWorkEnabled(applicable = true): boolean {
    return useFeatureDecision(applicable ? 'bots' : null)?.state === 'enabled';
}

/** New deployment work is decided on the Home that will admit it. */
export function useDeploymentNewWorkEnabled(serverId?: string | null): boolean {
    return useFeatureDecision('deployments', serverId ? { scopeKind: 'spawn', serverId } : { scopeKind: 'runtime' })?.state === 'enabled';
}

export function useFeatureDecisions(
    featureIds: readonly FeatureId[],
    scope?: FeatureDecisionScopeParams,
): Readonly<Partial<Record<FeatureId, FeatureDecision | null>>> {
    const settings = useFeatureLocalPolicySettings();
    const scopeKind = scope?.scopeKind ?? 'main_selection';
    const selection = useEffectiveServerSelection();
    const hasMainSelectionServerIds = selection.serverIds.length > 0;
    const { runtimeEnabled, spawnEnabled, mainSelectionEnabled } = React.useMemo(() => {
        let runtime = false;
        let spawn = false;
        let mainSelection = false;
        for (const featureId of featureIds) {
            const strategy = resolveFeatureDecisionSnapshotStrategy({
                featureId, settings, scopeKind, hasMainSelectionServerIds,
            });
            if (strategy.runtimeEnabled) runtime = true;
            if (strategy.spawnEnabled) spawn = true;
            if (strategy.mainSelectionEnabled) mainSelection = true;
        }
        return { runtimeEnabled: runtime, spawnEnabled: spawn, mainSelectionEnabled: mainSelection };
    }, [featureIds, settings, scopeKind, hasMainSelectionServerIds]);
    const runtimeSnapshot = useServerFeaturesRuntimeSnapshot({ enabled: runtimeEnabled });
    const spawnServerId =
        scope && scope.scopeKind === 'spawn' && typeof scope.serverId === 'string'
            ? scope.serverId.trim()
            : '';
    const spawnSnapshot = useServerFeaturesSnapshotForServerId(spawnServerId, {
        enabled: spawnEnabled,
    });
    const mainSelectionSnapshot = useServerFeaturesMainSelectionSnapshot(selection.serverIds, {
        enabled: mainSelectionEnabled,
    });

    return React.useMemo(() => Object.fromEntries(featureIds.map((featureId): readonly [FeatureId, FeatureDecision | null] => {
        if (scopeKind === 'main_selection' && hasMainSelectionServerIds) {
            return [featureId, resolveMainSelectionFeatureDecision({ featureId, settings, snapshot: mainSelectionSnapshot })];
        }
        const snapshot = scopeKind === 'spawn' ? spawnSnapshot : runtimeSnapshot;
        const decisionScope = scopeKind === 'spawn'
            ? { scopeKind, ...(spawnServerId ? { serverId: spawnServerId } : {}) }
            : { scopeKind };
        return [featureId, resolveRuntimeFeatureDecisionFromSnapshot({ featureId, settings, snapshot, scope: decisionScope })];
    })), [featureIds, hasMainSelectionServerIds, mainSelectionSnapshot, runtimeSnapshot, scopeKind, settings, spawnServerId, spawnSnapshot]);
}
