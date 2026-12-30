import { describe, expect, it } from 'vitest';
import {
    decodeScheduleTriggerPolicyEnvelopeV1,
    encodeScheduleTriggerPolicyEnvelopeV1,
    resolveWorkflowOverlapAdmissionV1,
} from './workflowRunService';

describe('Workflow overlap policy', () => {
    it.each(['allow_concurrent', 'queue_all'] as const)('replaces the pending scoped occurrence, except schedule dates saved with queue_all (%s)', (overlapPolicy) => {
        for (const triggerKind of ['pluginEvent', 'schedule'] as const) {
            expect(resolveWorkflowOverlapAdmissionV1({
                triggerKind, overlapPolicy, scopeSessionId: 'session-1',
                activeRuns: [{ runId: 'run-1' }],
            })).toMatchObject({ action: 'admit', queuedRunDisposition: triggerKind === 'schedule' && overlapPolicy === 'queue_all' ? 'keep' : 'replace' });
        }
    });

    it('round-trips Schedule overlap policy and preserves a legacy null envelope', () => {
        expect(encodeScheduleTriggerPolicyEnvelopeV1({}, null)).toBeNull();
        expect(decodeScheduleTriggerPolicyEnvelopeV1(null)).toEqual({});
        expect(decodeScheduleTriggerPolicyEnvelopeV1('not-json')).toEqual({});
        expect(decodeScheduleTriggerPolicyEnvelopeV1(encodeScheduleTriggerPolicyEnvelopeV1({}))).toEqual({
            overlapPolicy: 'keep_latest',
        });
        expect(decodeScheduleTriggerPolicyEnvelopeV1(encodeScheduleTriggerPolicyEnvelopeV1({
            overlapPolicy: 'allow_concurrent',
        }))).toEqual({ overlapPolicy: 'allow_concurrent' });
    });

    it('preserves a paused deadline on an older overlap edit and clears it only on an explicit Resume', () => {
        const deadline = Date.UTC(2027, 0, 7, 10);
        const paused = encodeScheduleTriggerPolicyEnvelopeV1({ pausedUntil: deadline });
        expect(decodeScheduleTriggerPolicyEnvelopeV1(paused)).toEqual({
            overlapPolicy: 'keep_latest', pausedUntil: deadline,
        });

        const edited = encodeScheduleTriggerPolicyEnvelopeV1({ overlapPolicy: 'allow_concurrent' }, paused);
        expect(decodeScheduleTriggerPolicyEnvelopeV1(edited)).toEqual({
            overlapPolicy: 'allow_concurrent', pausedUntil: deadline,
        });
        expect(encodeScheduleTriggerPolicyEnvelopeV1({ overlapPolicy: 'allow_concurrent', pausedUntil: null }, edited))
            .toBe(encodeScheduleTriggerPolicyEnvelopeV1({ overlapPolicy: 'allow_concurrent' }));
    });

    it('coalesces overlapping scheduled ticks, queues distinct event subjects independently, and preserves schedule on run_now', () => {
        // Active scheduled run coalesces overlapping tick
        const scheduledOverlap = resolveWorkflowOverlapAdmissionV1({
            triggerKind: 'schedule',
            activeRuns: [{ runId: 'run-1' }],
        });
        expect(scheduledOverlap).toEqual({
            action: 'skip',
            state: 'skipped',
            skippedReason: 'overlap_coalesced',
            coalescedFollowUp: true,
            queuedRunDisposition: 'replace',
        });

        // Distinct event subjects both admit while identical active subject coalesces
        const distinctEvent = resolveWorkflowOverlapAdmissionV1({
            triggerKind: 'pluginEvent',
            subjectKey: 'sentry:issue-2',
            activeRuns: [{ runId: 'run-1', subjectKey: 'sentry:issue-1' }],
        });
        expect(distinctEvent).toEqual({ action: 'admit', preserveScheduleNextRunAt: false, queuedRunDisposition: 'keep' });

        const duplicateEvent = resolveWorkflowOverlapAdmissionV1({
            triggerKind: 'pluginEvent',
            subjectKey: 'sentry:issue-1',
            activeRuns: [{ runId: 'run-1', subjectKey: 'sentry:issue-1' }],
        });
        expect(duplicateEvent).toEqual({
            action: 'skip',
            state: 'skipped',
            skippedReason: 'overlap_coalesced',
            coalescedFollowUp: false,
            queuedRunDisposition: 'keep',
        });

        // run_now always admits and preserves schedule nextRunAt
        const runNow = resolveWorkflowOverlapAdmissionV1({
            triggerKind: 'run_now',
            activeRuns: [{ runId: 'run-1' }],
        });
        expect(runNow).toEqual({ action: 'admit', preserveScheduleNextRunAt: true, queuedRunDisposition: 'keep' });
    });
});
