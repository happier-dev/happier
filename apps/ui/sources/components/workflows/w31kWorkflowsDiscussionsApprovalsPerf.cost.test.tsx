import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const subTelemetry = vi.hoisted(() => ({
    generation: 0,
    wakes: 0,
    subscribedPaths: [] as Array<readonly (readonly PropertyKey[])[]>,
    reset() {
        this.generation += 1;
        this.wakes = 0;
        this.subscribedPaths = [];
    },
}));

vi.mock('@/sync/domains/state/storageSubscriptions', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/state/storageSubscriptions')>();
    return {
        ...actual,
        subscribeStoragePaths(paths: readonly (readonly PropertyKey[])[], listener: (event: never) => void) {
            const gen = subTelemetry.generation;
            subTelemetry.subscribedPaths.push(paths);
            return actual.subscribeStoragePaths(paths, (event) => {
                if (gen === subTelemetry.generation) subTelemetry.wakes += 1;
                listener(event as never);
            });
        },
    };
});

import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit';
import { type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import {
    discussionWorkflowRunListFilterId,
    workflowRunListWindowStoreKey,
    workflowRunStoreKey,
} from '@/sync/store/domains/workflowRuns';

import { useWorkflowStepOccurrences } from './editor/useWorkflowTestRunPresentation';
import {
    useWorkflowInlineInvocationRetry,
    useWorkflowInlineRunInvocations,
} from './run/useWorkflowInlineRunControls';
import { useDiscussionManagedWorkflowRuns } from '@/components/discussions/useDiscussionManagedWorkflowRuns';
import { useDiscussionParticipantProfiles } from '@/components/discussions/useDiscussionParticipantProfiles';
import { useApprovalSessionReading } from '@/components/approvals/useApprovalSessionReading';
import { listWorkflowFlowNotTakenNodeIds, projectWorkflowFlow, type WorkflowFlowNodeRunState } from './flow/workflowFlowProjection';

beforeEach(() => {
    subTelemetry.reset();
});

afterEach(standardCleanup);

const AGENT_TARGET = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };

function makeScopeLifetime(serverId: string, accountId: string): ServerAccountScopeLifetime {
    return {
        scope: { serverId, accountId },
        isCurrent: () => true,
        onRetire: () => ({ dispose: () => {} }),
    };
}

