import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@/dev/testkit';
import { createAutomationRunFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { storage } from '@/sync/domains/state/storage';
import * as activeServerAccountScope from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import * as invalidationModule from '@/sync/domains/workflows/workflowRunListInvalidation';
import { useWorkflowOccurrenceRunDetail } from './useWorkflowOccurrenceRunDetail';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const bindingState = vi.hoisted(() => ({
    binding: null as ServerAccountScopeLifetime | null,
}));

vi.mock('@/sync/domains/scope/useServerCredentialAccountScopes', () => ({
    useServerCredentialAccountScopeBinding: () => ({
        binding: bindingState.binding,
        resolution: bindingState.binding ? { kind: 'ready' as const } : { kind: 'resolving' as const },
    }),
}));

await loadSyncSingletonForTests();
const { sync } = await import('@/sync/sync');

const initialStorage = storage.getState();

function createLifetime(serverId: string, accountId: string): ServerAccountScopeLifetime {
    return {
        scope: { serverId, accountId },
        isCurrent: () => true,
        onRetire: () => ({ dispose: () => {} }),
    };
}

function seedRun(run: ReturnType<typeof createAutomationRunFixture>) {
    const key = workflowRunStoreKey(run.id);
    storage.setState((state) => ({
        ...state,
        workflowRunsById: {
            ...state.workflowRunsById,
            [key]: {
                ...(state.workflowRunsById[key] ?? { runId: run.id }),
                automation: run,
            },
        },
    }));
}

afterEach(() => {
    vi.restoreAllMocks();
    bindingState.binding = null;
    storage.setState(initialStorage, true);
});

describe('useWorkflowOccurrenceRunDetail count contracts (W4-LOCAL-1)', () => {
    it('cold-opens from null to hydrated cachedRun with 1 detail inspection call instead of 2', async () => {
        const lifetime = createLifetime('srv-1', 'acc-1');
        vi.spyOn(activeServerAccountScope, 'captureActiveServerAccountScopeLifetime').mockReturnValue(lifetime);
        storage.setState({ workflowRunsById: {} });

        const baseRun = createAutomationRunFixture({
            id: 'run-1',
            automationId: 'auto-1',
            state: 'running',
            revision: 1,
            updatedAt: 1000,
        });

        const detailSpy = vi.spyOn(sync, 'getAutomationRunDetailInspection').mockResolvedValue({
            detail: baseRun,
            privateContent: null,
        } as Awaited<ReturnType<typeof sync.getAutomationRunDetailInspection>>);

        const fetchRunsSpy = vi.spyOn(sync, 'fetchAutomationRuns').mockImplementation(async () => {
            // Hydrates cachedRun in Zustand (null -> loaded transition).
            seedRun(baseRun);
        });

        const hook = await renderHook(
            ({ active }) => useWorkflowOccurrenceRunDetail({
                target: { kind: 'occurrence', automationId: 'auto-1', runId: 'run-1' },
                serverId: null,
                active,
            }),
            { initialProps: { active: true } },
        );

        await vi.waitFor(() => {
            expect(hook.getCurrent().loading).toBe(false);
            expect(hook.getCurrent().run?.id).toBe('run-1');
        });

        expect(fetchRunsSpy).toHaveBeenCalledTimes(1);
        expect(detailSpy).toHaveBeenCalledTimes(1);

        await hook.unmount();
    });

    it('issues 0 redundant refetches and 0 subscription churn cycles across U live Run updates', async () => {
        const lifetime = createLifetime('srv-1', 'acc-1');
        vi.spyOn(activeServerAccountScope, 'captureActiveServerAccountScopeLifetime').mockReturnValue(lifetime);
        bindingState.binding = lifetime;
        storage.setState({ workflowRunsById: {} });

        const initialRun = createAutomationRunFixture({
            id: 'run-live',
            automationId: 'auto-1',
            state: 'running',
            revision: 1,
            updatedAt: 1000,
        });
        seedRun(initialRun);

        const detailSpy = vi.spyOn(sync, 'getAutomationRunDetailInspection').mockResolvedValue({
            detail: initialRun,
            privateContent: null,
        } as Awaited<ReturnType<typeof sync.getAutomationRunDetailInspection>>);

        const subscribeSpy = vi.spyOn(invalidationModule, 'subscribeVisibleWorkflowRunListInvalidation');

        const hook = await renderHook(() => useWorkflowOccurrenceRunDetail({
            target: { kind: 'occurrence', automationId: 'auto-1', runId: 'run-live' },
            serverId: 'srv-1',
            active: true,
        }));

        await vi.waitFor(() => {
            expect(hook.getCurrent().loading).toBe(false);
            expect(hook.getCurrent().run?.revision).toBe(1);
        });

        expect(detailSpy).toHaveBeenCalledTimes(1);
        expect(subscribeSpy).toHaveBeenCalledTimes(1);

        // Simulate U = 3 live Run socket updates advancing revision in Zustand.
        for (const revision of [2, 3, 4]) {
            await act(async () => {
                seedRun(createAutomationRunFixture({
                    id: 'run-live',
                    automationId: 'auto-1',
                    state: revision === 4 ? 'succeeded' : 'running',
                    revision,
                    updatedAt: 1000 + revision * 100,
                }));
            });
        }

        // Latest live update is still reflected in rendered state (zero feature loss).
        expect(hook.getCurrent().run?.revision).toBe(4);
        expect(hook.getCurrent().run?.state).toBe('succeeded');

        // Zero redundant HTTP refetches and zero subscription tear-down/re-attach cycles.
        expect(detailSpy).toHaveBeenCalledTimes(1);
        expect(subscribeSpy).toHaveBeenCalledTimes(1);

        await hook.unmount();
    });
});
