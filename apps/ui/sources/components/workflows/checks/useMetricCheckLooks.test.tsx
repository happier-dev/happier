/** @vitest-environment jsdom */
import { act } from 'react';
import { expect, it, vi } from 'vitest';

import { WorkflowRunIdV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { createWorkflowInvocationIndexFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import type { MetricCheckReading, MetricCheckRow } from './monitoringMetricChecks';

vi.mock('react-native', async () => {
    const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
    const { createRequire } = getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>('node:module');
    return await vi.importActual(createRequire(import.meta.url).resolve('react-native-web'));
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const { getStorage } = await import('@/sync/domains/state/storage');
const { metricCheckByline, metricCheckListRows } = await import('@/components/projects/deployments/metricCheckRows');
const { useOpenedMetricCheckLook, useMetricCheckLooks } = await import('./useMetricCheckLooks');

const scope = { serverId: 'home', accountId: 'nora' };
const lifetime: ServerAccountScopeLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };
const metric: MetricCheckRow = { key: 'orders', automationId: 'orders-check', triggerId: 'daily', name: 'Orders', projectId: null, sourceKind: 'workflow_metric',
    destination: { kind: 'workflow_trigger' }, lastValue: { kind: 'unavailable' }, unit: { kind: 'unavailable' }, lastReadingAt: null, state: { kind: 'unavailable' },
    limits: { kind: 'available', value: [{ value: 50, direction: 'below' }] }, canChange: true, setUpBy: null, looksInto: { blockId: 'investigate', agentId: 'claude' },
    trigger: { kind: 'schedule', schedule: { kind: 'once', scheduledAt: 10 } } };
const reading = (runId: string, at: number, value: number): MetricCheckReading => ({ runId, at, value: { kind: 'available', value }, state: value < 50 ? 'crossed' : 'fine' });
const history = new Map([['orders', [reading('good', 1, 60), reading('told', 2, 41), reading('still', 3, 40)]]]);

/** The Run that told keeps its steps: the number, the message, and the Agent that looks into it. */
function keep(lifecycle: 'running' | 'completed' | 'skipped', contentRevision: string) {
    const index = createWorkflowInvocationIndexFixture({ id: 'look', runId: 'told', lifecycle, contentRevision });
    act(() => getStorage().getState().applyWorkflowRunInvocationPage({ scope, runId: 'told', invocations: [index], parentRevision: Number(contentRevision), nextCursor: null, mode: 'delta',
        invocationDetails: [{ index, parentRevision: Number(contentRevision), progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: '0', logicalInvocationRecordId: 'look',
            invocationPath: { blockId: 'investigate', scope: [] } } }] }));
}

it('follows the Agent that looks into the crossing the check told about, and says so on its row', async () => {
    const hook = await renderHook(() => useMetricCheckLooks([metric], history, lifetime, false));
    const byline = () => metricCheckByline(metricCheckListRows(scope, [metric], history, hook.getCurrent())[0]!);
    expect(hook.getCurrent().size).toBe(0);
    keep('running', '1');
    expect(hook.getCurrent().get('orders')).toMatchObject({ state: 'looking', words: 'Claude is looking into it', route: expect.stringMatching(/told.*automationId=orders-check.*invocationId=look/u) });
    expect(byline()).toContain('Claude is looking into it');
    keep('completed', '2');
    expect(byline()).toContain('Claude looked into it');
    // Passed over: there is nothing to follow, so nothing is said.
    keep('skipped', '3');
    expect(hook.getCurrent().size).toBe(0);
    await hook.unmount();
});

it('opens the selected Workflow result even when a step inside it has the same block id', async () => {
    const runId = 'returned';
    // The Home's check names only the Workflow it started, not what that one runs.
    const ownMetric = { ...metric, looksInto: { blockId: 'follow-up', agentId: null } };
    const hook = await renderHook(() => useOpenedMetricCheckLook(ownMetric, null, runId, lifetime, true));
    const nested = createWorkflowInvocationIndexFixture({ id: 'nested', runId, lifecycle: 'completed', contentRevision: '1' });
    const report = createWorkflowInvocationIndexFixture({ id: 'report', runId, lifecycle: 'completed', contentRevision: '1' });
    act(() => getStorage().getState().applyWorkflowRunInvocationPage({ scope, runId, invocations: [nested, report],
        parentRevision: 1, nextCursor: null, mode: 'delta', invocationDetails: [
            { index: nested, parentRevision: 1, progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: '0',
                logicalInvocationRecordId: nested.id, invocationPath: { blockId: 'follow-up', scope: [{ kind: 'workflow', blockId: 'follow-up' }] } } },
            { index: report, parentRevision: 1, progress: { kind: 'happier.workflow-progress.v1', blockKind: 'workflow', attempt: '0',
                logicalInvocationRecordId: report.id, invocationPath: { blockId: 'follow-up', scope: [] }, result: 'Checked' } },
        ] }));
    expect(hook.getCurrent()).toMatchObject({
        state: 'looked', words: 'Your choice is done', own: { returned: 'Checked' }, route: expect.stringMatching(/returned.*automationId=orders-check.*invocationId=report/u),
    });
    await hook.unmount();
});

it('shows an interrupted saved script’s uncertain outcome on the opened check', async () => {
    const runId = 'script-outcome';
    const ownMetric = { ...metric, looksInto: { blockId: 'reply', agentId: null, own: true as const } };
    const hook = await renderHook(() => useOpenedMetricCheckLook(ownMetric, null, runId, lifetime, true));
    try {
        const index = createWorkflowInvocationIndexFixture({ id: 'script', runId, lifecycle: 'outcome_uncertain', contentRevision: '1' });
        act(() => getStorage().getState().applyWorkflowRunInvocationPage({ scope, runId, invocations: [index],
            parentRevision: 1, nextCursor: null, mode: 'delta', invocationDetails: [
                { index, parentRevision: 1, progress: { kind: 'happier.workflow-progress.v1', blockKind: 'action', attempt: '0',
                    logicalInvocationRecordId: index.id, invocationPath: { blockId: 'reply', scope: [] } } },
            ] }));
        expect(hook.getCurrent()).toMatchObject({
            state: 'failed', words: 'Outcome uncertain', route: expect.stringMatching(/script-outcome.*invocationId=script/u),
        });
    } finally { await hook.unmount(); }
});
