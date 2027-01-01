import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import './syncEngine';
import type { Socket } from 'socket.io-client';
import { renderHook } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary,
    restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { storage } from '@/sync/domains/state/storageStore';
import { createWorkflowAutomationDetailFixture, createWorkflowAutomationHttpBoundary } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);
let disposeHome: (() => Promise<void>) | undefined;
afterEach(async () => { await disposeHome?.(); disposeHome = undefined; });

describe('First-use Automation catalog', () => {
    it('updates Run rows without refetching definitions on Run socket events', async () => {
        const { createAutomationRunFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { retainAutomationRunHistoryDemand } = await import('@/sync/domains/automations/automationReadDemand');
        const { workflowRunStoreKey } = await import('@/sync/store/domains/workflowRuns');
        const automations = createWorkflowAutomationHttpBoundary();
        for (let index = 0; index < 50; index++) {
            const definition = createWorkflowAutomationDetailFixture({ id: `definition-${index}`, revision: 1 });
            automations.rows.set(definition.id, { ...definition, managedTarget: null });
        }
        let run = createAutomationRunFixture({ automationId: 'definition-0' });
        const olderRun = createAutomationRunFixture({
            id: 'older-run-page-2',
            automationId: 'definition-0',
            createdAt: 1,
            updatedAt: 1,
            dueAt: 1,
        });
        let definitionReads = 0;
        let runReadsForDemanded = 0;
        let runReadsForUndemanded = 0;
        const sockets: Socket[] = [];
        const home = await restoreServerAccountForTest({
            serverUrl: 'https://automation-run-routing.example.test', accountId: 'run-routing',
            configureSocket: socket => { sockets.push(socket); configureConnectedServerSocketBoundary(socket); },
            request: async (input, init) => {
                const url = new URL(String(input));
                const path = url.pathname;
                if (path.startsWith('/v1/features')) return Response.json(createRootLayoutFeaturesResponse());
                if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: 'run-routing' });
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v3/automations' || path === '/v3/automations/details') definitionReads++;
                if (path === '/v3/automations/definition-0/runs') {
                    runReadsForDemanded++;
                    if (url.searchParams.get('cursor') === 'cursor-page-2') {
                        return Response.json({ runs: [olderRun], nextCursor: 'cursor-page-3' });
                    }
                    return Response.json({ runs: [run], nextCursor: 'cursor-page-2' });
                }
                if (path === '/v3/automations/definition-1/runs') {
                    runReadsForUndemanded++;
                    return Response.json({ runs: [], nextCursor: null });
                }
                return await automations.handle(url, init) ?? createEmptyAccountBootstrapHttpResponse(path, init);
            },
        });
        disposeHome = home.dispose;
        const release = retainAutomationRunHistoryDemand(captureActiveServerAccountScopeLifetime(), [run.automationId]);
        try {
            const { sync } = await import('@/sync/sync');
            await sync.ensureAutomationsRead();
            // Seed an extended 2-page Run window so we prove Run socket refreshes preserve it.
            const firstPage = await sync.fetchAutomationRuns(run.automationId);
            expect(firstPage.nextCursor).toBe('cursor-page-2');
            await sync.fetchAutomationRuns(run.automationId, 20, 'cursor-page-2');
            expect(storage.getState().automationRunIdsByAutomationId[run.automationId]).toEqual([run.id, olderRun.id]);
            expect(storage.getState().automationRunNextCursorByAutomationId[run.automationId]).toBe('cursor-page-3');

            const socket = sockets.find(candidate => typeof candidate.auth === 'object'
                && 'clientPurpose' in candidate.auth && candidate.auth.clientPurpose === 'sync');
            if (!socket) throw new Error('Expected connected Account socket');
            const deliver = async (body: object, seq: number) => {
                const update = { id: `run-routing-${seq}`, seq, createdAt: seq, body };
                for (const listener of socket.listenersAny()) await listener('update', update);
                for (const listener of socket.listeners('update')) await listener(update);
            };
            const beforeDefinitionChange = definitionReads;
            await deliver({ t: 'automation-upsert', automationId: run.automationId, version: 2, enabled: true, updatedAt: 2 }, 100);
            await vi.waitFor(() => expect(definitionReads).toBeGreaterThan(beforeDefinitionChange));
            const beforeRuns = definitionReads;
            for (let index = 0; index < 3; index++) {
                run = { ...run, revision: run.revision + 1, updatedAt: index + 10, state: index === 2 ? 'succeeded' : 'running' };
                await deliver({ t: 'automation-run-updated', automationId: run.automationId, runId: run.id,
                    state: run.state, scheduledAt: run.dueAt, updatedAt: run.updatedAt }, 101 + index);
                await vi.waitFor(() => expect(storage.getState().workflowRunsById[workflowRunStoreKey(run.id)]?.automation?.revision).toBe(run.revision));
            }
            expect(definitionReads - beforeRuns).toBe(0);
            // Extended Run window and continuation cursor survive Run-only socket refreshes.
            expect(storage.getState().automationRunIdsByAutomationId[run.automationId]).toEqual([run.id, olderRun.id]);
            expect(storage.getState().automationRunNextCursorByAutomationId[run.automationId]).toBe('cursor-page-3');

            // An undemanded Automation Run event does 0 definition reads and 0 Run reads.
            const beforeUndemandedRuns = runReadsForDemanded;
            await deliver({ t: 'automation-run-updated', automationId: 'definition-1', runId: 'undemanded-run',
                state: 'running', scheduledAt: 1, updatedAt: 20 }, 110);
            await (Reflect.get(sync, 'automationsSync') as { awaitQueue(): Promise<unknown> }).awaitQueue();
            expect(definitionReads - beforeRuns).toBe(0);
            expect(runReadsForUndemanded).toBe(0);
            expect(runReadsForDemanded).toBe(beforeUndemandedRuns);
        } finally { release(); }
    });
    it.each(['missing', 'disabled'] as const)('keeps the catalog closed when Workflow support is %s', async admission => {
        const catalogRequests: string[] = [];
        const home = await restoreServerAccountForTest({
            serverUrl: `https://automation-catalog-${admission}.example.test`, accountId: `catalog-${admission}`,
            configureSocket: configureConnectedServerSocketBoundary,
            request: async (input, init) => {
                const path = new URL(String(input)).pathname;
                if (path.startsWith('/v1/features')) {
                    const response = createRootLayoutFeaturesResponse({ features: { workflows: { enabled: false } } });
                    if (admission !== 'missing') return Response.json(response);
                    const { workflows: _omitted, ...features } = response.features;
                    return Response.json({ ...response, features });
                }
                if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: `catalog-${admission}` });
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path.startsWith('/v3/automations')) catalogRequests.push(path);
                return createEmptyAccountBootstrapHttpResponse(path, init);
            },
        });
        disposeHome = home.dispose;
        const { sync } = await import('@/sync/sync');
        // Settle the real reader, not an empty default store or a guessed delay.
        await sync.ensureAutomationsRead();
        await sync.resumeSync('manual');
        expect(catalogRequests).toEqual([]);
    });

    it.each([2, 20])('reads one catalog page when opening %i Automations', async count => {
        const catalogRequests: string[] = [];
        const automations = createWorkflowAutomationHttpBoundary();
        const definitions = Array.from({ length: count }, (_, index) => createWorkflowAutomationDetailFixture({
            id: `presented-automation-${String(index).padStart(2, '0')}`, revision: 1, triggerId: `schedule-${index}`,
        }));
        for (const [index, definition] of definitions.entries()) {
            automations.rows.set(definition.id, index === 0 ? definition : { ...definition, managedTarget: null });
        }
        const home = await restoreServerAccountForTest({
            serverUrl: 'https://automation-read-once.example.test', accountId: 'read-once',
            configureSocket: configureConnectedServerSocketBoundary,
            request: async (input, init) => {
                const url = new URL(String(input));
                const path = url.pathname;
                if (path.startsWith('/v1/features')) {
                    return Response.json(createRootLayoutFeaturesResponse());
                }
                if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: 'read-once' });
                if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v3/automations' || path === '/v3/automations/query') {
                    catalogRequests.push(`${init?.method ?? 'GET'} ${path}`);
                }
                if (path === '/v3/automations/query') {
                    return Response.json({ automations: [], nextCursor: null });
                }
                const reply = await automations.handle(url, init);
                return reply ?? createEmptyAccountBootstrapHttpResponse(path, init);
            },
        });
        disposeHome = home.dispose;
        const { sync } = await import('@/sync/sync');
        // Drive the authenticated shell's startup and recovery with no mounted
        // Automation catalog consumer, as on a cold Services or Overview page.
        await sync.resumeSync('manual');
        expect(catalogRequests).toEqual([]);

        const { useAutomations } = await import('@/sync/store/hooks');
        // The picker and an explicit widget read can overlap on first use.
        const [picker] = await Promise.all([
            renderHook(() => useAutomations({ read: true })),
            sync.ensureAutomationsRead(),
            sync.ensureAutomationsRead(),
        ]);
        try {
            expect(picker.getCurrent().map(row => row.id)).toEqual(definitions.map(row => row.id));
            expect(picker.getCurrent().map(row => row.triggers.map(trigger => trigger.id)))
                .toEqual(definitions.map(row => row.triggers.map(trigger => trigger.id)));
            await sync.ensureAutomationsRead();
            await vi.dynamicImportSettled();
            expect(catalogRequests).toEqual(['GET /v3/automations']);
        } finally {
            await picker.unmount();
        }
    });
});
