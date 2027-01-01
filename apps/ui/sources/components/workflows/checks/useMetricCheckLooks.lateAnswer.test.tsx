import { AutomationIdV1Schema } from '@happier-dev/protocol/automations/automationIdV1';
import { AutomationSourceSelectorIdV1Schema, buildHomeViewCheckReachedOccurrenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { HomeViewCheckLocatorV1Schema } from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { WorkflowRunListRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowRunIdV1Schema, WorkflowRunOriginV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { buildAutomationRunSummaryChangeEntityIdV1 } from '@happier-dev/protocol/changes';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';

import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

import type { MetricCheckReading, MetricCheckRow } from './monitoringMetricChecks';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const account = createProviderSettingsAccountHarness();
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { useMetricCheckLooks } = await import('./useMetricCheckLooks');

afterEach(() => account.reset());

const DAY = Date.UTC(2026, 11, 20);
const HOUR = 3_600_000;
const CROSSING_1 = DAY + 10 * HOUR;
const CROSSING_2 = DAY + 12 * HOUR;
const LATE_START = DAY + 13 * HOUR;

function check(number: number): MetricCheckRow {
    const automationId = AutomationIdV1Schema.parse(`orders-check-${number}`);
    const triggerId = AutomationTriggerIdSchema.parse(`c0aecc53-6cca-4a2d-b103-${String(number).padStart(12, '0')}`);
    const investigationTriggerId = AutomationTriggerIdSchema.parse(`91397ae4-2e96-42f2-a4ef-${String(number).padStart(12, '0')}`);
    const viewId = `view-orders-${number}`;
    return {
        automationId, triggerId, key: automationId, name: `Orders ${number}`, projectId: null,
        sourceKind: 'data_view', looker: 'home', destination: { kind: 'data_view', artifactId: viewId },
        lastValue: { kind: 'available', value: 41 }, unit: { kind: 'unavailable' },
        lastReadingAt: CROSSING_2, state: { kind: 'crossed' },
        trigger: { kind: 'schedule', schedule: { kind: 'once', scheduledAt: CROSSING_1 } },
        limits: { kind: 'available', value: [{ value: 50, direction: 'below' }] }, canChange: true, setUpBy: null,
        looksInto: {
            automationId: `orders-response-${number}`, agentId: null, blockId: 'improve', improves: true,
            homeOccurrence: {
                source: HomeViewCheckLocatorV1Schema.parse({ automationId, triggerId, viewId, viewRevision: 1 }),
                triggerId: investigationTriggerId,
                sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(`19397ae4-2e96-42f2-a4ef-${String(number).padStart(12, '0')}`),
            },
        },
    };
}

function reading(metric: MetricCheckRow, at: number, value: number): MetricCheckReading {
    return { runId: `${metric.key}-${at}`, at, value: { kind: 'available', value },
        state: value < 50 ? 'crossed' : 'fine', ...(value < 50 ? { told: true } : {}) };
}

function occurrence(metric: MetricCheckRow, at: number) {
    const home = metric.looksInto?.homeOccurrence;
    if (!home) throw new Error('Expected a Home companion');
    return buildHomeViewCheckReachedOccurrenceV1({ ...home, at }).occurrenceKey;
}

function run(metric: MetricCheckRow, id: string, crossing: number, createdAt = crossing) {
    const companion = metric.looksInto;
    if (!companion?.automationId || !companion.homeOccurrence) throw new Error('Expected a Home companion');
    const { evidence, occurrenceKey } = buildHomeViewCheckReachedOccurrenceV1({ ...companion.homeOccurrence, at: crossing });
    return createWorkflowRunSummaryFixture({
        id, state: 'succeeded', createdAt: new Date(createdAt).toISOString(),
        origin: WorkflowRunOriginV1Schema.parse({ kind: 'automation', automationId: companion.automationId, cause: {
            kind: 'trigger', triggerId: companion.homeOccurrence.triggerId, triggerRevision: 1,
            triggerKind: 'pluginEvent', occurredAt: crossing, occurrenceKey,
            evidence: { eventRef: evidence.eventRef, sourceSelectorId: evidence.sourceSelectorId },
        } }),
    });
}

const cases = [
    { name: 'keeps C2’s finished answer after C1 starts late', current: true, late: true, checks: 2 },
    { name: 'shows no answer at C2 when only C1 started late', current: false, late: true, checks: 2 },
    { name: 'shows C2’s finished answer with two checks in one request', current: true, late: false, checks: 2 },
    { name: 'shows C2’s finished answer with twenty checks in one request', current: true, late: false, checks: 20 },
    { name: 'follows C2 as its Run appears and finishes without reloading', current: false, late: false, checks: 2, live: true },
];

it.each(cases)('$name', async ({ current, late, checks, live }) => {
    const metrics = Array.from({ length: checks }, (_, index) => check(index + 1));
    const first = metrics[0]!;
    const history = new Map(metrics.map(metric => [metric.key, [
        reading(metric, CROSSING_1 - HOUR, 60), reading(metric, CROSSING_1, 41),
        reading(metric, CROSSING_1 + HOUR, 60),
        { ...reading(metric, CROSSING_2 + HOUR / 2, 41), period: { from: CROSSING_2 - HOUR, to: CROSSING_2 } },
    ]]));
    const c2 = run(first, 'response-c2', CROSSING_2);
    const c1 = run(first, 'response-c1-started-late', CROSSING_1, LATE_START);
    const otherRuns = metrics.slice(1).map(metric => run(metric, `${metric.looksInto?.automationId}-c2`, CROSSING_2));
    let available = [...otherRuns, ...(current ? [c2] : []), ...(late ? [c1] : [])];
    const reads: unknown[] = [];
    const features = createRootLayoutFeaturesResponse();
    tryWriteServerEnabledBitInPlace(features, 'workflows', true);
    tryWriteServerEnabledBitInPlace(features, 'automations', true);
    await account.restore({ currentAccount: true, features, httpAnswers: {
        [`POST ${WORKFLOW_RUN_STORAGE_HTTP_PATH}`]: { select: input => {
            if (input && typeof input === 'object' && 'operation' in input && 'request' in input) {
                if (input.operation === 'list') {
                    reads.push(input.request);
                    const { occurrences = [] } = WorkflowRunListRequestV1Schema.parse(input.request);
                    return { body: { projection: 'membership', runs: available.filter(({ origin }) => origin.kind === 'automation'
                        && origin.cause?.kind === 'trigger' && occurrences.some(pair => pair.automationId === origin.automationId
                            && origin.cause?.kind === 'trigger' && origin.cause.occurrenceKey === pair.occurrenceKey)) } };
                }

            }
            return { status: 404, body: { error: 'route_not_found' } };
        } },
    } });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the Monitoring Account to be active');
    const hook = await renderHook(() => useMetricCheckLooks(metrics, history, lifetime, true));
    try {
        await waitForHomeGovernance(() => expect(hook.getCurrent().get('orders-check-2')?.route)
            .toContain('orders-response-2-c2'));
        const shown = () => hook.getCurrent().get(first.key);
        if (current) expect(shown()?.route).toContain('/response-c2');
        else expect(shown()).toBeUndefined();
        if (live) {
            const push = async (runUpdate: typeof c2) => {
                available = [...otherRuns, runUpdate];
                await act(async () => publishHomeAccountChange(lifetime.scope.serverId,
                    [buildAutomationRunSummaryChangeEntityIdV1(first.looksInto!.automationId!, c2.id)], {
                        changeKinds: ['automation'], source: 'socket',
                    }));
            };
            await push({ ...c2, state: 'running' });
            await waitForHomeGovernance(() => expect(shown()).toMatchObject({ state: 'looking', route: expect.stringContaining('/response-c2') }));
            await push({ ...c2, state: 'running', attentionRequired: true });
            await waitForHomeGovernance(() => expect(shown()?.words).toContain('needs your answer'));
            await push(c2);
            await waitForHomeGovernance(() => expect(shown()?.state).toBe('looked'));
            await push({ ...c2, state: 'cancelled' });
            await waitForHomeGovernance(() => expect(shown()?.state).toBe('failed'));
        }
        const batch = { projection: 'membership', occurrences: metrics.map(metric => ({
            automationId: metric.looksInto?.automationId, occurrenceKey: occurrence(metric, CROSSING_2),
        })) };
        expect(reads).toEqual(live ? [batch, batch, batch, batch, batch] : [batch]);
    } finally {
        await hook.unmount();
    }
}, 60_000);
