import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { createAutomationRunFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { AUTOMATION_V3_RUN_DETAIL_MANAGED_RENTAL_WAKE_HOLD_QUERY, AutomationV3RunDetailSchema, type AutomationV3RunListItem } from '@happier-dev/protocol/automations/automationApiV3';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
installDisconnectedServerSocketBoundary();

const ACCOUNT_ID = 'account-runs';
const DETAIL_PATH = '/v3/automations/auto-1/runs/run-1';
const RUNS_PATH = '/v3/automations/auto-1/runs';
let served: Awaited<ReturnType<typeof serveAccountHomes>> | null = null;

afterEach(async () => {
    standardCleanup();
    await served?.dispose();
    served = null;
});

function runRow(overrides: Partial<AutomationV3RunListItem> = {}) {
    return createAutomationRunFixture({ id: 'run-1', automationId: 'auto-1', state: 'running', revision: 1, updatedAt: 1_000, ...overrides });
}

/** The signed-in Account's Home, answering the Run's detail and its Automation's first page. */
async function serveRun(row: AutomationV3RunListItem, historyFailure = false) {
    const features = createRootLayoutFeaturesResponse({ features: { automations: { enabled: true }, workflows: { enabled: true } } });
    served = await serveAccountHomes({
        homes: [{ key: 'runs', serverUrl: 'https://occurrence-detail.test', accountId: ACCOUNT_ID, accountMode: 'plain', currentAccount: true }],
        route: ({ path, url }) => path === DETAIL_PATH && url.searchParams.get(AUTOMATION_V3_RUN_DETAIL_MANAGED_RENTAL_WAKE_HOLD_QUERY) === '1'
            ? Response.json(AutomationV3RunDetailSchema.parse({ ...row,
            triggerEvidenceEnvelope: null, executionInputEnvelope: null, resultEnvelope: null, errorDetailEnvelope: null,
            legacySummaryCiphertext: null, executionNativeRunId: null, executionNativeCallId: null, executionNativeSidechainId: null, events: [] }))
            : path === RUNS_PATH ? historyFailure ? Response.json({ error: 'unavailable' }, { status: 503 })
                : Response.json({ runs: [row], nextCursor: null })
            : path.startsWith('/v1/features') ? Response.json(features) : undefined,
    });
    const home = served;
    return { serverId: home.homes.runs!.id, reads: (path: string) => home.requests.filter(request => request.path === path).length };
}

/** A live Run update from the Home's socket lands in the Account's Run rows. */
async function applyLiveRun(row: AutomationV3RunListItem) {
    const { storage } = await import('@/sync/domains/state/storage');
    await act(async () => { await storage.getState().setAutomationRuns('auto-1', [row], null); });
}

describe('useWorkflowOccurrenceRunDetail reads', () => {
    it('reads the Run once while its Automation page fills the empty Run row', async () => {
        const { reads } = await serveRun(runRow());
        const { useWorkflowOccurrenceRunDetail } = await import('./useWorkflowOccurrenceRunDetail');
        const hook = await renderHook(() => useWorkflowOccurrenceRunDetail({
            target: { kind: 'occurrence', automationId: 'auto-1', runId: 'run-1' }, serverId: null, active: true,
        }));
        await vi.waitFor(() => {
            expect(hook.getCurrent().loading).toBe(false);
            expect(hook.getCurrent().run?.id).toBe('run-1');
        });
        expect({ page: reads(RUNS_PATH), detail: reads(DETAIL_PATH) }).toEqual({ page: 1, detail: 1 });
        await hook.unmount();
    });

    it('keeps the exact Run usable when its Automation history fails to load', async () => {
        const { reads } = await serveRun(runRow(), true);
        const { useWorkflowOccurrenceRunDetail } = await import('./useWorkflowOccurrenceRunDetail');
        const hook = await renderHook(() => useWorkflowOccurrenceRunDetail({
            target: { kind: 'occurrence', automationId: 'auto-1', runId: 'run-1' }, serverId: null, active: true,
        }));
        await vi.waitFor(() => {
            expect(reads(RUNS_PATH)).toBe(1);
            expect(hook.getCurrent().loading).toBe(false);
            expect(hook.getCurrent().run?.id).toBe('run-1');
            expect(hook.getCurrent().loadFailed).toBe(false);
            expect(hook.getCurrent()).toHaveProperty('historyLoadFailed', true);
        });
        await hook.unmount();
    });

    it('follows live Run updates without reading again or subscribing again', async () => {
        const { serverId, reads } = await serveRun(runRow());
        await applyLiveRun(runRow());
        const invalidation = await import('@/sync/domains/workflows/workflowRunListInvalidation');
        const subscriptions = vi.spyOn(invalidation, 'subscribeVisibleWorkflowRunListInvalidation');
        const { useWorkflowOccurrenceRunDetail } = await import('./useWorkflowOccurrenceRunDetail');
        const hook = await renderHook(() => useWorkflowOccurrenceRunDetail({
            target: { kind: 'occurrence', automationId: 'auto-1', runId: 'run-1' }, serverId, active: true,
        }));
        await vi.waitFor(() => {
            expect(hook.getCurrent().loading).toBe(false);
            expect(hook.getCurrent().currentDetail?.detail.revision).toBe(1);
        });
        expect(reads(DETAIL_PATH)).toBe(1);
        const subscribed = subscriptions.mock.calls.length;
        expect(subscribed).toBeGreaterThan(0);

        for (const revision of [2, 3, 4]) {
            await applyLiveRun(runRow({ state: revision === 4 ? 'succeeded' : 'running', revision, updatedAt: 1_000 + revision * 100 }));
        }

        expect(hook.getCurrent().run).toMatchObject({ revision: 4, state: 'succeeded' });
        expect(reads(DETAIL_PATH)).toBe(1);
        expect(subscriptions).toHaveBeenCalledTimes(subscribed);
        await hook.unmount();
    });
});
