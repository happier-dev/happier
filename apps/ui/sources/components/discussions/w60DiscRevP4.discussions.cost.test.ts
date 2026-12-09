import { describe, expect, it, vi } from 'vitest';
import type { WorkflowInvocationDetailV1, WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import {
    buildDiscussionTimelineItems,
    projectDiscussionWorkflowRounds,
    type DiscussionTimelineMessage,
} from './discussionTimelineProjection';

function makeRun(id: string): WorkflowRunSummaryV1 {
    return {
        v: 1,
        id,
        workflowId: 'wf-1',
        state: 'running',
        createdAt: '2026-12-09T00:00:00.000Z',
        updatedAt: '2026-12-09T00:00:00.000Z',
        origin: {
            kind: 'direct',
            discussion: {
                discussion: { serverId: 'srv-1', discussionId: 'disc-1' },
                messageId: 'msg-start',
            },
        },
    } as unknown as WorkflowRunSummaryV1;
}

function makeRoundInvocations(runId: string, roundCount: number): WorkflowInvocationDetailV1[] {
    const invocations: WorkflowInvocationDetailV1[] = [];
    let seq = 1;
    for (let round = 0; round < roundCount; round += 1) {
        invocations.push({
            index: {
                id: `inv-ctx-${round}`,
                runId,
                sequence: String(seq++),
                lifecycle: 'completed',
                parentRecordId: `parent-${round}`,
                memberOrdinal: 0,
            },
            progress: {
                invocationPath: {
                    blockId: 'context',
                    scope: [{ kind: 'iteration', blockId: 'rounds', index: round }],
                },
                result: undefined,
            },
        } as unknown as WorkflowInvocationDetailV1);
        for (let m = 0; m < 3; m += 1) {
            invocations.push({
                index: {
                    id: `inv-reply-${round}-${m}`,
                    runId,
                    sequence: String(seq++),
                    lifecycle: 'completed',
                    parentRecordId: `parent-${round}`,
                    memberOrdinal: m,
                },
                progress: {
                    invocationPath: {
                        blockId: 'reply',
                        scope: [{ kind: 'iteration', blockId: 'rounds', index: round }],
                    },
                    result: undefined,
                },
            } as unknown as WorkflowInvocationDetailV1);
        }
    }
    return invocations;
}

function makeMessages(runId: string, roundCount: number): DiscussionTimelineMessage[] {
    const messages: DiscussionTimelineMessage[] = [
        { id: 'msg-start', seq: 1, producerV1: null },
    ];
    let seq = 2;
    for (let round = 0; round < roundCount; round += 1) {
        messages.push({
            id: `msg-r${round}-0`,
            seq: seq++,
            producerV1: {
                kind: 'workflow',
                runId,
                invocationRecordId: `inv-reply-${round}-0`,
                outcome: 'answer',
            } as DiscussionTimelineMessage['producerV1'],
        });
    }
    return messages;
}

describe('W60-DISC-REV-P4 Discussions timeline projection cost contracts', () => {
    it('reuses unchanged DiscussionWorkflowRound and workflow_round timeline identities with zero JSON.stringify', () => {
        const run = makeRun('run-1');
        const invocations = makeRoundInvocations(run.id, 20);
        const messages1 = makeMessages(run.id, 20);

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        try {
            const rounds1 = projectDiscussionWorkflowRounds({ run, messages: messages1, invocations });
            const items1 = buildDiscussionTimelineItems({
                serverId: 'srv-1',
                discussionId: 'disc-1',
                messages: messages1,
                subagents: [],
                readExecutionRunEntry: () => null,
                workflowRuns: [run],
                workflowRounds: rounds1,
            });

            stringifySpy.mockClear();

            // Append one unrelated human message at the end of the thread.
            const messages2: DiscussionTimelineMessage[] = [
                ...messages1,
                { id: 'msg-human-new', seq: 999, producerV1: null },
            ];
            const rounds2 = projectDiscussionWorkflowRounds(
                { run, messages: messages2, invocations },
                rounds1,
            );
            const items2 = buildDiscussionTimelineItems({
                serverId: 'srv-1',
                discussionId: 'disc-1',
                messages: messages2,
                subagents: [],
                readExecutionRunEntry: () => null,
                workflowRuns: [run],
                workflowRounds: rounds2,
            }, items1);

            expect(stringifySpy).toHaveBeenCalledTimes(0);
            expect(rounds2).toHaveLength(20);
            const reusedRounds = rounds2.filter((round, idx) => round === rounds1[idx]).length;
            expect(reusedRounds).toBe(20);

            const roundItems1 = items1.filter((item) => item.kind === 'workflow_round');
            const roundItems2 = items2.filter((item) => item.kind === 'workflow_round');
            expect(roundItems2).toHaveLength(20);
            const reusedTimelineRounds = roundItems2.filter((item, idx) => item === roundItems1[idx]).length;
            expect(reusedTimelineRounds).toBe(20);
        } finally {
            stringifySpy.mockRestore();
        }
    });

    it('resolves participant deliveries in O(P) without quadratic participantDeliveryV1 scans', () => {
        const participantCount = 120;
        const participantSessionIds = Array.from({ length: participantCount }, (_, i) => `sess-${i}`);
        let deliveryReads = 0;
        const deliveries = participantSessionIds.map((sessionId) => {
            const entry: Record<string, unknown> = { status: 'pending' };
            Object.defineProperty(entry, 'participantSessionId', {
                enumerable: true,
                get() {
                    deliveryReads += 1;
                    return sessionId;
                },
            });
            return entry;
        });
        const messages: DiscussionTimelineMessage[] = [{
            id: 'msg-addressed',
            seq: 1,
            producerV1: null,
            addressingV1: { throughSeq: 1, participantSessionIds, watcherSessionIds: [] },
            participantDeliveryV1: deliveries as unknown as DiscussionTimelineMessage['participantDeliveryV1'],
        }];

        const items = buildDiscussionTimelineItems({
            serverId: 'srv-1',
            discussionId: 'disc-1',
            messages,
            subagents: [],
            readExecutionRunEntry: () => null,
        });

        const participantRows = items.filter((item) => item.kind === 'participant_reply');
        expect(participantRows).toHaveLength(participantCount);
        expect(participantRows[0]?.delivery).toBe(deliveries[0]);
        expect(participantRows[participantCount - 1]?.delivery).toBe(deliveries[participantCount - 1]);
        // O(P): indexing deliveries reads participantSessionId once per entry (<= 2*P). O(P^2) reads ~7,260 times!
        expect(deliveryReads).toBeLessThanOrEqual(participantCount * 2);
    });
});
