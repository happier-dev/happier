import { describe, expect, it } from 'vitest';
import { createTriageBulkEntrySessionsController, type TriageBulkHostV1, type TriageBulkSessionsRequestV1 } from './bulkEntrySessionsController.js';
import { testkitTriageActionId } from './testkit/entrySessionTestkit.test-support.js';
import { TRIAGE_DEFAULT_ACTIONS_V1 } from '../settings/actions.js';
import { testkitEntryRef } from '../corpus/testkit/observations.test-support.js';

function createDeferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

describe('bulkEntrySessionsController R3-6 concurrency cost contract', () => {
    it('overlaps reference resolution with project registry read and fans out missing review-workspace facts concurrently', async () => {
        const reviewAction = {
            ...TRIAGE_DEFAULT_ACTIONS_V1.find((action) => action.actionId === 'fix')!,
            appliesTo: Object.freeze(['pullRequest'] as const),
            workspaceMode: 'pull_request' as const,
            profileId: 'profile-review-1',
        };
        const sourceInstanceId = '11111111-1111-4111-8111-111111111111';
        const entries = [1, 2, 3].map((n) => {
            const ref = testkitEntryRef({ entryId: String(n) });
            return {
                key: `entry-${n}`,
                entryRef: ref,
                workflowSubject: 'pullRequest' as const,
                display: { scopeLabel: 'example/repository', locator: { v: 1 } },
                sourceInstance: { source: ref.source, sourceInstanceId },
                presentation: { label: `PR #${n}` },
            };
        });

        const profileGate = createDeferred<unknown>();
        const projectsGate = createDeferred<unknown>();
        let profileStarted = false;
        let projectsStarted = false;
        let overlappedRefAndRegistry = false;

        let inFlightReobserve = 0;
        let maxConcurrentReobserve = 0;
        const reobserveGates = new Map<string, ReturnType<typeof createDeferred<unknown>>>();

        const executeAction = async (ref: unknown, input: unknown) => {
            const actionId = testkitTriageActionId(ref);
            if (actionId === 'sessions.spawn.profiles.list') {
                profileStarted = true;
                if (projectsStarted) overlappedRefAndRegistry = true;
                return await profileGate.promise;
            }
            if (actionId === 'projects.list') {
                projectsStarted = true;
                if (profileStarted) overlappedRefAndRegistry = true;
                return await projectsGate.promise;
            }
            if (actionId === 'entries/reobserve-v1') {
                const entryId = (input as { entryRef: { entryId: string } }).entryRef.entryId;
                inFlightReobserve += 1;
                maxConcurrentReobserve = Math.max(maxConcurrentReobserve, inFlightReobserve);
                const gate = createDeferred<unknown>();
                reobserveGates.set(entryId, gate);
                if (reobserveGates.size === entries.length) {
                    for (const g of reobserveGates.values()) g.resolve({ kind: 'notObserved', reason: 'unavailable' });
                }
                try {
                    return await gate.promise;
                } finally {
                    inFlightReobserve -= 1;
                }
            }
            if (actionId === 'entries/read-detail-v1') {
                return { kind: 'unavailable', reason: 'notFound' };
            }
            if (actionId === 'sessions/start-entry-v1') {
                return { kind: 'started', sessionId: 'sess-1' };
            }
            throw new Error(`Unexpected action: ${actionId}`);
        };

        const host: TriageBulkHostV1 = {
            executeAction: executeAction as TriageBulkHostV1['executeAction'],
            context: async () => ({
                accountScope: { serverId: 'server-a', accountId: 'acct-a' },
                targetedContributions: [],
            }) as Awaited<ReturnType<TriageBulkHostV1['context']>>,
        };

        const owner = createTriageBulkEntrySessionsController(host);
        try {
            const request: TriageBulkSessionsRequestV1 = {
                action: reviewAction,
                destination: 'oneSessionPerEntry',
                entries,
                unavailableKeys: [],
                settlementForEntries: () => ({
                    executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.example.agent', localId: 'example' } },
                    directory: { kind: 'path', path: '/workspaces/example' },
                }),
            };
            owner.getSnapshot().run(request);

            await Promise.resolve();
            await Promise.resolve();

            profileGate.resolve({
                items: [{
                    id: 'profile-review-1',
                    name: 'Review',
                    preferences: {},
                }],
                truncated: false,
            });
            projectsGate.resolve({ items: [], truncated: false });

            for (let i = 0; i < 20; i += 1) {
                await new Promise((r) => setTimeout(r, 5));
                for (const [id, gate] of reobserveGates) {
                    gate.resolve({ kind: 'notObserved', reason: 'unavailable' });
                    reobserveGates.delete(id);
                }
                if (owner.getSnapshot().phase.kind !== 'resolving') break;
            }
            await owner.waitForSettled();

            expect(profileStarted).toBe(true);
            expect(projectsStarted).toBe(true);
            expect(overlappedRefAndRegistry).toBe(true);
            expect(maxConcurrentReobserve).toBe(entries.length);
        } finally {
            owner.dispose();
        }
    });

    it('overlaps action.operations.list and host.context() inside cancel()', async () => {
        const startGate = createDeferred<unknown>();
        const startEntered = createDeferred<void>();
        const listGate = createDeferred<{ items: { operationId: string; scope: { machineId: string } }[] }>();
        const contextGate = createDeferred<{ accountScope: { serverId: string } }>();
        let listStarted = false;
        let contextStarted = false;
        let overlappedCancelReads = false;

        const executeAction = async (ref: unknown, _input: unknown, options?: { requestId?: string }) => {
            const actionId = testkitTriageActionId(ref);
            if (actionId === 'projects.list') return { items: [], truncated: false };
            if (actionId === 'sessions/start-entry-v1') {
                expect(options?.requestId).toBeTruthy();
                startEntered.resolve();
                return await startGate.promise;
            }
            if (actionId === 'action.operations.list') {
                listStarted = true;
                if (contextStarted) overlappedCancelReads = true;
                return await listGate.promise;
            }
            if (actionId === 'action.operations.cancel') {
                return { kind: 'requested' };
            }
            throw new Error(`Unexpected action: ${actionId}`);
        };
        const context = async () => {
            contextStarted = true;
            if (listStarted) overlappedCancelReads = true;
            return await contextGate.promise;
        };

        const owner = createTriageBulkEntrySessionsController({
            executeAction,
            context,
        } as unknown as TriageBulkHostV1);
        const ref = testkitEntryRef();
        const request: TriageBulkSessionsRequestV1 = {
            action: TRIAGE_DEFAULT_ACTIONS_V1.find((action) => action.actionId === 'fix')!,
            destination: 'oneSessionPerEntry',
            entries: [{
                key: 'entry-one',
                entryRef: ref,
                workflowSubject: 'issue',
                display: { scopeLabel: 'example/repository', locator: { v: 1 } },
                sourceInstance: { source: ref.source, sourceInstanceId: '11111111-1111-4111-8111-111111111111' },
                presentation: { label: 'One issue' },
            }],
            unavailableKeys: [],
            settlementForEntries: () => ({
                executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.example.agent', localId: 'example' } },
                directory: { kind: 'path', path: '/workspaces/example' },
            }),
        };
        try {
            owner.getSnapshot().run(request);
            await startEntered.promise;
            const cancelPromise = owner.getSnapshot().cancel();
            await Promise.resolve();
            await Promise.resolve();
            listGate.resolve({ items: [{ operationId: 'op-1', scope: { machineId: 'machine-a' } }] });
            contextGate.resolve({ accountScope: { serverId: 'server-a' } });
            await cancelPromise;
            startGate.resolve({ kind: 'started', sessionId: 'sess-1' });
            await owner.waitForSettled();

            expect(listStarted).toBe(true);
            expect(contextStarted).toBe(true);
            expect(overlappedCancelReads).toBe(true);
        } finally {
            owner.dispose();
        }
    });
});
