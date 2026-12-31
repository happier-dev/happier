/** @vitest-environment jsdom */
import { act } from 'react';
import { expect, it, vi } from 'vitest';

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
vi.mock('@/sync/domains/workflows/workflowRunListActions', async importActual => ({ ...await importActual<typeof import('@/sync/domains/workflows/workflowRunListActions')>(),
    summarizeWorkflowAutomationRuns: vi.fn() }));
const { getStorage } = await import('@/sync/domains/state/storage');
const { metricCheckByline, metricCheckListRows } = await import('@/components/projects/deployments/metricCheckRows');
const { useMetricCheckLooks } = await import('./useMetricCheckLooks');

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

it('follows the Workflow the Home started for its present crossing, and no earlier one', async () => {
    const { summarizeWorkflowAutomationRuns } = await import('@/sync/domains/workflows/workflowRunListActions');
    const summarize = vi.mocked(summarizeWorkflowAutomationRuns);
    const atHome: MetricCheckRow = { ...metric, looker: 'home', looksInto: { blockId: 'investigate', agentId: null, automationId: 'orders-look' } };
    const day = Date.UTC(2026, 11, 20);
    const told = new Map([['orders', [reading('good', day, 60), reading('told', day + 1000, 41)]]]);
    const answer = (createdAt: number, state: 'dispatch_failed' | 'running') => summarize.mockResolvedValue({ remainingAutomationIds: [], automationSummaries: [{ automationId: 'orders-look' as never,
        lastRun: { id: 'started' as never, state, workflowCustodyState: null, attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false,
            createdAt: new Date(createdAt).toISOString(), startedAt: new Date(createdAt).toISOString() } }] });
    answer(day - 1000, 'dispatch_failed');
    const metrics = [atHome];
    const before = await renderHook(() => useMetricCheckLooks(metrics, told, lifetime, true));
    await vi.waitFor(() => expect(summarize).toHaveBeenCalled());
    await act(async () => {});
    expect(before.getCurrent().size).toBe(0);
    await before.unmount();
    answer(day + 2000, 'dispatch_failed');
    const later: ServerAccountScopeLifetime = { ...lifetime, scope: { ...scope, accountId: 'mia' } };
    const hook = await renderHook(() => useMetricCheckLooks(metrics, told, later, true));
    // The computer never got as far as the Agent, and its Run says why.
    await vi.waitFor(async () => { await act(async () => {}); expect(hook.getCurrent().get('orders')).toMatchObject({ state: 'failed', route: expect.stringMatching(/started.*automationId=orders-look/u) }); });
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
