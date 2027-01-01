/** @vitest-environment jsdom */
import { act } from 'react';
import { expect, it, vi } from 'vitest';

import { WorkflowRunIdV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { AutomationIdV1Schema } from '@happier-dev/protocol/automations/automationIdV1';

import { createWorkflowAutomationLastRunSummaryFixture, createWorkflowInvocationIndexFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import type { MetricCheckReading, MetricCheckRow } from './monitoringMetricChecks';

vi.mock('react-native', async () => {
    const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
    const { createRequire } = getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>('node:module');
    return await vi.importActual(createRequire(import.meta.url).resolve('react-native-web'));
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/sync/domains/workflows/workflowRunListActions', async importActual => ({ ...await importActual<typeof import('@/sync/domains/workflows/workflowRunListActions')>(),
    summarizeWorkflowAutomationRuns: vi.fn() }));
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

it('follows the Workflow the Home started for its present crossing, and no earlier one', async () => {
    const { summarizeWorkflowAutomationRuns } = await import('@/sync/domains/workflows/workflowRunListActions');
    const summarize = vi.mocked(summarizeWorkflowAutomationRuns);
    summarize.mockClear();
    const orders = AutomationIdV1Schema.parse('orders-look');
    const invoices = AutomationIdV1Schema.parse('invoices-look');
    const atHome: MetricCheckRow = { ...metric, looker: 'home', looksInto: { blockId: 'investigate', agentId: null, automationId: orders } };
    const other: MetricCheckRow = { ...atHome, key: 'invoices', looksInto: { blockId: 'investigate', agentId: null, automationId: invoices } };
    const day = Date.UTC(2026, 11, 20);
    const told = new Map([
        ['orders', [reading('good', day, 60), reading('told', day + 1000, 41)]],
        ['invoices', [reading('good-invoices', day, 60), reading('told-invoices', day + 3000, 41)]],
    ]);
    const result = (automationId: typeof orders, createdAt: number, runId: string) => {
        const created = new Date(createdAt).toISOString();
        return { automationId, lastRun: createWorkflowAutomationLastRunSummaryFixture({
            id: WorkflowRunIdV1Schema.parse(runId), state: 'dispatch_failed', createdAt: created, startedAt: created,
        }) };
    };
    summarize.mockResolvedValue({ remainingAutomationIds: [], automationSummaries: [
        result(orders, day + 2000, 'orders-report'),
        result(invoices, day + 2500, 'previous-invoices-report'),
    ] });
    const metrics = [atHome, other];
    const hook = await renderHook(() => useMetricCheckLooks(metrics, told, lifetime, true));
    await vi.waitFor(() => expect(hook.getCurrent().get('orders')).toMatchObject({
        state: 'failed', route: expect.stringMatching(/orders-report.*automationId=orders-look/u),
    }));
    expect(hook.getCurrent().has('invoices')).toBe(false);
    expect(summarize).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ automationIds: [orders, invoices] }));
    await hook.unmount();
});

it('follows the experiment the Home started for its crossing by its own Run', async () => {
    const { summarizeWorkflowAutomationRuns } = await import('@/sync/domains/workflows/workflowRunListActions');
    const day = Date.UTC(2026, 11, 20);
    const metrics: readonly MetricCheckRow[] = [{ ...metric, looker: 'home', looksInto: { blockId: 'investigate', agentId: null, automationId: 'orders-improve', improves: true } }];
    const told = new Map([['orders', [reading('good', day, 60), reading('told', day + 1000, 41)]]]);
    const at = new Date(day + 2000).toISOString();
    const follow = async (accountId: string, state: 'running' | 'succeeded' | 'cancelled', attentionRequired: boolean) => {
        vi.mocked(summarizeWorkflowAutomationRuns).mockResolvedValue({ remainingAutomationIds: [], automationSummaries: [{ automationId: 'orders-improve' as never,
            lastRun: { id: 'experiment' as never, state, workflowCustodyState: null, attentionRequired, failureUnseen: false, invocationAttentionRequired: false, createdAt: at, startedAt: at } }] });
        const own: ServerAccountScopeLifetime = { ...lifetime, scope: { ...scope, accountId } };
        const hook = await renderHook(() => useMetricCheckLooks(metrics, told, own, true));
        await vi.waitFor(async () => { await act(async () => {}); expect(hook.getCurrent().get('orders')).toBeDefined(); });
        const look = hook.getCurrent().get('orders');
        await hook.unmount();
        return look;
    };
    expect(await follow('ida', 'running', false)).toMatchObject({ state: 'looking', improves: true, words: 'An Agent is trying to improve it', route: expect.stringContaining('experiment') });
    expect(await follow('jon', 'running', true)).toMatchObject({ state: 'looking', words: expect.stringContaining('needs your answer') });
    expect(await follow('kim', 'succeeded', false)).toMatchObject({ state: 'looked', words: 'An Agent tried to improve it' });
    expect(await follow('lea', 'cancelled', false)).toMatchObject({ state: 'failed', words: expect.stringContaining('stopped') });
});
