import crypto from 'node:crypto';
import type { AutomationEventFilterV1 } from '@happier-dev/protocol/automations/automationEventFilterV1';
import { evaluateAutomationEventFilterV1 } from '@happier-dev/protocol/automations/automationEventV1';
import {
    resolveDefaultAutomationOverlapPolicyV1,
    type AutomationOverlapPolicyV1,
} from '@happier-dev/protocol/automations/automationTriggerDefinition';
import type { WorkflowSkippedReasonV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

export type WorkflowTriggerPreflightResultV1 =
    | Readonly<{ admit: true }>
    | Readonly<{
        admit: false;
        state: 'skipped';
        skippedReason: Extract<WorkflowSkippedReasonV1, 'no_work' | 'source_unavailable'>;
        errorCode: string;
        summary?: string;
    }>;

/**
 * Evaluates a declarative server-side trigger filter on server-visible event facts
 * at Automation trigger admission, BEFORE `resolveLeafWorkspace` or sandbox acquisition.
 *
 * Unavailable sources retain a typed `source_unavailable` cause and never falsely
 * settle as `no_work`.
 */
export function evaluateWorkflowTriggerPreflightV1(params: Readonly<{
    preflightFilter?: AutomationEventFilterV1 | null;
    eventFacts: Readonly<Record<string, unknown>> | null | undefined;
    sourceAvailable?: boolean;
    sourceErrorCode?: string;
}>): WorkflowTriggerPreflightResultV1 {
    if (params.sourceAvailable === false) {
        return {
            admit: false,
            state: 'skipped',
            skippedReason: 'source_unavailable',
            errorCode: params.sourceErrorCode ?? 'source_unavailable',
            summary: 'Event source unavailable during trigger preflight',
        };
    }

    if (!params.preflightFilter) {
        return { admit: true };
    }

    const matched = evaluateAutomationEventFilterV1(params.preflightFilter, params.eventFacts ?? {});
    if (!matched) {
        return {
            admit: false,
            state: 'skipped',
            skippedReason: 'no_work',
            errorCode: 'no_work',
            summary: 'Filtered at trigger preflight (0 workspace/sandbox acquisitions)',
        };
    }

    return { admit: true };
}

export type WorkflowOverlapAdmissionResultV1 =
    | Readonly<{ action: 'admit'; preserveScheduleNextRunAt: boolean }>
    | Readonly<{
        action: 'skip';
        state: 'skipped';
        skippedReason: Extract<WorkflowSkippedReasonV1, 'overlap_coalesced'>;
        coalescedFollowUp: boolean;
    }>;

export type WorkflowActiveRunSnapshotV1 = Readonly<{
    runId: string;
    subjectKey?: string | null;
}>;

/**
 * Canonical overlap admission policy for scheduled vs event-driven triggers.
 * - Schedules default to `keep_latest` (coalesce overlapping ticks without stacking runs).
 * - Event triggers default to `queue_all` per distinct subject key (distinct Sentry issues
 *   or PRs never collapse into one, while identical active subject keys coalesce).
 * - `run_now` always admits and preserves the regular schedule's `nextRunAt`.
 */
export function resolveWorkflowOverlapAdmissionV1(params: Readonly<{
    triggerKind: 'schedule' | 'pluginEvent' | 'sessionLifecycle' | 'run_now' | string;
    overlapPolicy?: AutomationOverlapPolicyV1 | null;
    subjectKey?: string | null;
    activeRuns: readonly WorkflowActiveRunSnapshotV1[];
}>): WorkflowOverlapAdmissionResultV1 {
    if (params.triggerKind === 'run_now') {
        return { action: 'admit', preserveScheduleNextRunAt: true };
    }

    const policy = params.overlapPolicy ?? resolveDefaultAutomationOverlapPolicyV1(params.triggerKind);

    if (policy === 'allow_concurrent') {
        return { action: 'admit', preserveScheduleNextRunAt: false };
    }

    if (params.activeRuns.length === 0) {
        return { action: 'admit', preserveScheduleNextRunAt: false };
    }

    if (policy === 'queue_all') {
        // Distinct event subjects run independently; identical active subject keys coalesce.
        if (params.subjectKey !== undefined && params.subjectKey !== null && params.subjectKey.length > 0) {
            const sameSubjectActive = params.activeRuns.some((run) => run.subjectKey === params.subjectKey);
            if (!sameSubjectActive) {
                return { action: 'admit', preserveScheduleNextRunAt: false };
            }
            return {
                action: 'skip',
                state: 'skipped',
                skippedReason: 'overlap_coalesced',
                coalescedFollowUp: false,
            };
        }
        return { action: 'admit', preserveScheduleNextRunAt: false };
    }

    if (policy === 'keep_latest') {
        return {
            action: 'skip',
            state: 'skipped',
            skippedReason: 'overlap_coalesced',
            coalescedFollowUp: true,
        };
    }

    // skip_duplicate
    return {
        action: 'skip',
        state: 'skipped',
        skippedReason: 'overlap_coalesced',
        coalescedFollowUp: false,
    };
}

export type WorkflowObservationFingerprintKeyV1 = Readonly<{
    automationId: string;
    workflowRevision: number;
}>;

export type WorkflowObservationFingerprintClaimResultV1 =
    | Readonly<{ action: 'run'; claimToken: string; bypassedDedupe: boolean }>
    | Readonly<{
        action: 'skip';
        state: 'skipped';
        skippedReason: Extract<WorkflowSkippedReasonV1, 'unchanged'>;
    }>;

interface FingerprintSlot {
    lastCommittedFingerprint: string | null;
    inFlightClaimToken: string | null;
    inFlightFingerprint: string | null;
}

/**
 * Atomic `(workflowRevision, observationFingerprint)` compare-and-claim owner.
 *
 * Commits the fingerprint ONLY after the chosen terminal or accepted handoff so that
 * rejected approvals or failed repairs leave the fingerprint uncommitted and retryable.
 * `"Run again anyway"` (`bypassDedupe: true`) overrides dedupe on demand.
 */
export class WorkflowObservationFingerprintLedgerV1 {
    private readonly slots = new Map<string, FingerprintSlot>();

    private slotKey(key: WorkflowObservationFingerprintKeyV1): string {
        return `${key.automationId}::rev:${key.workflowRevision}`;
    }

    compareAndClaim(params: Readonly<{
        key: WorkflowObservationFingerprintKeyV1;
        fingerprint: string;
        bypassDedupe?: boolean;
    }>): WorkflowObservationFingerprintClaimResultV1 {
        const storageKey = this.slotKey(params.key);
        const slot = this.slots.get(storageKey) ?? {
            lastCommittedFingerprint: null,
            inFlightClaimToken: null,
            inFlightFingerprint: null,
        };

        if (!params.bypassDedupe && slot.lastCommittedFingerprint === params.fingerprint) {
            return {
                action: 'skip',
                state: 'skipped',
                skippedReason: 'unchanged',
            };
        }

        const claimToken = crypto.randomUUID();
        this.slots.set(storageKey, {
            lastCommittedFingerprint: slot.lastCommittedFingerprint,
            inFlightClaimToken: claimToken,
            inFlightFingerprint: params.fingerprint,
        });
        return {
            action: 'run',
            claimToken,
            bypassedDedupe: params.bypassDedupe === true,
        };
    }

    commitAfterAcceptedHandoff(params: Readonly<{
        key: WorkflowObservationFingerprintKeyV1;
        claimToken: string;
    }>): boolean {
        const storageKey = this.slotKey(params.key);
        const slot = this.slots.get(storageKey);
        if (!slot || slot.inFlightClaimToken !== params.claimToken || slot.inFlightFingerprint === null) {
            return false;
        }
        this.slots.set(storageKey, {
            lastCommittedFingerprint: slot.inFlightFingerprint,
            inFlightClaimToken: null,
            inFlightFingerprint: null,
        });
        return true;
    }

    releaseUncommitted(params: Readonly<{
        key: WorkflowObservationFingerprintKeyV1;
        claimToken: string;
    }>): boolean {
        const storageKey = this.slotKey(params.key);
        const slot = this.slots.get(storageKey);
        if (!slot || slot.inFlightClaimToken !== params.claimToken) {
            return false;
        }
        this.slots.set(storageKey, {
            lastCommittedFingerprint: slot.lastCommittedFingerprint,
            inFlightClaimToken: null,
            inFlightFingerprint: null,
        });
        return true;
    }

    readCommittedFingerprint(key: WorkflowObservationFingerprintKeyV1): string | null {
        return this.slots.get(this.slotKey(key))?.lastCommittedFingerprint ?? null;
    }
}
