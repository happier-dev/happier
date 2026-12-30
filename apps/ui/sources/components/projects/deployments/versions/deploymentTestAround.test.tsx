import { afterEach, expect, it, vi } from 'vitest';
import { encodeAnalyticsViewArtifact, type AnalyticsViewDefinitionInputV1 } from '@happier-dev/database-protocol/v1';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { deploymentTestCheckGoal, openDeploymentTestCheck } from './openDeploymentTestCheck';

const boundary = vi.hoisted(() => ({
    account: { serverId: 'home', accountId: 'owner' },
    list: vi.fn(),
    execute: vi.fn(),
    sheet: vi.fn(),
}));

vi.mock('@/sync/domains/scope/activeServerAccountScope', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/domains/scope/activeServerAccountScope')>(), getActiveServerAccountScope: () => boundary.account,
}));
vi.mock('@/sync/ops/actions/actionAccountContext', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/actionAccountContext')>(),
    captureLazyActionAccountContext: async () => ({ workflowArtifacts: { list: boundary.list }, dispose() {} }),
}));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorUiActionExecutor: () => boundary.execute,
}));
vi.mock('@/components/workflows/checks/ViewCheckSheet', () => ({ showViewCheckSheet: boundary.sheet }));

afterEach(async () => { await standardCleanup(); vi.resetAllMocks(); });

const lifetime: ServerAccountScopeLifetime = {
    scope: boundary.account, isCurrent: () => true, onRetire: () => ({ dispose() {} }),
};
const staging = { environmentId: 'staging' };
const production = { environmentId: 'production' };
function goal(environmentId: string, event: string) {
    return {
        title: event,
        source: { kind: 'product-analytics', query: { operation: 'trend',
            input: { serverId: 'home-identity', environmentId, since: 0, until: 100, bucketMs: 10, event },
        } },
        presentation: { kind: 'chart', measure: 'events' },
    } satisfies AnalyticsViewDefinitionInputV1;
}

function saved(id: string, definition: AnalyticsViewDefinitionInputV1) {
    const artifact = encodeAnalyticsViewArtifact(definition);
    return {
        artifactId: id, ownerAccountId: 'owner', access: 'owner', header: artifact.header, body: artifact.body,
        seq: 1, createdAt: 1, updatedAt: 1, headerVersion: 1, bodyVersion: 1,
    };
}

it('reuses the goal view in its Environment, creates the other Environment’s exact goal, and carries the deployment refusal', async () => {
    const stagingGoal = goal(staging.environmentId, 'stage-signup');
    const productionGoal = goal(production.environmentId, 'paid');
    boundary.list.mockResolvedValue({
        coverage: 'complete',
        items: [saved('other-goal', goal(production.environmentId, 'stage-signup')), saved('staging-view', stagingGoal)],
    });
    boundary.execute.mockResolvedValue({ artifactId: 'production-view', revision: { headerVersion: 1, bodyVersion: 1 } });

    expect(await openDeploymentTestCheck(lifetime, { environmentId: staging.environmentId, mayChange: true }, stagingGoal))
        .toEqual({ status: 'opened' });
    expect(boundary.sheet).toHaveBeenLastCalledWith({ artifactId: 'staging-view', name: 'stage-signup' });
    expect(boundary.execute).not.toHaveBeenCalled();

    expect(await openDeploymentTestCheck(lifetime, { environmentId: production.environmentId, mayChange: true }, productionGoal))
        .toEqual({ status: 'opened' });
    expect(boundary.execute.mock.lastCall?.[1].input).toEqual(productionGoal);
    expect(boundary.sheet).toHaveBeenLastCalledWith({ artifactId: 'production-view', name: 'paid' });

    boundary.list.mockClear();
    expect(await openDeploymentTestCheck(lifetime, { environmentId: production.environmentId, mayChange: false }, productionGoal))
        .toEqual({ status: 'refused', code: 'deployment_access_denied' });
    expect(boundary.list).not.toHaveBeenCalled();
});

it('counts who did it or how often it happened in the Environment, and nothing when a chart would count something else', () => {
    const rate = { id: 'goal', kind: 'rate', unit: 'rate', direction: 'higher', windowMs: 604_800_000, step: { event: 'signup' } } as const;
    const at = { serverId: 'home-identity', environmentId: 'staging', title: 'Signs up', nowMs: 12 * 604_800_000 };
    expect(deploymentTestCheckGoal(rate, at)).toEqual({ title: 'Signs up', presentation: { kind: 'chart', measure: 'uniqueActors' }, source: { kind: 'product-analytics',
        query: { operation: 'trend', input: { serverId: 'home-identity', environmentId: 'staging', since: 0, until: at.nowMs, bucketMs: 604_800_000, event: 'signup' } } } });
    expect(deploymentTestCheckGoal({ ...rate, kind: 'frequency', unit: 'count' }, { ...at, title: null })).toMatchObject({ title: 'signup', presentation: { measure: 'events' } });
    expect(deploymentTestCheckGoal({ ...rate, step: { event: 'signup', propertyFilter: { key: 'plan', value: 'pro' } } }, at)).toBeNull();
});
