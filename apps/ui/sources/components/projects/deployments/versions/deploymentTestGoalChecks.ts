import type { AnalyticsViewDefinitionInputV1, SavedAnalyticsViewV1 } from '@happier-dev/database-protocol/v1';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { readViewCheckLimits } from '@/components/workflows/checks/viewCheck';
import { readListedHostedDataViewDelivery } from '@/sync/domains/workflows/hostedDataViewDeliveryBroker';

export function findDeploymentTestGoalViews(
    views: readonly SavedAnalyticsViewV1[], goal: AnalyticsViewDefinitionInputV1, environmentId: string,
): readonly SavedAnalyticsViewV1[] {
    const { source } = goal;
    if (source.kind !== 'product-analytics' || source.query.input.environmentId !== environmentId) return [];
    const { since: _since, until: _until, ...selection } = source.query.input;
    return views.filter(view => {
        if (view.source.kind !== 'product-analytics' || view.source.collectorMachineId !== source.collectorMachineId
            || view.source.query.operation !== source.query.operation
            || !pluginJsonValuesEqual(view.presentation, goal.presentation)) return false;
        // The check reads rolling periods. Identity includes their size and selector, while the
        // saved chart's absolute viewing dates move independently.
        const { since: _viewSince, until: _viewUntil, ...viewSelection } = view.source.query.input;
        return pluginJsonValuesEqual(viewSelection, selection);
    });
}

export function readDeploymentTestGoalChecks(views: readonly SavedAnalyticsViewV1[],
    sets: readonly WorkflowTriggerSetV1[], goal: AnalyticsViewDefinitionInputV1, environmentId: string) {
    return findDeploymentTestGoalViews(views, goal, environmentId).flatMap(({ artifactId }) =>
        readViewCheckLimits(sets, artifactId, readListedHostedDataViewDelivery));
}
