import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createAutomationRunFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { installWorkflowActionHttpBoundary } from '@/dev/testkit/fixtures/workflowActionHttpBoundary';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { storage } from '@/sync/domains/state/storageStore';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

import type { ProjectSinceYouWereHereRow } from './useProjectSinceYouWereHere';
import { useFailureRepeats } from './useFailureRepeats';

vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));

const FAILED_AT = '2026-03-22T18:00:00.000Z';
let boundary: Awaited<ReturnType<typeof installWorkflowActionHttpBoundary>> | undefined;
let previousState = storage.getState();
let previousApplied = getAppliedActiveServerSnapshot();
let previousAvailable = isAppliedActiveServerRuntimeAvailable();
const requests: [string, Record<string, unknown>][] = [];

await initializeRealAppRuntimeForTests();

beforeEach(async () => {
    requests.length = 0;
    previousState = storage.getState();
    previousApplied = getAppliedActiveServerSnapshot();
    previousAvailable = isAppliedActiveServerRuntimeAvailable();
    await (await import('@/sync/domains/server/serverRuntime')).upsertAndActivateServer({ serverUrl: 'http://repeat.test', name: 'Shop' });
    boundary = await installWorkflowActionHttpBoundary({ accountId: () => 'nora', fixtureResponse: async actionId => {
        throw new Error(`Unexpected request: ${actionId}`);
    } });
    const home = boundary.request;
    setRuntimeFetch(async (url, init) => {
        const { pathname } = new URL(String(url));
        const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
        if (pathname.endsWith('/run-now')) {
            requests.push([pathname, {}]);
            return json({ run: createAutomationRunFixture({ id: 'again', automationId: 'stock-list' }) });
        }
        const operation = pathname.endsWith('/workflow-storage') ? JSON.parse(String(init?.body)) : null;
        if (operation?.operation !== 'read_state.set') return home(url, init);
        requests.push([operation.operation, operation]);
        return json({ runId: operation.runId, attentionSeenFailureAt: operation.failedAt });
    });
    await (await import('@/sync/runtime/orchestration/connectionManager')).restoreConnectionToActiveServer(boundary.credentials);
    boundary.prime();
});
afterEach(async () => {
    await standardCleanup();
    (await import('@/sync/domains/scope/activeServerAccountScope')).retireActiveServerAccountScopeLifetime();
    await boundary?.dispose();
    boundary = undefined;
    storage.setState(previousState);
    publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
});

const failure = (id: string, overrides: Parameters<typeof createWorkflowRunSummaryFixture>[0]) => ({
    kind: 'workflow_run', key: `workflow_run:${id}`, runId: id,
    row: { id, updatedAt: 1, summary: createWorkflowRunSummaryFixture({
        id, ownerAccountId: 'nora', state: 'failed', failureUnseen: true, attentionRequired: true, finishedAt: FAILED_AT, ...overrides,
    }) },
} as unknown as ProjectSinceYouWereHereRow);
const stockList = failure('stock-failed', { origin: { kind: 'automation', automationId: 'stock-list' } });

describe('Do it now on what didn’t work', () => {
    it('runs a trigger again in place of its failure, which then counts as seen', async () => {
        const hook = await renderHook(() => useFailureRepeats([stockList], () => {}));
        await act(async () => { hook.getCurrent().repeatOf(stockList)?.onPress?.(); });
        await vi.waitFor(() => expect(hook.getCurrent().repeatOf(stockList)).toEqual({ running: true }));
        expect(hook.getCurrent().rows).toEqual([stockList]);
        await vi.waitFor(() => expect(requests).toEqual([
            ['/v3/automations/stock-list/run-now', {}],
            ['read_state.set', expect.objectContaining({ runId: 'stock-failed', failedAt: FAILED_AT })],
        ]));

        // The new try ends: what it made or what went wrong now has its own row.
        const scope = storage.getState().profileScope;
        await act(async () => { storage.getState().upsertWorkflowRuns([{ id: 'again', updatedAt: 2,
            automation: createAutomationRunFixture({ id: 'again', automationId: 'stock-list', state: 'succeeded', revision: 2, finishedAt: 2 }) }], scope); });
        expect(hook.getCurrent().rows).toEqual([]);
        await hook.unmount();
    });

    it('opens the review of a Workflow somebody started by hand, and offers nothing for another person’s', async () => {
        const mine = failure('letters', { origin: { kind: 'direct', originSessionId: 'letters-session' } });
        const theirs = failure('theirs', { ownerAccountId: 'sam' });
        const opened: string[] = [];
        const hook = await renderHook(() => useFailureRepeats([mine, theirs], route => { opened.push(route); }));
        await act(async () => { hook.getCurrent().repeatOf(mine)?.onPress?.(); });
        expect(opened).toEqual([expect.stringMatching(/letters.*runAgain=1/)]);
        expect(hook.getCurrent().repeatOf(theirs)).toBeUndefined();
        expect(requests).toEqual([]);
        await hook.unmount();
    });
});