describe('W31-K UI Workflows, Discussions & Approvals Subscription & Projection Cost Contracts', () => {
    it('scopes useWorkflowStepOccurrences so unrelated workflow run ticks trigger 0 subscriber wakes', async () => {
        const lifetime = makeScopeLifetime('srv-w31k', 'acct-w31k');
        const definition: WorkflowDefinitionV1 = {
            version: 1,
            inputs: [],
            defaults: { agentTarget: AGENT_TARGET },
            blocks: [{ kind: 'step', id: 'step-a', document: { text: 'Run', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
        };
        const runAKey = workflowRunStoreKey('run-a', lifetime.scope);
        const runBKey = workflowRunStoreKey('run-b', lifetime.scope);

        const hook = await renderHook(() => useWorkflowStepOccurrences({
            runId: 'run-a',
            definition,
            blockId: 'step-a',
            lifetime,
        }));

        // Verify exact scoped path subscription on runAKey.
        expect(subTelemetry.subscribedPaths.some(paths =>
            paths.some(path => path.length === 3 && path[1] === 'workflowRunInvocationsByRunId' && path[2] === runAKey),
        )).toBe(true);

        subTelemetry.wakes = 0;
        for (let i = 0; i < 15; i += 1) {
            act(() => {
                storage.setState((state) => ({
                    workflowRunInvocationsByRunId: {
                        ...state.workflowRunInvocationsByRunId,
                        [runBKey]: {
                            history: { loaded: true, invocationIds: [`inv-${i}`], nextCursor: null, parentRevision: i + 1 },
                            factsById: {},
                        } as never,
                    },
                }));
            });
        }

        // Unrelated run-b ticks must produce 0 wakes on run-a's subscriber!
        expect(subTelemetry.wakes).toBe(0);
        await hook.unmount();
    });

    it('scopes useWorkflowInlineRunInvocations and useWorkflowInlineInvocationRetry to their exact run keys (0 wakes on unrelated run ticks)', async () => {
        const lifetime = makeScopeLifetime('srv-w31k-inline', 'acct-w31k-inline');
        const runAKey = workflowRunStoreKey('inline-run-a', lifetime.scope);
        const runBKey = workflowRunStoreKey('inline-run-b', lifetime.scope);
        const fakeRun = {
            id: 'inline-run-a',
            revision: 1,
            state: 'running',
            machineId: 'm1',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            origin: { kind: 'direct' },
            availability: { inspectExecution: false },
        } as never;
        const unavailable = { kind: 'unavailable', reason: 'not_retryable' } as const;
        const fakeInvocation = {
            parentRevision: 1,
            index: { id: 'inv-1', lifecycle: 'failed', contentRevision: 1, sequence: '1', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
            progress: { blockKind: 'step', invocationPath: { blockId: 's1', scope: [] } },
            recoveryAvailability: {
                retry: unavailable,
                continueSameConversation: unavailable,
                continueFreshAgent: unavailable,
                restoreWorkspace: unavailable,
                reattach: unavailable,
            },
        } as never;

        const hook = await renderHook(() => {
            const invs = useWorkflowInlineRunInvocations({ runIds: ['inline-run-a'], accountLifetime: lifetime, enabled: false });
            const retry = useWorkflowInlineInvocationRetry({ run: fakeRun, invocation: fakeInvocation, accountLifetime: lifetime, canEdit: false });
            return { invs, retry };
        });

        expect(subTelemetry.subscribedPaths.filter(paths =>
            paths.some(path => path.length === 3 && path[1] === 'workflowRunInvocationsByRunId' && path[2] === runAKey),
        ).length).toBeGreaterThanOrEqual(3);

        subTelemetry.wakes = 0;
        for (let i = 0; i < 15; i += 1) {
            act(() => {
                storage.setState((state) => ({
                    workflowRunInvocationsByRunId: {
                        ...state.workflowRunInvocationsByRunId,
                        [runBKey]: {
                            history: { loaded: true, invocationIds: [`other-${i}`], nextCursor: null, parentRevision: i + 1 },
                            factsById: {},
                        } as never,
                    },
                }));
            });
        }

        expect(subTelemetry.wakes).toBe(0);
        await hook.unmount();
    });

    it('scopes useDiscussionManagedWorkflowRuns and useDiscussionParticipantProfiles so unrelated windows and users trigger 0 subscriber wakes', async () => {
        const lifetime = makeScopeLifetime('srv-w31k-disc', 'acct-w31k-disc');
        const discussion = { serverId: 'srv-w31k-disc', discussionId: 'disc-a' };
        const windowAKey = workflowRunListWindowStoreKey(discussionWorkflowRunListFilterId('disc-a'), lifetime.scope);
        const windowBKey = workflowRunListWindowStoreKey(discussionWorkflowRunListFilterId('disc-b'), lifetime.scope);

        act(() => {
            storage.setState({ profileScope: lifetime.scope } as never);
        });
        subTelemetry.reset();

        const hook = await renderHook(() => {
            const runs = useDiscussionManagedWorkflowRuns({ discussion, accountLifetime: lifetime, enabled: false, demanded: false });
            const profiles = useDiscussionParticipantProfiles({
                scope: lifetime.scope,
                roster: null,
                accountIds: ['user-a'],
                enabled: false,
                accountLifetime: lifetime,
            });
            return { runs, profiles };
        });

        expect(subTelemetry.subscribedPaths.some(paths =>
            paths.some(path => path.length === 3 && path[1] === 'workflowRunListWindows' && path[2] === windowAKey),
        )).toBe(true);
        expect(subTelemetry.subscribedPaths.some(paths =>
            paths.some(path => path.length === 3 && path[1] === 'users' && path[2] === 'user-a'),
        )).toBe(true);

        subTelemetry.wakes = 0;
        for (let i = 0; i < 15; i += 1) {
            act(() => {
                storage.setState((state) => ({
                    workflowRunListWindows: {
                        ...state.workflowRunListWindows,
                        [windowBKey]: { runIds: [`r-${i}`], nextCursor: null, status: 'loaded', knownAt: i } as never,
                    },
                    users: {
                        ...state.users,
                        [`unrelated-user-${i}`]: { id: `unrelated-user-${i}`, firstName: 'Other' } as never,
                    },
                }));
            });
        }

        expect(subTelemetry.wakes).toBe(0);
        await hook.unmount();
    });

    it('scopes useApprovalSessionReading homeObservation to the target serverId so other Homes trigger 0 subscriber wakes', async () => {
        const hook = await renderHook(() => useApprovalSessionReading('srv-target', 'sess-1'));

        expect(subTelemetry.subscribedPaths.some(paths =>
            paths.some(path => path.length === 3 && path[1] === 'concurrentSessionListCacheByServerId' && path[2] === 'srv-target'),
        )).toBe(true);

        subTelemetry.wakes = 0;
        for (let i = 0; i < 15; i += 1) {
            act(() => {
                storage.setState((state) => ({
                    concurrentSessionListCacheByServerId: {
                        ...state.concurrentSessionListCacheByServerId,
                        'srv-other': { listObservation: { phase: 'refreshing', lastSuccessAt: i } } as never,
                    },
                }));
            });
        }

        expect(subTelemetry.wakes).toBe(0);
        await hook.unmount();
    });

    it('computes listWorkflowFlowNotTakenNodeIds in O(N) instead of O(N²) on deeply nested If workflows', () => {
        const depth = 35;
        let currentBlocks: WorkflowDefinitionV1['blocks'] = [
            { kind: 'step', id: 'leaf_step', document: { text: 'Leaf', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
        ];
        for (let d = depth - 1; d >= 0; d -= 1) {
            currentBlocks = [
                {
                    kind: 'if',
                    id: `if_${d}`,
                    when: { kind: 'exists', value: { kind: 'literal', value: true } },
                    then: currentBlocks,
                    otherwise: [
                        { kind: 'step', id: `else_step_${d}`, document: { text: `Else ${d}`, references: [], attachments: [] }, input: [], result: { kind: 'text' } },
                    ],
                },
            ];
        }
        const def: WorkflowDefinitionV1 = {
            version: 1,
            inputs: [],
            defaults: { agentTarget: AGENT_TARGET },
            blocks: currentBlocks,
        };
        const projection = projectWorkflowFlow(def, {}, {}, { presentation: 'run' });
        let nodesByIdGets = 0;
        const origGet = projection.nodesById.get.bind(projection.nodesById);
        const trackedProjection = {
            ...projection,
            nodesById: {
                ...projection.nodesById,
                get(id: string) {
                    nodesByIdGets += 1;
                    return origGet(id);
                },
            },
        };
        const runStates = new Map<string, readonly WorkflowFlowNodeRunState[]>([
            ['leaf_step', [{ nodeId: 'leaf_step', invocationId: 'inv-leaf', lifecycle: 'completed' }]],
        ]);

        const notTaken = listWorkflowFlowNotTakenNodeIds(trackedProjection as never, runStates, { runSucceeded: true });
        expect(notTaken.has('leaf_step')).toBe(false);
        for (let d = 0; d < depth; d += 1) {
            expect(notTaken.has(`else_step_${d}`)).toBe(true);
        }
        // O(N) memoized traversal: <= 6 * N lookups (unmemoized O(N²) did 1,435 lookups on 141 nodes!).
        expect(nodesByIdGets).toBeLessThanOrEqual(projection.nodes.length * 6);
    });
});
