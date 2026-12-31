import * as React from 'react';
import { ANALYTICS_DIRECT_SOURCE_KEY } from '@happier-dev/plugins-telemetry/capture-views';
import type { DeploymentReadDemandV1 } from '@happier-dev/deployments';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { buildDeploymentTestProductHref } from '../deploymentInsightsNavigation';
import type { ProductFilter } from '../productAnalytics/productAnalyticsModel';
import type { DeploymentVersionView } from './deploymentVersionViews';
import type { TestGroup } from './TestGoals';
import type { TestNumberParts } from './TestNumbers';
import type { TestPart, TestPartKind } from './TestParts';
import type { TestWayStep } from './TestWay';
import { measureOf, type DeploymentTestReading } from './testReading';
import { useDeploymentTestBreakdown, useDeploymentTestGroupReading, useDeploymentTestWay } from './useDeploymentTestReading';

type Kinds = TestNumberParts['kinds'];
const FIRST_KINDS: Kinds = { devices: 'device', sources: 'referrer', pages: 'entry' };
const PRODUCT_DIMENSIONS = {
    device: 'device', browser: 'browser', os: 'os', referrer: 'source', utm_campaign: 'campaign', entry: 'page', next: 'page',
} as const satisfies Record<TestPartKind, ProductFilter['dimension']>;

function testPart({ status, reading, failure, retry }: ReturnType<typeof useDeploymentTestBreakdown>): TestPart {
    if (reading?.status === 'no-longer-kept') return { status: 'gone', rows: [] };
    if (reading) return { status: 'ready', rows: reading.rows.map(({ key, versions }) => ({ key, versions: versions.map(({ version, assigned, value }) => ({ version, visitors: assigned, value })) })) };
    return status === 'loading' ? { status, rows: [] } : { status: 'unavailable', rows: [], ...(failure?.retryable === false ? {} : { retry: () => void retry() }) };
}

/** From the page they saw to the goal, in the words of this test. */
function testWay(way: ReturnType<typeof useDeploymentTestWay>['reading'], reading: DeploymentTestReading, version: DeploymentVersionView): readonly TestWayStep[] | null {
    if (way?.status !== 'ready') return null;
    const goal = reading.comparison.goals.find((candidate) => candidate.purpose === 'main');
    const seen = way.steps[0]?.step.event === '$pageview' && !way.steps[0].step.propertyFilter ? way.steps.slice(1) : way.steps;
    return [
        { id: 'seen', title: t('visitorVersions.sawPage'), versions: reading.comparison.versions.map(({ version: id, displayed }) => ({ version: id, visitors: displayed })) },
        ...seen.map(({ step, versions }, index) => ({
            id: `${index}:${step.event}`,
            title: index === seen.length - 1 && goal ? measureOf(reading, goal.id).title
                : step.event === '$pageview' && step.propertyFilter ? t('deploymentTelemetry.product.funnel.visited', { path: String(step.propertyFilter.value) })
                    : version.pageEvents?.find(({ name }) => name === step.event)?.meaning ?? step.event,
            versions: versions.map(({ version: id, reached }) => ({ version: id, visitors: reached })),
        })),
    ];
}

/** What stands behind the numbers of one test or one of its finished rounds; undefined while there is nothing to look into. */
export function useDeploymentTestNumbers(lifetime: ServerAccountScopeLifetime, projectSourceId: string, version: DeploymentVersionView,
    reading: DeploymentTestReading | null, demand: DeploymentReadDemandV1): TestNumberParts | undefined {
    const { environmentId } = version;
    const router = useRouter();
    const address = React.useMemo(() => ({ projectSourceId, environmentId }), [environmentId, projectSourceId]);
    const [group, setGroup] = React.useState<TestGroup>('all');
    const [kinds, setKinds] = React.useState<Kinds>(FIRST_KINDS);
    const source = version.test?.reading;
    const explorable = reading !== null && (source?.state === 'live' || (source?.state === 'settled' && source.operands !== undefined));
    // The first day shows nothing by group, so nothing is read for it.
    const shown = explorable && (source.state === 'settled' || reading.comparison.cohorts.length > 0);
    const parts = React.useMemo(() => ({ ...demand, visible: demand.visible && shown }), [demand, shown]);
    const grouped = useDeploymentTestGroupReading(lifetime, address, version, group === 'computers' ? 'computers' : 'phones',
        React.useMemo(() => ({ ...demand, visible: demand.visible && explorable && group !== 'all' }), [demand, explorable, group]));
    const devices = testPart(useDeploymentTestBreakdown(lifetime, address, version, kinds.devices, parts));
    const sources = testPart(useDeploymentTestBreakdown(lifetime, address, version, kinds.sources, parts));
    const pages = testPart(useDeploymentTestBreakdown(lifetime, address, version, kinds.pages, parts));
    const way = useDeploymentTestWay(lifetime, address, version, parts);
    if (!explorable) return undefined;
    const { testId } = source.comparison;
    return {
        group, onGroup: setGroup, grouped: grouped.reading, kinds, onKind: (card, kind) => setKinds((current) => ({ ...current, [card]: kind })),
        parts: { devices, sources, pages }, way: testWay(way.reading, reading, version),
        ...(way.status === 'unavailable' && !way.reading ? { wayRefused: { code: way.failure?.code ?? null, ...(way.failure?.retryable === false ? {} : { retry: () => void way.retry() }) } } : {}),
        onOpenProduct: (row, versionId) => router.push(buildDeploymentTestProductHref({ serverId: lifetime.scope.serverId, projectSourceId, environmentId }, testId, versionId,
            row && row.key !== null && row.key !== ANALYTICS_DIRECT_SOURCE_KEY
                ? { dimension: PRODUCT_DIMENSIONS[row.kind], operator: 'is', value: row.key }
                : undefined)),
    };
}
