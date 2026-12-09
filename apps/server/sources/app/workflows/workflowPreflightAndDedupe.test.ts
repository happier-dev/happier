import { describe, expect, it, vi } from 'vitest';
import {
    evaluateWorkflowTriggerPreflightV1,
    resolveWorkflowOverlapAdmissionV1,
    WorkflowObservationFingerprintLedgerV1,
} from './workflowRunService';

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

    it('compares and claims (workflowRevision, observationFingerprint) atomically, commits only on accepted handoff, and supports Run again anyway', () => {
        const ledger = new WorkflowObservationFingerprintLedgerV1();
        const keyV1 = { automationId: 'auto-ci', workflowRevision: 1 };

        // First observation claims run; rejected handoff leaves it uncommitted so retry succeeds
        const firstClaim = ledger.compareAndClaim({ key: keyV1, fingerprint: 'sha-abc:fail' });
        expect(firstClaim.action).toBe('run');
        if (firstClaim.action !== 'run') throw new Error('expected run');
        expect(ledger.releaseUncommitted({ key: keyV1, claimToken: firstClaim.claimToken })).toBe(true);
        expect(ledger.readCommittedFingerprint(keyV1)).toBeNull();

        // Retry claims and commits after accepted handoff
        const retryClaim = ledger.compareAndClaim({ key: keyV1, fingerprint: 'sha-abc:fail' });
        expect(retryClaim.action).toBe('run');
        if (retryClaim.action !== 'run') throw new Error('expected run');
        expect(ledger.commitAfterAcceptedHandoff({ key: keyV1, claimToken: retryClaim.claimToken })).toBe(true);

        // Repeat observation with same fingerprint settles skipped/unchanged
        const duplicate = ledger.compareAndClaim({ key: keyV1, fingerprint: 'sha-abc:fail' });
        expect(duplicate).toEqual({ action: 'skip', state: 'skipped', skippedReason: 'unchanged' });

        // "Run again anyway" bypasses dedupe on demand
        const forced = ledger.compareAndClaim({ key: keyV1, fingerprint: 'sha-abc:fail', bypassDedupe: true });
        expect(forced).toMatchObject({ action: 'run', bypassedDedupe: true });

        // New workflow revision does not collide with prior revision fingerprint
        const keyV2 = { automationId: 'auto-ci', workflowRevision: 2 };
        const nextRev = ledger.compareAndClaim({ key: keyV2, fingerprint: 'sha-abc:fail' });
        expect(nextRev.action).toBe('run');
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
});
