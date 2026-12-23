import { describe, expect, it } from 'vitest';
import { WorkflowTriggerAddRequestV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { buildKeepGoingTriggerAddRequest } from './sessionGoalContinuation';

describe('Keep going attachment authoring', () => {
    it('watches the exact portable Session and keeps its lifetime separate', () => {
        const request = buildKeepGoingTriggerAddRequest({ serverId: 'portable-home', sessionId: 'conversation' },
            { maxRounds: 3, strikes: 2, secondOpinion: true });
        expect(WorkflowTriggerAddRequestV1Schema.parse(request)).toMatchObject({
            lifetimeSession: { sessionId: 'conversation' },
            target: { kind: 'workflow', ref: 'builtin:keep-going' },
            trigger: { kind: 'sessionLifecycle', subject: { kind: 'session', serverId: 'portable-home', sessionId: 'conversation' },
                events: ['parentTurnCompleted'], policy: { kind: 'everyMatch' } },
        });
        expect(request).not.toHaveProperty('sessionId');
        expect(request.trigger).not.toHaveProperty('sourceSessionId');
    });
});
