import * as React from 'react';

import { isDeploymentReadDemandActiveV1, type DeploymentReadDemandV1 } from '@happier-dev/deployments';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '@happier-dev/plugin-sdk/storage';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { readProductPropertyChoices } from '../productAnalytics/productAnalyticsReads';
import { telemetryCaptureFailureCode } from '../telemetryCaptureReads';
import { useDeploymentAudienceChoices } from './useDeploymentVersionPrivateReads';
import { useDeploymentChangesRead } from '../useDeploymentReads';
import type { DeploymentVersionView } from './deploymentVersionViews';
import { deploymentVersionEvents } from './projectDeploymentEvents';
import { estimateTest, testSizingUnavailable } from './testEstimate';
import { TEST_DAY_MS, type TestEventChoice, type TestStartNumbers, type TestStartRead } from './testPlan';
import { loadDeploymentTestTraffic, loadDeploymentTestVisitorChoices } from './testTraffic';
import { isDenied } from './useDeploymentEvents';
import { useDeploymentTestComparisonSource, type DeploymentTestReadingAddress } from './useDeploymentTestReading';

const NO_GROUPS: TestStartNumbers['groups'] = [];

export function useDeploymentTestStartNumbers(lifetime: ServerAccountScopeLifetime | null, address: DeploymentTestReadingAddress,
    version: DeploymentVersionView | null, demand: DeploymentReadDemandV1, pageAddressOverride?: string, suppliedGroups?: TestStartNumbers['groups'] | null): TestStartRead {
    const { environmentId } = address;
    const selected = environmentId && version?.environmentId === environmentId ? version : null;
    const pageAddress = pageAddressOverride ?? selected?.pageAddress;
    const { controller, reads, kind, placement, placementFailure, retryPlacement } = useDeploymentTestComparisonSource(lifetime, address, selected !== null, demand);
    const { snapshot: changes } = useDeploymentChangesRead(kind === 'hosted' && reads ? controller : null, demand);
    const changeItems = changes.failure?.code === 'deployment_access_denied' ? undefined : changes.value?.items;
    const [catalog, setCatalog] = React.useState<Readonly<{ source: typeof reads; events: readonly TestEventChoice[]; failure?: string }> | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    const visible = isDeploymentReadDemandActiveV1(demand);
    const choices = useDeploymentAudienceChoices(suppliedGroups === undefined && selected && visible && kind === 'hosted' ? lifetime : null,
        { environmentId, revision: selected?.revision ?? 0 });
    const groups = (suppliedGroups === undefined && choices.status === 'ready' ? choices.groups : suppliedGroups) ?? NO_GROUPS;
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
                    loadNumericProperties: async (propertySignal: AbortSignal) => {
                        const selection = { now: Date.now(), windowMs: 7 * TEST_DAY_MS,
                            filters: [{ dimension: 'event', operator: 'is', value: name }] } as const;
                        const numeric: string[] = [];
                        let keyOffset: number | null = 0;
                        while (keyOffset !== null) {
                            const keys = await readProductPropertyChoices(reads, selection, null, keyOffset, propertySignal);
                            const checked = await Promise.all(keys.choices.map(async ({ id }) => {
                                const values = await readProductPropertyChoices(reads, selection, id, 0, propertySignal);
                                return values.choices.some(({ selection: picked }) => typeof picked?.value === 'number') ? id : null;
                            }));
                            for (const id of checked) {
                                if (id !== null) numeric.push(id);
                            }
                            keyOffset = keys.nextOffset;
                        }
                        return numeric;
                    },
                })));
                if (!page.hasMore || page.events.length === 0) return events;
                offset += page.events.length;
            }
            return events;
        };
        void loadEvents().then(events => {
            if (!signal.aborted) setCatalog({ source: reads, events });
        }, (error: unknown) => {
            if (!signal.aborted) setCatalog({ source: reads, events: [], failure: telemetryCaptureFailureCode(error) });
        });
        return () => { request.abort(); };
    }, [attempt, kind, reads, selected, visible]);
    const retry = React.useCallback(() => {
        if (!reads) { void retryPlacement(); return; }
        setCatalog(null);
        setAttempt((times) => times + 1);
    }, [reads, retryPlacement]);
    const loadTraffic = React.useCallback<TestStartNumbers['loadTraffic']>(async (goal, signal) => {
        if (!reads || !lifetime?.isCurrent()) return null;
        const traffic = await loadDeploymentTestTraffic((input, requestSignal) => reads.analytics('goalRate', input, requestSignal),
            goal, Date.now(), signal);
        return lifetime.isCurrent() ? traffic : null;
    }, [lifetime, reads]);
    const loadVisitorChoices = React.useCallback<NonNullable<TestStartNumbers['loadVisitorChoices']>>(async (dimension, offset, signal) => {
        if (!reads || !lifetime?.isCurrent()) return null;
        const choices = await loadDeploymentTestVisitorChoices({
            breakdown: (input, abort) => reads.analytics('breakdown', input, abort),
            trend: (input, abort) => reads.analytics('trend', input, abort),
        }, dimension, offset, PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows - 1, Date.now(), signal);
        return lifetime.isCurrent() ? choices : null;
    }, [lifetime, reads]);
    return React.useMemo((): TestStartRead => {
        if (!selected) return { status: 'off' };
        if (kind === 'collector') return { status: 'collector' };
        if (placement.status === 'loading' || placement.status === 'off') return { status: placement.status };
        if (placement.status === 'ready' && catalog?.source !== reads) return { status: 'loading' };
        const failure = placement.status === 'unavailable' ? placementFailure?.code : catalog?.failure;
        if (isDenied(failure)) return { status: 'denied' };
        if (!catalog || failure !== undefined || placement.status === 'unavailable') return { status: 'unavailable', retry };
        const { declarations } = deploymentVersionEvents(changeItems ?? [], environmentId);
        const titles = new Map<string, string>();
        for (const { name, meaning } of [...declarations, ...(selected.pageEvents ?? [])]) {
            if (meaning) titles.set(name, meaning);
        }
        const events = catalog.events.map((event) => {
            const title = titles.get(event.name);
            return title ? { ...event, title } : event;
        });
        const announced = [...titles].map(([name, title]) => ({ name, title, meaning: null, perWeek: 0, conditions: [] }));
        const overlapping = pageAddress ? changeItems?.flatMap(change => change.title && change.key !== selected.key
            && change.environments.some(candidate => candidate.environmentId === environmentId && candidate.pageAddress === pageAddress
                && (candidate.test?.state === 'running' || candidate.test?.state === 'lastVisitors')) ? [change.title] : []).join(', ') || null : null;
        return { status: 'ready', numbers: { events, announced, limitChoices: [], groups, overlapping, loadTraffic, loadVisitorChoices, estimate: estimateTest, sizingUnavailable: testSizingUnavailable } };
    }, [selected, reads, kind, placement.status, placementFailure, retry, catalog, pageAddress, changeItems, environmentId, loadTraffic, loadVisitorChoices, groups]);
}
