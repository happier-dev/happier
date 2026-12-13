import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { getStorage } from '@/sync/domains/state/storageStore';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { projectWorkflowFlow } from '../flow/workflowFlowProjection';
import { createWorkflowInvocationStructureProjector } from './workflowInvocationStructure';
import { WorkflowActivityInvocation } from './WorkflowActivityInvocation';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

afterEach(standardCleanup);

describe('W10-A WorkflowActivityInvocation listener & projection cost contracts', () => {
    it('registers at most 1 root store listener per nested row instead of 1 + 7*depth and preserves ancestor locality', async () => {
        const steps = Array.from({ length: 10 }, (_, idx) => ({
            kind: 'step' as const,
            id: `step-${idx}`,
            name: `Step ${idx}`,
            document: { text: `Do ${idx}`, references: [], attachments: [] },
            input: [],
            result: { kind: 'text' as const },
        }));
        const definition = createWorkflowDefinitionFixture({
            blocks: [{ kind: 'group', id: 'grp', name: 'Group', body: steps }],
        });

        const root = createWorkflowInvocationIndexFixture({ id: 'root' });
        const group = createWorkflowInvocationIndexFixture({
            id: 'grp-inv',
            parentRecordId: 'root',
            memberOrdinal: '0',
            sequence: '1',
        });
        const children = steps.map((step, idx) =>
            createWorkflowInvocationIndexFixture({
                id: `child-${idx}`,
                parentRecordId: 'grp-inv',
                memberOrdinal: String(idx),
                sequence: String(idx + 2),
                lifecycle: 'running',
            }),
        );

        getStorage().getState().applyWorkflowRunInvocationPage({
            runId: 'run-1',
            scope: null,
            invocations: [root, group, ...children],
            mode: 'replace',
            nextCursor: null,
            parentRevision: 1,
            invocationDetails: [
                {
                    index: root,
                    parentRevision: 1,
                    progress: {
                        kind: 'happier.workflow-progress.v1',
                        blockKind: 'root',
                        invocationPath: { blockId: '$root', scope: [] },
                        attempt: '0',
                        logicalInvocationRecordId: 'root',
                    },
                },
                {
                    index: group,
                    parentRevision: 1,
                    progress: {
                        kind: 'happier.workflow-progress.v1',
                        blockKind: 'group',
                        invocationPath: { blockId: 'grp', scope: [] },
                        attempt: '0',
                        logicalInvocationRecordId: 'grp-inv',
                    },
                },
                ...children.map((child, idx) => ({
                    index: child,
                    parentRevision: 1,
                    progress: {
                        kind: 'happier.workflow-progress.v1' as const,
                        blockKind: 'step' as const,
                        invocationPath: { blockId: `step-${idx}`, scope: [] },
                        attempt: '0',
                        logicalInvocationRecordId: child.id,
                    },
                })),
            ],
        });

        const store = getStorage();
        let activeSubscribers = 0;
        let totalSubscribeCalls = 0;
        let wakes = 0;
        const origSubscribe = store.subscribe.bind(store);
        const subscribeSpy = vi.spyOn(store, 'subscribe').mockImplementation((listener, scope) => {
            activeSubscribers += 1;
            totalSubscribeCalls += 1;
            const unsub = origSubscribe((...args: Parameters<typeof listener>) => { wakes += 1; listener(...args); }, scope);
            return () => {
                activeSubscribers -= 1;
                unsub();
            };
        });

        const presentation = {
            scope: null,
            definition,
            projection: projectWorkflowFlow(definition),
            project: createWorkflowInvocationStructureProjector({ definition }),
        };

        let childRenderCount = 0;
        const renderedLabels = new Map<string, string | null>();
        function Rows() {
            return (
                <PluginSurfaceFocusEligibilityProvider active>
                    <>
                        {children.map((inv) => (
                            <WorkflowActivityInvocation key={inv.id} invocation={inv} presentation={presentation}>
                                {(value) => {
                                    childRenderCount += 1;
                                    renderedLabels.set(inv.id, value.label);
                                    return <React.Fragment />;
                                }}
                            </WorkflowActivityInvocation>
                        ))}
                    </>
                </PluginSurfaceFocusEligibilityProvider>
            );
        }

        try {
            await renderScreen(<Rows />);
            expect(renderedLabels.get('child-0')).toBe('Step 0');
            expect(renderedLabels.get('child-9')).toBe('Step 9');

            // Before fix: 10 rows * (1 self + 7*2 ancestors) = 150 root Zustand store subscriptions!
            // After fix: <= 10 (1 root subscription per visible row).
            expect(activeSubscribers).toBeLessThanOrEqual(children.length);
            expect(totalSubscribeCalls).toBeLessThanOrEqual(children.length);

            // Unrelated ancestor lifecycle change must still cause 0 child re-renders.
            childRenderCount = 0;
            await act(async () => {
                store.getState().upsertWorkflowRunInvocation({
                    runId: 'run-1',
                    scope: null,
                    invocation: {
                        ...group,
                        lifecycle: 'completed',
                        contentRevision: '2',
                        opened: {
                            index: { ...group, lifecycle: 'completed', contentRevision: '2' },
                            parentRevision: 2,
                            progress: {
                                kind: 'happier.workflow-progress.v1',
                                blockKind: 'group',
                                invocationPath: { blockId: 'grp', scope: [] },
                                attempt: '0',
                                logicalInvocationRecordId: 'grp-inv',
                            },
                        },
                    },
                    parentRevision: 2,
                });
            });
            expect(childRenderCount).toBe(0);

            // A write outside this run's invocation record wakes no row.
            wakes = 0;
            await act(async () => {
                for (let i = 0; i < 5; i += 1) store.setState({ machines: { ...store.getState().machines } });
            });
            expect(wakes).toBe(0);
        } finally {
            subscribeSpy.mockRestore();
        }
    });
});
