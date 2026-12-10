// @vitest-environment jsdom
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@/dev/testkit';
import { installPanelCommonModuleMocks } from '@/components/ui/panels/panelTestHelpers';
import { storage } from '@/sync/domains/state/storageStore';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';

vi.mock('@/sync/sync', () => ({
    sync: {
        observeArtifactInventory: () => () => {},
    },
}));

vi.mock('@/components/approvals/useInboxArtifactBodyHydration', () => ({
    useInboxArtifactBodyHydration: () => {},
}));

const { useWorkflowCanvasRunStates } = await import('./flow/useWorkflowCanvasRunStates');
const { useWorkflowRunPublicationRequests } = await import('./run/useWorkflowRunPublicationRequests');
const { weekdayName } = await import('./triggers/formatTriggerSummary');

installPanelCommonModuleMocks();

const SCOPE = { serverId: 'srv-w71', accountId: 'acc-w71' } as const;

describe('W71 Workflows/Approvals storage scope isolation & Hermes Intl safety', () => {
    it('evaluates useWorkflowCanvasRunStates selector 0 times on 30 unrelated run invocation bursts', async () => {
        const targetRunId = 'run-target';
        const targetKey = workflowRunStoreKey(targetRunId, SCOPE);
        const prevMap = storage.getState().workflowRunInvocationsByRunId;

        let targetKeyReads = 0;
        const wrapMap = (raw: Record<string, (typeof prevMap)[string]>) =>
            new Proxy(raw, {
                get(target, prop, receiver) {
                    if (prop === targetKey) targetKeyReads += 1;
                    return Reflect.get(target, prop, receiver);
                },
            });

        await act(async () => {
            storage.setState({
                workflowRunInvocationsByRunId: wrapMap({ ...prevMap }),
            });
        });

        const hook = await renderHook(() =>
            useWorkflowCanvasRunStates({
                runId: targetRunId,
                definition: null,
                frozenChildren: {},
                scope: SCOPE,
            }),
        );

        try {
            targetKeyReads = 0;
            await act(async () => {
                for (let i = 0; i < 30; i++) {
                    const otherKey = workflowRunStoreKey(`run-other-${i}`, SCOPE);
                    storage.setState((state) => {
                        const prev = state.workflowRunInvocationsByRunId;
                        const nextRaw = {
                            ...prev,
                            [otherKey]: {
                                factsById: {
                                    [`inv-${i}`]: {
                                        id: `inv-${i}`,
                                        blockId: 'step-1',
                                        lifecycle: 'running',
                                        contentRevision: i,
                                    } as never,
                                },
                                history: { loaded: true, invocationIds: [`inv-${i}`], nextCursor: null, parentRevision: i },
                                attention: { loaded: false, invocationIds: [], nextCursor: null, parentRevision: 0 },
                                firstFailedId: null,
                            },
                        };
                        return {
                            workflowRunInvocationsByRunId: markChangedStorageKeys(wrapMap(nextRaw), prev, [otherKey]),
                        };
                    });
                }
            });
            expect(targetKeyReads).toBe(0);
        } finally {
            await act(async () => {
                storage.setState({ workflowRunInvocationsByRunId: prevMap });
            });
            await hook.unmount();
        }
    });

    it('evaluates useWorkflowRunPublicationRequests selector 0 times on 30 unrelated run publication bursts', async () => {
        const targetRunId = 'run-pub-target';
        const prevPubMap = storage.getState().artifactWorkflowPublicationArtifactsByRunId;
        const prevReady = storage.getState().isDataReady;
        const prevProfileScope = storage.getState().profileScope;

        let targetPubReads = 0;
        const wrapPubMap = (raw: typeof prevPubMap) =>
            new Proxy(raw, {
                get(target, prop, receiver) {
                    if (prop === targetRunId) targetPubReads += 1;
                    return Reflect.get(target, prop, receiver);
                },
            });

        await act(async () => {
            storage.setState({
                isDataReady: true,
                profileScope: SCOPE,
                artifactWorkflowPublicationArtifactsByRunId: wrapPubMap({ ...prevPubMap }),
            });
        });

        const hook = await renderHook(() =>
            useWorkflowRunPublicationRequests({
                scope: SCOPE,
                runId: targetRunId,
                active: true,
            }),
        );

        try {
            targetPubReads = 0;
            await act(async () => {
                for (let i = 0; i < 30; i++) {
                    const otherRunId = `run-pub-other-${i}`;
                    storage.setState((state) => {
                        const prev = state.artifactWorkflowPublicationArtifactsByRunId;
                        const nextRaw = {
                            ...prev,
                            [otherRunId]: {},
                        };
                        return {
                            artifactWorkflowPublicationArtifactsByRunId: markChangedStorageKeys(
                                wrapPubMap(nextRaw),
                                prev,
                                [otherRunId],
                            ),
                        };
                    });
                }
            });
            expect(targetPubReads).toBe(0);
        } finally {
            await act(async () => {
                storage.setState({
                    isDataReady: prevReady,
                    profileScope: prevProfileScope,
                    artifactWorkflowPublicationArtifactsByRunId: prevPubMap,
                });
            });
            await hook.unmount();
        }
    });

    it('keeps weekdayName Hermes-safe when Intl.DateTimeFormat is absent', () => {
        const descriptor = Object.getOwnPropertyDescriptor(Intl, 'DateTimeFormat');
        Object.defineProperty(Intl, 'DateTimeFormat', {
            configurable: true,
            writable: true,
            value: undefined,
        });
        try {
            expect(weekdayName(1)).toBe('Monday');
            expect(weekdayName(0)).toBe('Sunday');
        } finally {
            if (descriptor) {
                Object.defineProperty(Intl, 'DateTimeFormat', descriptor);
            }
        }
    });
});
