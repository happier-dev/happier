import { describe, expect, it, vi } from 'vitest';
import type { Tx } from '@/storage/inTx';
import {
    decodeScheduleTriggerPolicyEnvelopeV1,
    encodeScheduleTriggerPolicyEnvelopeV1,
    evaluateWorkflowTriggerPreflightV1,
    resolveWorkflowOverlapAdmissionV1,
} from './workflowRunService';
import { admitDueAutomationScheduleTriggersTx } from '@/app/automations/automationRunQueueService';

describe('PLAN-D1 Server Trigger Preflight, Atomic Observation Fingerprint & Overlap Policy (FD1-1, FD1-2)', () => {
    it('settles filtered events as skipped/no_work with 0 workspace/sandbox acquisitions and retains typed cause on unavailable source', () => {
        const acquireWorkspaceOrSandbox = vi.fn();
        const filter = { v: 1 as const, all: [{ op: 'eq' as const, field: '/conclusion', value: 'failure' }] };

        const rejected = evaluateWorkflowTriggerPreflightV1({
            preflightFilter: filter,
            eventFacts: { conclusion: 'success', branch: 'main' },
        });
        if (rejected.admit) acquireWorkspaceOrSandbox();
        expect(rejected).toMatchObject({ admit: false, state: 'skipped', skippedReason: 'no_work' });
        expect(acquireWorkspaceOrSandbox).toHaveBeenCalledTimes(0);

        const matched = evaluateWorkflowTriggerPreflightV1({
            preflightFilter: filter,
            eventFacts: { conclusion: 'failure', branch: 'main' },
        });
        if (matched.admit) acquireWorkspaceOrSandbox();
        expect(matched).toEqual({ admit: true });
        expect(acquireWorkspaceOrSandbox).toHaveBeenCalledTimes(1);

        const unavailable = evaluateWorkflowTriggerPreflightV1({
            preflightFilter: filter,
            eventFacts: null,
            sourceAvailable: false,
            sourceErrorCode: 'github_api_unreachable',
        });
        expect(unavailable).toMatchObject({
            admit: false,
            state: 'skipped',
            skippedReason: 'source_unavailable',
            errorCode: 'github_api_unreachable',
        });
    });

    it('encodes and decodes persisted schedule preflightFilter and overlapPolicy envelopes cleanly', () => {
        expect(encodeScheduleTriggerPolicyEnvelopeV1({})).toBeNull();
        expect(decodeScheduleTriggerPolicyEnvelopeV1(null)).toEqual({});
        expect(decodeScheduleTriggerPolicyEnvelopeV1('not-json')).toEqual({});

        const encoded = encodeScheduleTriggerPolicyEnvelopeV1({
            preflightFilter: { v: 1, all: [{ op: 'eq', field: '/status', value: 'failing' }] },
            overlapPolicy: 'allow_concurrent',
        });
        expect(typeof encoded).toBe('string');
        expect(decodeScheduleTriggerPolicyEnvelopeV1(encoded)).toEqual({
            preflightFilter: { v: 1, all: [{ op: 'eq', field: '/status', value: 'failing' }] },
            overlapPolicy: 'allow_concurrent',
        });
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
        });

        // Distinct event subjects both admit while identical active subject coalesces
        const distinctEvent = resolveWorkflowOverlapAdmissionV1({
            triggerKind: 'pluginEvent',
            subjectKey: 'sentry:issue-2',
            activeRuns: [{ runId: 'run-1', subjectKey: 'sentry:issue-1' }],
        });
        expect(distinctEvent).toEqual({ action: 'admit', preserveScheduleNextRunAt: false });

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
        });

        // run_now always admits and preserves schedule nextRunAt
        const runNow = resolveWorkflowOverlapAdmissionV1({
            triggerKind: 'run_now',
            activeRuns: [{ runId: 'run-1' }],
        });
        expect(runNow).toEqual({ action: 'admit', preserveScheduleNextRunAt: true });
    });

    it('round-trips schedule overlapPolicy only when configured without forcing preflightFilter', () => {
        const encoded = encodeScheduleTriggerPolicyEnvelopeV1({ overlapPolicy: 'skip_duplicate' });
        expect(encoded).not.toBeNull();
        expect(decodeScheduleTriggerPolicyEnvelopeV1(encoded)).toEqual({ overlapPolicy: 'skip_duplicate' });
    });

    it('applies configured preflightFilter and overlapPolicy on live schedule trigger admission', async () => {
        const now = new Date('2026-12-09T09:00:00.000Z');
        const nextRunAt = new Date('2026-12-09T08:59:00.000Z');
        const triggerId = 'trig_schedpreflight11111111';
        const automationId = 'auto-sched-preflight-1';

        const mockTx = {
            automationTrigger: {
                findMany: vi.fn(async () => [{
                    id: triggerId,
                    automationId,
                    revision: 1,
                    scheduleKind: 'interval',
                    scheduleExpr: null,
                    everyMs: 60_000,
                    timezone: null,
                    nextRunAt,
                    automation: { accountId: 'acct-1', scopeSessionId: null },
                }]),
            },
            automationRun: {
                findMany: vi.fn(async () => [{
                    id: 'run-open-1',
                    triggerId,
                    automationId,
                    occurrenceKey: 'other-occ',
                    subjectKey: null,
                }]),
            },
        } as unknown as Tx;

        const emptyRunsTx = {
            ...mockTx,
            automationRun: {
                findMany: vi.fn(async () => []),
            },
        } as unknown as Tx;

        // 1. preflightFilter rejects non-matching schedule facts even with 0 open runs (and never queries open runs)
        const preflightRejected = await admitDueAutomationScheduleTriggersTx({
            tx: emptyRunsTx,
            accountId: 'acct-1',
            now,
            candidates: [{
                triggerId,
                expectedRevision: 1,
                expectedNextRunAt: nextRunAt,
                preflightFilter: { v: 1, all: [{ op: 'eq', field: '/status', value: 'failing' }] },
                eventFacts: { status: 'healthy' },
            }],
        });
        expect(preflightRejected).toEqual([]);
        expect(emptyRunsTx.automationRun.findMany).not.toHaveBeenCalled();

        // 2. overlapPolicy: 'skip_duplicate' skips when an active run exists
        const overlapSkipped = await admitDueAutomationScheduleTriggersTx({
            tx: mockTx,
            accountId: 'acct-1',
            now,
            candidates: [{
                triggerId,
                expectedRevision: 1,
                expectedNextRunAt: nextRunAt,
                overlapPolicy: 'skip_duplicate',
            }],
        });
        expect(overlapSkipped).toEqual([]);
    });

    it('D1-R5: reads persisted schedule preflightFilter from trigger definitionEnvelope without manual candidate injection', async () => {
        const now = new Date('2026-12-09T09:00:00.000Z');
        const nextRunAt = new Date('2026-12-09T08:59:00.000Z');
        const triggerId = 'trig_schedpersisted1111111';
        const automationId = 'auto-sched-persisted-1';

        const persistedFilterEnvelope = JSON.stringify({
            v: 1,
            preflightFilter: { v: 1, all: [{ op: 'eq', field: '/automationId', value: 'other-automation' }] },
            overlapPolicy: 'allow_concurrent',
        });

        const tx = {
            automationTrigger: {
                findMany: vi.fn(async () => [{
                    id: triggerId,
                    automationId,
                    revision: 1,
                    scheduleKind: 'interval',
                    scheduleExpr: null,
                    everyMs: 60_000,
                    timezone: null,
                    nextRunAt,
                    definitionEnvelope: persistedFilterEnvelope,
                    automation: { accountId: 'acct-1', scopeSessionId: null },
                }]),
            },
            automationRun: {
                findMany: vi.fn(async () => []),
            },
        } as unknown as Tx;

        // Candidate does NOT pass preflightFilter/overlapPolicy manually — must read persisted definitionEnvelope!
        const rejected = await admitDueAutomationScheduleTriggersTx({
            tx,
            accountId: 'acct-1',
            now,
            candidates: [{
                triggerId,
                expectedRevision: 1,
                expectedNextRunAt: nextRunAt,
            }],
        });
        expect(rejected).toEqual([]);
        expect(tx.automationRun.findMany).not.toHaveBeenCalled();
    });
});
