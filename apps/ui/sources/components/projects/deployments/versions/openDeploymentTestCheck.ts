import type { AnalyticsViewDefinitionInputV1, DataViewRefV1 } from '@happier-dev/database-protocol/v1';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_ACTION_IDS, ArtifactActionOutputSchemasV1 } from '@happier-dev/plugin-sdk/resources';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { resolveDeploymentVersionTestRuleV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import type { CheckVisitorSubject } from '@/components/workflows/checks/CheckLookInto';
import type { CheckStart } from '@/components/workflows/checks/viewCheck';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorUiActionExecutor } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';

import { findDeploymentTestGoalViews } from './deploymentTestGoalChecks';
import type { DeploymentVersionView } from './deploymentVersionViews';
import { readDeploymentEventProductViews } from './readDeploymentEventProductViews';

type ProductSource = Extract<DataViewRefV1, { kind: 'product-analytics' }>;
type GoalSource = ProductSource & Readonly<{
    query: Extract<ProductSource['query'], { operation: 'trend' }>;
}>;
export type DeploymentTestCheckGoal = AnalyticsViewDefinitionInputV1 & Readonly<{
    source: GoalSource;
    presentation: Readonly<{ kind: 'chart'; measure: 'events' | 'uniqueActors' }>;
}>;
export type DeploymentTestCheckResult = Readonly<{ status: 'opened' }>
    | Readonly<{ status: 'refused'; code: string }>;

const WEEK_MS = 604_800_000;
/** What a new chart shows. The check reads its own weeks. */
const SHOWN_WEEKS = 12;

/**
 * What the test looked for, as a chart of the whole Environment in weeks: who did it, or how often it happened. After the choice
 * everybody has the same version, so there is no comparison to repeat. Null when a chart would count something else.
 */
export function deploymentTestCheckGoal(goal: Pick<NonNullable<DeploymentVersionView['mainGoal']>, 'kind' | 'step'>,
    { serverId, environmentId, title, nowMs }: Readonly<{ serverId: string; environmentId: string; title: string | null; nowMs: number }>): DeploymentTestCheckGoal | null {
    if ((goal.kind !== 'rate' && goal.kind !== 'frequency') || !goal.step || goal.step.propertyFilter) return null;
    const { event } = goal.step;
    return {
        title: title ?? event,
        source: { kind: 'product-analytics', query: { operation: 'trend', input: { serverId, environmentId, since: nowMs - SHOWN_WEEKS * WEEK_MS, until: nowMs, bucketMs: WEEK_MS, event } } },
        presentation: { kind: 'chart', measure: goal.kind === 'rate' ? 'uniqueActors' : 'events' },
    };
}

function isCheckScopeCurrent(lifetime: ServerAccountScopeLifetime): boolean {
    return lifetime.isCurrent() && areServerAccountScopesEqual(lifetime.scope, getActiveServerAccountScope());
}

export async function openDeploymentTestCheck(
    lifetime: ServerAccountScopeLifetime | null,
    version: Pick<DeploymentVersionView, 'environmentId' | 'mayChange'> & Partial<Pick<DeploymentVersionView, 'key' | 'mainGoal' | 'serving' | 'environmentName' | 'off' | 'test'>>,
    goal: DeploymentTestCheckGoal,
    /** What the check begins with, once the site's own answer is known. */
    begin?: (subject: CheckVisitorSubject | undefined) => CheckStart,
): Promise<DeploymentTestCheckResult> {
    const { environmentId, mayChange } = version;
    if (!mayChange) return { status: 'refused', code: 'deployment_access_denied' };
    if (!lifetime || !isCheckScopeCurrent(lifetime)) {
        return { status: 'refused', code: 'deployment_unavailable' };
    }
    const request = new AbortController();
    const retirement = lifetime.onRetire(() => request.abort());
    try {
        const views = await readDeploymentEventProductViews(lifetime, request.signal);
        if (!isCheckScopeCurrent(lifetime)) return { status: 'refused', code: 'deployment_unavailable' };
        const [saved] = findDeploymentTestGoalViews(views, goal, environmentId);
        let artifactId = saved?.artifactId;
        if (!artifactId) {
            const { serverId, accountId } = lifetime.scope;
            const execute = createFrontDoorUiActionExecutor(undefined, { serverId, expectedAccountId: accountId });
            const result = await execute(ACTION_INVOKE_ACTION_ID_V1, {
                action: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.create },
                input: goal,
            }, { signal: request.signal });
            artifactId = ArtifactActionOutputSchemasV1['artifact.create'].parse(result).artifactId;
        }
        // The window is loaded when it is opened, so a page that only offers it stays light.
        const { showViewCheckSheet } = await import('@/components/workflows/checks/ViewCheckSheet');
        if (!isCheckScopeCurrent(lifetime)) return { status: 'refused', code: 'deployment_unavailable' };
        const rule = version.serving && resolveDeploymentVersionTestRuleV1(version.serving);
        const visitorSubject: CheckVisitorSubject | undefined = rule && version.key && version.mainGoal ? {
            answer: { kind: 'visitors', serverId: goal.source.query.input.serverId, environmentId, key: version.key, ruleId: rule.ruleId },
            goal: version.mainGoal,
            site: { place: version.environmentName, unit: version.mainGoal.kind === 'rate' ? t('visitorVersions.ofHundredPlain') : version.mainGoal.unit,
                ...(version.test?.endedAtMs === null ? { away: 'test_running' } : version.off ? { away: 'not_online' } : {}) },
        } : undefined;
        showViewCheckSheet({ artifactId, name: saved?.title ?? goal.title, ...(visitorSubject ? { visitorSubject } : {}), ...(begin ? { start: begin(visitorSubject) } : {}) });
        return { status: 'opened' };
    } catch (error) {
        const code = error instanceof HappyError ? error.code : error instanceof PluginError ? error.data.code : undefined;
        return { status: 'refused', code: code ?? 'deployment_unavailable' };
    } finally {
        retirement.dispose();
    }
}
