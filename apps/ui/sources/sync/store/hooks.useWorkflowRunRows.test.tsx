import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Genuine third-party render boundary; these storage tests never render Markdown.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: (text: string) => [{ text, reveal: false }],
}));

import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createWorkflowDefinitionFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { supportsWorkflowAnotherRoundV1 } from '@happier-dev/protocol/workflows';
import { WorkflowRunGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import {
    captureActiveServerAccountScopeLifetime,
    retireActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import { readWorkflowRunReadDemand } from '@/sync/domains/workflows/workflowRunReadDemand';
import {
    getAppliedActiveServerSnapshot,
    isAppliedActiveServerRuntimeAvailable,
    publishAppliedActiveServerSnapshot,
} from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import * as workflowRuns from '@/sync/store/domains/workflowRuns';
import { workflowRunRowFromSummary } from '@/sync/store/domains/workflowRuns';
import { useWorkflowRun, useWorkflowRunRows } from '@/sync/store/hooks';
import { publishOpenedWorkflowRunDetail } from '@/sync/engine/workflows/refreshWorkflowRun';

/**
 * The ordered window reader for the one Account-scoped Run row owner.
 *
 * Every Run this Account has ever read shares one map, so a surface that
 * subscribes to the map rerenders for every exact refresh of every other Run —
 * including the ones a Run screen is settling controls on. This reader
 * subscribes to the rows of its own window, which is what keeps an unrelated
 * refresh out of a mounted collection or Session section while a referenced row
 * still updates immediately.
 */

afterEach(async () => {
    await standardCleanup();
});

function seedRuns(): void {
    act(() => {
        storage.getState().upsertWorkflowRuns([
            workflowRunRowFromSummary(
                createWorkflowRunSummaryFixture({ id: 'run-a', state: 'running', revision: 1 }),
                { kind: 'available', value: { title: 'Nightly release' } },
            ),
            workflowRunRowFromSummary(
                createWorkflowRunSummaryFixture({ id: 'run-b', state: 'running', revision: 1 }),
            ),
        ]);
    });
}

describe('useWorkflowRunRows', () => {
    it('does zero exact Run reads for an unrelated Run and updates its own Run', async () => {
        const previous = storage.getState();
        try {
            seedRuns();
            const reads = vi.spyOn(workflowRuns, 'workflowRunStoreKey');
            let renders = 0;
            const hook = await renderHook(() => { renders++; return useWorkflowRun('run-a'); });
            const before = renders;
            reads.mockClear();
            await act(async () => storage.setState(state => ({ workflowRunsById: { ...state.workflowRunsById, unrelated: Object.values(state.workflowRunsById)[0]! } })));
            expect(reads).toHaveBeenCalledTimes(0);
            expect(renders).toBe(before);
            await act(async () => storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(
                createWorkflowRunSummaryFixture({ id: 'run-a', state: 'succeeded', revision: 2 }),
            )]));
            expect(hook.getCurrent()?.summary?.state).toBe('succeeded');
            expect(renders).toBe(before + 1);
            await hook.unmount();
        } finally { vi.restoreAllMocks(); storage.setState(previous); }
    });
    it('detaches an inactive exact Run reader and resumes with current facts when demanded', async () => {
        const previousState = storage.getState();
        try {
            seedRuns();
            let renders = 0;
            const hook = await renderHook((props: { enabled: boolean }) => {
                renders += 1;
                return useWorkflowRun('run-a', { enabled: props.enabled });
            }, { initialProps: { enabled: false } });
            expect(hook.getCurrent()).toBeNull();

            await hook.rerender({ enabled: true });
            expect(hook.getCurrent()?.summary?.state).toBe('running');
            await hook.rerender({ enabled: false });
            const rendersWhileInactive = renders;
            act(() => {
                storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(
                    createWorkflowRunSummaryFixture({ id: 'run-a', state: 'succeeded', revision: 2 }),
                )]);
            });
            expect(renders).toBe(rendersWhileInactive);
            await hook.rerender({ enabled: true });
            expect(hook.getCurrent()?.summary?.state).toBe('succeeded');
            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });

    it('does no window projection on unrelated writes and renders once for one changed row', async () => {
        const previousState = storage.getState();
        const projectRuns = vi.spyOn(workflowRuns, 'resolveWorkflowRunRows');
        try {
            seedRuns();
            let renders = 0;
            const runIds = ['run-a', 'run-b'];
            const hook = await renderHook(() => {
                renders += 1;
                return useWorkflowRunRows(runIds);
            });
            expect(hook.getCurrent().map((row) => row.id)).toEqual(runIds);
            const unchangedRow = hook.getCurrent()[1];
            const rendersAfterMount = renders;
            expect(projectRuns).toHaveBeenCalled();
            projectRuns.mockClear();

            act(() => {
                storage.setState({ socketLastError: 'unrelated socket change' });
            });
            expect(projectRuns).not.toHaveBeenCalled();

            act(() => {
                storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(
                    createWorkflowRunSummaryFixture({ id: 'run-c', state: 'succeeded', revision: 2 }),
                )]);
            });

            expect(projectRuns).not.toHaveBeenCalled();
            expect(renders).toBe(rendersAfterMount);
            expect(hook.getCurrent().map((row) => row.id)).toEqual(runIds);

            act(() => {
                storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(
                    createWorkflowRunSummaryFixture({ id: 'run-a', state: 'succeeded', revision: 2 }),
                    { kind: 'available', value: { title: 'Nightly release (renamed)' } },
                )]);
            });

            expect(renders).toBe(rendersAfterMount + 1);
            expect(hook.getCurrent()[1]).toBe(unchangedRow);
            const [row] = hook.getCurrent();
            expect(row?.summary?.state).toBe('succeeded');
            expect(row?.metadata).toEqual({
                kind: 'available',
                value: { title: 'Nightly release (renamed)' },
            });

            await hook.unmount();
        } finally {
            projectRuns.mockRestore();
            storage.setState(previousState);
        }
    });

    it('does no collection work on detail-only arrivals and publishes new list facts', async () => {
        const previous = storage.getState();
        const projectRuns = vi.spyOn(workflowRuns, 'resolveWorkflowRunRows');
        try {
            const run = createWorkflowRunSummaryFixture({
                id: 'run-reopen', origin: { kind: 'direct' }, state: 'succeeded',
                finishedAt: '2026-09-08T10:00:00.000Z',
            });
            const definition = createWorkflowDefinitionFixture();
            const metadata = { title: 'Release review' };
            const callerAccess = { canEdit: true };
            const detail = WorkflowRunGetResultV1Schema.parse({
                run, callerAccess, definition, authoredDefinition: definition, checkpoint: null,
                acceptedContext: {
                    startedBy: 'user', source: { kind: 'inline' }, metadata, inputs: {}, machineId: run.machineId,
                    executionTarget: { kind: 'session' }, materializedLeaves: [], frozenChildren: {},
                    workspaceTarget: { project: { machineId: run.machineId, directory: '/repo', checkoutRootPath: '/repo' } },
                    origin: { kind: 'direct' },
                },
            });
            await act(async () => storage.getState().upsertWorkflowRuns([
                workflowRunRowFromSummary(
                    run,
                    { kind: 'available', value: metadata },
                    supportsWorkflowAnotherRoundV1(definition),
                    callerAccess,
                ),
            ], null));

            const newlyOpened = createWorkflowRunSummaryFixture({ id: 'run-newly-opened', origin: { kind: 'direct' } });
            await act(async () => storage.getState().upsertWorkflowRuns([
                workflowRunRowFromSummary(newlyOpened),
            ], null));
            const runIds = [run.id, newlyOpened.id];
            let collectionRenders = 0;
            const collection = await renderHook(() => {
                collectionRenders += 1;
                return useWorkflowRunRows(runIds, null);
            });
            const exact = await renderHook(() => useWorkflowRun(run.id, { scope: null }));
            expect(exact.getCurrent()?.detail).toBeUndefined();
            expect(collection.getCurrent().map(row => row.id)).toEqual(runIds);
            expect(collection.getCurrent()[1]?.metadata).toBeNull();
            expect(projectRuns).toHaveBeenCalled();
            projectRuns.mockClear();
            const rendersBeforeOpen = collectionRenders;

            await act(async () => publishOpenedWorkflowRunDetail(detail, null));
            expect(exact.getCurrent()?.detail?.definition).toEqual(definition);
            await act(async () => publishOpenedWorkflowRunDetail({ ...detail, usage: { inputTokens: 7 } }, null));
            expect(exact.getCurrent()?.detail?.usage).toEqual({ inputTokens: 7 });
            expect({
                projections: projectRuns.mock.calls.length,
                renders: collectionRenders - rendersBeforeOpen,
            }).toEqual({ projections: 0, renders: 0 });

            await act(async () => publishOpenedWorkflowRunDetail(WorkflowRunGetResultV1Schema.parse({
                ...detail,
                run: newlyOpened,
                acceptedContext: { ...detail.acceptedContext, machineId: newlyOpened.machineId },
            }), null));
            const updated = collection.getCurrent()[1];
            expect(updated?.metadata).toEqual({ kind: 'available', value: metadata });
            expect(updated?.callerAccess).toEqual(callerAccess);
            expect(collectionRenders - rendersBeforeOpen).toBe(1);

            await act(async () => storage.getState().upsertWorkflowRuns([
                workflowRunRowFromSummary({ ...run, revision: run.revision + 1 }),
            ], null));
            expect(collection.getCurrent()[0]?.revision).toBe(run.revision + 1);
            expect(collectionRenders - rendersBeforeOpen).toBe(2);
            expect(collection.getCurrent()[1]).toBe(updated);
            expect(exact.getCurrent()?.detail?.usage).toEqual({ inputTokens: 7 });
            await act(async () => storage.getState().removeWorkflowRun(run.id, null));
            expect(exact.getCurrent()).toBeNull();
            await act(async () => storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(run)], null));
            expect(exact.getCurrent()?.detail).toBeUndefined();

            const retainedScope = { serverId: 'other-home', accountId: 'other-account' };
            await act(async () => {
                publishOpenedWorkflowRunDetail(detail, null);
                publishOpenedWorkflowRunDetail({
                    ...detail,
                    run: { ...run, ownerAccountId: retainedScope.accountId },
                    usage: { inputTokens: 11 },
                }, retainedScope);
            });
            const otherRemoved = await renderHook(() => useWorkflowRun(newlyOpened.id, { scope: null }));
            const retained = await renderHook(() => useWorkflowRun(run.id, { scope: retainedScope }));
            expect(exact.getCurrent()?.detail?.definition).toEqual(definition);
            expect(otherRemoved.getCurrent()?.detail?.definition).toEqual(definition);
            const retainedDetail = retained.getCurrent()?.detail;
            expect(retainedDetail?.usage).toEqual({ inputTokens: 11 });

            await act(async () => storage.getState().removeWorkflowRuns([run.id, newlyOpened.id], null));
            expect(exact.getCurrent()).toBeNull();
            expect(otherRemoved.getCurrent()).toBeNull();
            expect(retained.getCurrent()?.detail).toBe(retainedDetail);
            await act(async () => storage.getState().upsertWorkflowRuns([
                workflowRunRowFromSummary(run), workflowRunRowFromSummary(newlyOpened),
            ], null));
            expect(exact.getCurrent()?.detail).toBeUndefined();
            expect(otherRemoved.getCurrent()?.detail).toBeUndefined();
            expect(retained.getCurrent()?.detail).toBe(retainedDetail);
            await retained.unmount();
            await otherRemoved.unmount();
            await exact.unmount();
            await collection.unmount();
        } finally {
            projectRuns.mockRestore();
            storage.setState(previous);
        }
    });

    it('skips a window id with no loaded body rather than rendering a placeholder row', async () => {
        const previousState = storage.getState();
        try {
            seedRuns();
            const hook = await renderHook(() => useWorkflowRunRows(['run-a', 'run-never-read']));

            expect(hook.getCurrent().map((row) => row.id)).toEqual(['run-a']);

            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });

    it('keeps workflow-run read demand false by default and retains it only when retainDemand is opted in', async () => {
        const previousState = storage.getState();
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        const scope = { serverId: 'server-demand', accountId: 'account-demand' };
        try {
            publishAppliedActiveServerSnapshot({
                serverId: scope.serverId,
                serverUrl: 'https://demand.test',
                generation: previousApplied.generation + 1,
            });
            storage.setState({ profileScope: scope });
            const lifetime = captureActiveServerAccountScopeLifetime();
            expect(lifetime?.scope).toEqual(scope);
            expect(readWorkflowRunReadDemand(lifetime)).toBe(false);

            const defaultHook = await renderHook(() => useWorkflowRunRows(['run-a']));
            expect(readWorkflowRunReadDemand(lifetime)).toBe(false);
            await defaultHook.unmount();

            const optInHook = await renderHook(() => useWorkflowRunRows(['run-a'], { retainDemand: true }));
            expect(readWorkflowRunReadDemand(lifetime)).toBe(true);
            await optInHook.unmount();
            expect(readWorkflowRunReadDemand(lifetime)).toBe(false);

            const scopedOptInHook = await renderHook(() => useWorkflowRunRows(['run-a'], scope, { retainDemand: true }));
            expect(readWorkflowRunReadDemand(lifetime)).toBe(true);
            await scopedOptInHook.unmount();
            expect(readWorkflowRunReadDemand(lifetime)).toBe(false);
        } finally {
            retireActiveServerAccountScopeLifetime();
            storage.setState(previousState);
            publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
        }
    });
});
