import * as React from 'react';

import { isDeploymentReadDemandActiveV1, type DeploymentReadDemandV1 } from '@happier-dev/deployments';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '@happier-dev/plugin-sdk/storage';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { useDeploymentChangesRead } from '../useDeploymentReads';
import type { DeploymentVersionView } from './deploymentVersionViews';
import { deploymentVersionEvents } from './projectDeploymentEvents';
import { estimateTest, testSizingUnavailable } from './testEstimate';
import { TEST_DAY_MS, type TestEventChoice, type TestStartNumbers } from './testPlan';
import { loadDeploymentTestTraffic } from './testTraffic';
import { useDeploymentTestComparisonSource, type DeploymentTestReadingAddress } from './useDeploymentTestReading';

export function useDeploymentTestStartNumbers(lifetime: ServerAccountScopeLifetime | null, address: DeploymentTestReadingAddress,
    version: DeploymentVersionView | null, demand: DeploymentReadDemandV1, pageAddressOverride?: string): TestStartNumbers | null | undefined {
    const { environmentId } = address;
    const selected = environmentId && version?.environmentId === environmentId ? version : null;
    const pageAddress = pageAddressOverride ?? selected?.pageAddress;
    const { controller, reads, kind, placement } = useDeploymentTestComparisonSource(lifetime, address, selected !== null, demand);
    const { snapshot: changes } = useDeploymentChangesRead(kind === 'hosted' && reads ? controller : null, demand);
    const changeItems = changes.failure?.code === 'deployment_access_denied' ? undefined : changes.value?.items;
    const [catalog, setCatalog] = React.useState<Readonly<{ source: typeof reads; events: readonly TestEventChoice[] | null }> | null>(null);
    const visible = isDeploymentReadDemandActiveV1(demand);
    React.useEffect(() => {
        if (!selected || kind !== 'hosted' || !reads || !visible) return;
        const request = new AbortController();
        const { signal } = request;
        const until = Date.now();
        const since = until - 7 * TEST_DAY_MS;
        const limit = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows - 1;
        const loadEvents = async () => {
            const events: TestEventChoice[] = [];
            let offset = 0;
            while (!signal.aborted) {
                const page = await reads.analytics('names', { since, until, offset, limit }, signal);
                events.push(...page.events.filter(({ name }) => !name.startsWith('$')).map(({ name, count }) => ({
                    name, title: name, meaning: null, perWeek: count, conditions: [],
                })));
                if (!page.hasMore || page.events.length === 0) return events;
                offset += page.events.length;
            }
            return events;
        };
        void loadEvents().then(events => {
            if (!signal.aborted) setCatalog({ source: reads, events });
        }, () => {
            if (!signal.aborted) setCatalog({ source: reads, events: null });
        });
        return () => { request.abort(); };
    }, [kind, reads, selected, visible]);
    const loadTraffic = React.useCallback<TestStartNumbers['loadTraffic']>(async (goal, signal) => {
        if (!reads || !lifetime?.isCurrent()) return null;
        const traffic = await loadDeploymentTestTraffic((input, requestSignal) => reads.analytics('goalRate', input, requestSignal),
            goal, Date.now(), signal);
        return lifetime.isCurrent() ? traffic : null;
    }, [lifetime, reads]);
    return React.useMemo(() => {
        if (!selected || kind === 'collector') return null;
        if (placement.status === 'loading' || (placement.status === 'ready' && catalog?.source !== reads)) return undefined;
        if (!reads || kind !== 'hosted' || !catalog?.events) return null;
        const { declarations } = deploymentVersionEvents(changeItems ?? [], environmentId);
        const titles = new Map<string, string>();
        for (const { name, meaning } of [...declarations, ...(selected.pageEvents ?? [])]) {
            if (meaning) titles.set(name, meaning);
        }
        const events = catalog.events.map((event) => {
            const title = titles.get(event.name);
            return title ? { ...event, title } : event;
        });
        const overlapping = pageAddress ? changeItems?.flatMap(change => change.title && change.key !== selected.key
            && change.environments.some(candidate => candidate.environmentId === environmentId && candidate.pageAddress === pageAddress
                && (candidate.test?.state === 'running' || candidate.test?.state === 'lastVisitors')) ? [change.title] : []).join(', ') || null : null;
        return { events, limitChoices: [], groups: [], overlapping, loadTraffic, estimate: estimateTest, sizingUnavailable: testSizingUnavailable };
    }, [selected, reads, kind, placement.status, catalog, pageAddress, changeItems, environmentId, loadTraffic]);
}
