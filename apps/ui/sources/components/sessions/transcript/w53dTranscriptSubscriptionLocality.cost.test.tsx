import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as sessionDisplayTitle from '@/utils/sessions/sessionDisplayTitle';
import type { Message } from '@happier-dev/session-core/messages';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';
import {
    act,
    createSessionFixture,
    createTestSessionTranscriptSource,
    renderHook,
    renderScreen,
    standardCleanup,
    wrapWithSessionTranscriptSource,
} from '@/dev/testkit';
import { createWorkflowInvocationIndexFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';
import { storage } from '@/sync/domains/state/storageStore';
import { useQuietWorkflowTurnIds } from './items/useQuietWorkflowTurnIds';
import { useCurrentWorkerUpdate } from './source/useCurrentWorkerUpdate';
import { useTranscriptSessionReferenceIdentities } from './references/useTranscriptSessionIdentity';
import { SavedAutomationDraft } from './references/AutomationDraftActionResultReference';

afterEach(() => {
    standardCleanup();
    storage.setState(storage.getInitialState(), true);
});

describe('W53-D transcript subscription locality cost contracts', () => {
    it('3A: useQuietWorkflowTurnIds executes 0 target-run reads across 50 unrelated workflow invocation updates', async () => {
        const message: Message = {
            kind: 'user-text',
            id: 'habit',
            localId: null,
            createdAt: 1,
            text: 'Summarize release',
            meta: { happierProvenanceV1: { v: 2, kind: 'workflow_invocation', runId: 'daily', invocationRecordId: 'step' } },
        };
        const items = [{ kind: 'turn' as const, id: 'turn:habit', turn: { id: 'turn:habit', userMessageId: 'habit', content: [] } }];
        const getMessage = (id: string) => (id === message.id ? message : null);

        storage.setState({ profileScope: { serverId: 'home', accountId: 'account' } });
        storage.getState().upsertWorkflowRunInvocation({
            runId: 'daily',
            parentRevision: 1,
            invocation: { ...createWorkflowInvocationIndexFixture({ runId: 'daily', id: 'step' }), notificationCondition: 'matched' },
        });

        let result = new Set<string>();
        function Probe() {
            result = useQuietWorkflowTurnIds(items, getMessage);
            return null;
        }
        const source = { ...createTestSessionTranscriptSource({ serverId: 'home', messages: [message] }), kind: 'app' as const };
        const screen = await renderScreen(wrapWithSessionTranscriptSource(<Probe />, source));
        expect([...result]).toEqual([]);

        const targetVal = storage.getState().workflowRunInvocationsByRunId['daily'];
        let targetReads = 0;

        for (let i = 0; i < 50; i += 1) {
            await act(async () => {
                const prev = storage.getState().workflowRunInvocationsByRunId;
                const unrelatedKey = `unrelated-${i % 5}`;
                const next: Record<string, any> = {
                    [unrelatedKey]: {
                        parentRevision: i + 1,
                        factsById: { s: { ...createWorkflowInvocationIndexFixture({ runId: unrelatedKey, id: 's' }), notificationCondition: 'suppressed' } },
                    },
                };
                Object.defineProperty(next, 'daily', {
                    enumerable: true,
                    configurable: true,
                    get: () => {
                        targetReads += 1;
                        return targetVal;
                    },
                });
                markChangedStorageKeys(next, prev, [unrelatedKey]);
                storage.setState({ workflowRunInvocationsByRunId: next });
            });
        }

        console.info(`W53D_3A_METRICS unrelatedTargetReads=${targetReads}`);
        expect(targetReads).toBe(0);

        // Real-change control: target run update still propagates immediately.
        await act(async () => {
            const prev = storage.getState().workflowRunInvocationsByRunId;
            const next = {
                daily: {
                    parentRevision: 2,
                    factsById: {
                        step: { ...createWorkflowInvocationIndexFixture({ runId: 'daily', id: 'step' }), notificationCondition: 'suppressed' as const },
                    },
                    history: [],
                    attention: { actionableIds: [], suppressedIds: [] },
                    firstFailedId: null,
                } as any,
            };
            markChangedStorageKeys(next, prev, ['daily']);
            storage.setState({ workflowRunInvocationsByRunId: next });
        });
        expect([...result]).toEqual(['turn:habit']);
        await screen.unmount();
    });

    it('3B: useCurrentWorkerUpdate executes 0 target-session reads across 50 unrelated session stream chunks', async () => {
        const target = createSessionFixture({ id: 'session-target', serverId: 'home' });
        const other = createSessionFixture({ id: 'session-other', serverId: 'home' });
        const update = {
            v: 1,
            workerKind: 'session',
            workerId: 'worker',
            ownerState: 'settled',
            wake: 'finished',
            headline: 'Done',
            canInspect: false,
        } as const;
        const notice: NormalizedMessage = {
            id: 'notice-1',
            seq: 1,
            localId: null,
            createdAt: 1,
            role: 'event',
            isSidechain: false,
            content: { type: 'worker-update', update },
        };
        storage.getState().applySessions([target, other]);
        storage.getState().applyMessages(target.id, [notice]);
        const noticeId = storage.getState().sessionMessages[target.id]!.messageIdsOldestFirst[0]!;
        const source = { ...createTestSessionTranscriptSource({ sessionId: target.id, serverId: 'home' }), kind: 'app' as const };

        const hook = await renderHook(() => useCurrentWorkerUpdate(update, noticeId, 'home'), {
            wrapper: ({ children }) => wrapWithSessionTranscriptSource(children as any, source),
        });
        expect(hook.getCurrent()).toBe(true);

        const targetBucket = storage.getState().sessionMessages[target.id];
        let targetSessionReads = 0;
        for (let i = 0; i < 50; i += 1) {
            await act(async () => {
                const prevMsgs = storage.getState().sessionMessages;
                const nextMsgs: Record<string, any> = {
                    [other.id]: { messageIdsOldestFirst: [], messagesById: {}, messagesMap: {}, isLoaded: true, version: i + 1 },
                };
                Object.defineProperty(nextMsgs, target.id, {
                    enumerable: true,
                    configurable: true,
                    get: () => {
                        targetSessionReads += 1;
                        return targetBucket;
                    },
                });
                markChangedStorageKeys(nextMsgs, prevMsgs, [other.id]);
                storage.setState({ sessionMessages: nextMsgs });
            });
        }

        console.info(`W53D_3B_METRICS unrelatedTargetReads=${targetSessionReads}`);
        expect(targetSessionReads).toBe(0);

        // Real-change control: newer worker-update on target session flips current to false.
        await act(async () => {
            storage.getState().applyMessages(target.id, [{ ...notice, id: 'notice-2', seq: 2, createdAt: 2 }]);
        });
        expect(hook.getCurrent()).toBe(false);
        await hook.unmount();
    });

    it('3C: useTranscriptSessionReferenceIdentities executes 0 target reads across 50 unrelated session updates', async () => {
        const target = createSessionFixture({
            id: 'ref-target',
            serverId: 'home',
            metadata: { path: '/repo', host: 'h', name: 'Original Title' } as any,
        });
        const other = createSessionFixture({ id: 'ref-other', serverId: 'home' });
        storage.getState().applySessions([target, other]);

        const ids = ['ref-target'];
        const hook = await renderHook(() => useTranscriptSessionReferenceIdentities(ids, 'home'));
        expect(hook.getCurrent()[0]?.title).toBe('Original Title');

        const targetSession = storage.getState().sessions[target.id]!;
        const titleSpy = vi.spyOn(sessionDisplayTitle, 'readableSessionDisplayTitle');
        for (let i = 0; i < 50; i += 1) {
            await act(async () => {
                const prev = storage.getState().sessions;
                const next = {
                    [target.id]: targetSession,
                    [other.id]: { ...other, seq: i + 10 },
                };
                markChangedStorageKeys(next, prev, [other.id]);
                storage.setState({ sessions: next });
            });
        }
        const selectorEvaluations = titleSpy.mock.calls.length;
        titleSpy.mockRestore();

        console.info(`W53D_3C_METRICS unrelatedSelectorEvaluations=${selectorEvaluations}`);
        expect(selectorEvaluations).toBe(0);

        // Real-change control: renaming target session via canonical applySessions updates identity immediately.
        await act(async () => {
            storage.getState().applySessions([{
                ...target,
                metadataVersion: target.metadataVersion + 1,
                metadata: { ...target.metadata, name: 'Updated Title' } as any,
            }]);
        });
        expect(hook.getCurrent()[0]?.title).toBe('Updated Title');
        await hook.unmount();
    });

    it('3D: SavedAutomationDraft executes 0 target reads across 50 unrelated workflowTriggerSetsById updates', async () => {
        const draftSet = {
            automationId: 'auto-target',
            revision: 1,
            name: 'Target Auto',
            enabled: true,
            health: 'available' as const,
            triggers: [{
                id: 'trig-1',
                revision: 1,
                kind: 'schedule' as const,
                enabled: false,
                createdAt: 1,
                updatedAt: 2,
                nextRunAt: null,
                triggerDefinitionEnvelope: null,
                schedule: { kind: 'cron' as const, scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'UTC' },
            }],
        };
        const draft = { set: draftSet, trigger: draftSet.triggers[0]! };
        storage.setState({
            workflowTriggerSetsById: {
                'auto-target': draftSet as any,
            },
        });

        const source = createTestSessionTranscriptSource({ serverId: 'home' });
        const screen = await renderScreen(
            wrapWithSessionTranscriptSource(<SavedAutomationDraft draft={draft as any} serverId="home" />, source),
        );

        const targetVal = storage.getState().workflowTriggerSetsById['auto-target'];
        let targetReads = 0;
        for (let i = 0; i < 50; i += 1) {
            await act(async () => {
                const prev = storage.getState().workflowTriggerSetsById;
                const next: Record<string, any> = {
                    'auto-other': { ...draftSet, automationId: 'auto-other', revision: i + 2 },
                };
                Object.defineProperty(next, 'auto-target', {
                    enumerable: true,
                    configurable: true,
                    get: () => {
                        targetReads += 1;
                        return targetVal;
                    },
                });
                markChangedStorageKeys(next, prev, ['auto-other']);
                storage.setState({ workflowTriggerSetsById: next });
            });
        }

        console.info(`W53D_3D_METRICS unrelatedTargetReads=${targetReads}`);
        expect(targetReads).toBe(0);
        await screen.unmount();
    });
});
