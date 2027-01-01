import type { SessionId } from '@happier-dev/plugin-sdk/sessions';
import { describe, expect, it } from 'vitest';

import { TriageStartEntrySessionResultV1Schema } from '../../actions/entrySessionProtocol.js';
import { describeTriageEntrySessionPhaseV1, readTriageEntrySessionTaskChoicesV1 } from './sessionStartOutcome.js';

const sessionId = 'session-a' as SessionId;
const undelivered = (facts: Readonly<Record<string, unknown>>) => describeTriageEntrySessionPhaseV1({
    kind: 'settled',
    result: TriageStartEntrySessionResultV1Schema.parse({
        v: 1, type: 'openPending', sessionId, disposition: 'created', retryDelivery: true, ...facts,
    }),
});

describe('a started Session whose message is still owed', () => {
    it.each([
        ['session_input_unauthorized', 'refusedNoAccess'],
        ['session_access_forbidden', 'refusedNoAccess'],
        ['session_input_archived', 'refusedArchived'],
        ['model_not_granted', 'refusedMessage'],
    ])('says what to do after the refusal %s and keeps its code', (code, words) => {
        expect(undelivered({ delivery: 'rejected', deliveryResult: { status: 'rejected', code } }))
            .toMatchObject({ labelKey: `plugins.triage.surface.session.${words}`, failureCode: code });
    });

    it('reads the reason of a refusal that never reached the Session', () => {
        expect(undelivered({ delivery: 'rejected', deliveryFailure: { diagnostic: { codes: ['session_access_forbidden'] } } }))
            .toMatchObject({ labelKey: 'plugins.triage.surface.session.refusedNoAccess', failureCode: 'session_access_forbidden' });
    });

    it('names work that could not be given back beside the refusal', () => {
        expect(undelivered({ delivery: 'rejected', deliveryResult: { status: 'rejected', code: 'session_input_archived' },
            failure: { codes: ['task_version_conflict'] } })).toMatchObject({
            labelKey: 'plugins.triage.surface.session.refusedStillTaken', failureCode: 'session_input_archived',
            failure: { codes: ['task_version_conflict'] },
        });
    });

    it.each(['outcomeUnknown', 'failed', 'cancelled'])('never claims that nothing was sent after %s', delivery => {
        expect(undelivered({ delivery })).toMatchObject({ labelKey: 'plugins.triage.surface.session.sendUnknown' });
    });
});

it.each([
    ['task_access_forbidden', 'plugins.triage.internal.sharedViewOnly'],
    ['task_version_conflict', 'plugins.triage.tasks.give.refused.changed'],
    ['task_claim_lost', 'plugins.triage.tasks.give.refused.claimed'],
    ['task_not_ready', 'plugins.triage.tasks.give.refused.waiting'],
    ['task_review_pending', 'plugins.triage.status.readyForReview'],
])('says why an outside Take was refused (%s)', (reason, labelKey) => {
    const result = TriageStartEntrySessionResultV1Schema.parse({
        v: 1, type: 'linkPending', sessionId, disposition: 'created',
        outsideTake: { status: 'refused', reason },
    });
    expect(describeTriageEntrySessionPhaseV1({ kind: 'settled', result }))
        .toMatchObject({ labelKey, failureCode: reason });
});

it.each([
    [{ takeRefusal: 'task_not_ready' }, 'task_not_ready', 'plugins.triage.tasks.give.refused.waiting'],
    [{ failure: { codes: ['task_review_pending'] } }, 'task_review_pending', 'plugins.triage.status.readyForReview'],
    [{ takeRefusal: 'task_claimed' }, 'task_claimed', 'plugins.triage.tasks.give.refused.claimed'],
    [{ takeRefusal: 'task_terminal' }, 'task_terminal', 'plugins.triage.surface.session.handoffUnavailable'],
    [{ failure: { codes: ['task_version_conflict'] } }, 'task_version_conflict', 'plugins.triage.tasks.give.refused.changed'],
] as const)('says why an internal Take was refused (%j)', (refusal, failureCode, labelKey) => {
    const result = TriageStartEntrySessionResultV1Schema.parse({
        v: 1, type: 'linkPending', sessionId, disposition: 'created', ...refusal,
    });
    expect(describeTriageEntrySessionPhaseV1({ kind: 'settled', result }))
        .toMatchObject({ labelKey, failureCode });
});

it('offers the Tasks from a late Take choice and keeps the unused Session available', () => {
    const choices = [
        { task: { ownerAccountId: 'owner-a', taskId: 'task-a' }, title: 'First Task' },
        { task: { ownerAccountId: 'owner-b', taskId: 'task-b' }, title: 'Second Task' },
    ];
    const phase = {
        kind: 'settled' as const,
        result: TriageStartEntrySessionResultV1Schema.parse({
            v: 1, type: 'linkPending', sessionId, disposition: 'created',
            sessionAddress: { sessionId, serverId: 'target-server' },
            outsideTake: { status: 'task_choices', choices },
        }),
    };
    expect(readTriageEntrySessionTaskChoicesV1(phase)).toEqual({ sessionId, serverId: 'target-server', choices });
});
