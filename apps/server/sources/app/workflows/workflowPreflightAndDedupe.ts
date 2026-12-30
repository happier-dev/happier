import {
    AutomationOverlapPolicyV1Schema,
    resolveAutomationScheduleOverlapPolicy,
    resolveDefaultAutomationOverlapPolicyV1,
    type AutomationOverlapPolicyV1,
} from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { AutomationOnceScheduleSchema } from '@happier-dev/protocol/automations/automationSchedule';
import type { WorkflowSkippedReasonV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

export type WorkflowOverlapAdmissionResultV1 = Readonly<{
    queuedRunDisposition: 'keep' | 'replace';
}> & (
    | Readonly<{ action: 'admit'; preserveScheduleNextRunAt: boolean }>
    | Readonly<{
        action: 'skip';
        state: 'skipped';
        skippedReason: Extract<WorkflowSkippedReasonV1, 'overlap_coalesced'>;
        coalescedFollowUp: boolean;
    }>);

export type WorkflowActiveRunSnapshotV1 = Readonly<{
    runId: string;
    subjectKey?: string | null;
}>;

/**
 * Canonical overlap admission policy for scheduled vs event-driven triggers.
 * - Schedules default to `keep_latest` (coalesce overlapping ticks without stacking runs).
 * - Event triggers default to `queue_all`. They coalesce repeated subjects unless each occurrence is admitted independently.
 * - `run_now` always admits and preserves the regular schedule's `nextRunAt`.
 */
export function resolveWorkflowOverlapAdmissionV1(params: Readonly<{
    triggerKind: 'schedule' | 'pluginEvent' | 'sessionLifecycle' | 'run_now' | string;
    overlapPolicy?: AutomationOverlapPolicyV1 | null;
    scopeSessionId?: string | null;
    subjectKey?: string | null;
    distinctOccurrence?: boolean;
    activeRuns: readonly WorkflowActiveRunSnapshotV1[];
}>): WorkflowOverlapAdmissionResultV1 {
    if (params.triggerKind === 'run_now') {
        return { action: 'admit', preserveScheduleNextRunAt: true, queuedRunDisposition: 'keep' };
    }

    const policy = params.overlapPolicy ?? resolveDefaultAutomationOverlapPolicyV1(params.triggerKind);
    // Schedule dates and admitted distinct Event occurrences each keep their own queued Run.
    if (policy === 'queue_all' && (params.triggerKind === 'schedule' || params.distinctOccurrence)) {
        return { action: 'admit', preserveScheduleNextRunAt: false, queuedRunDisposition: 'keep' };
    }

    // Scoped automatic firings retain only the latest pending occurrence unless
    // admission identified a distinct Event subject. Admission policy still
    // decides whether this occurrence is admitted or coalesced below.
    const queuedRunDisposition = policy === 'keep_latest'
        || (params.scopeSessionId != null && (params.triggerKind === 'schedule' || !params.subjectKey))
        ? 'replace' : 'keep';

    if (policy === 'allow_concurrent') {
        return { action: 'admit', preserveScheduleNextRunAt: false, queuedRunDisposition };
    }

    if (params.activeRuns.length === 0) {
        return { action: 'admit', preserveScheduleNextRunAt: false, queuedRunDisposition };
    }

    if (policy === 'queue_all') {
        // Distinct event subjects run independently; identical active subject keys coalesce.
        if (params.subjectKey !== undefined && params.subjectKey !== null && params.subjectKey.length > 0) {
            const sameSubjectActive = params.activeRuns.some((run) => run.subjectKey === params.subjectKey);
            if (!sameSubjectActive) {
                return { action: 'admit', preserveScheduleNextRunAt: false, queuedRunDisposition };
            }
            return {
                action: 'skip',
                state: 'skipped',
                skippedReason: 'overlap_coalesced',
                coalescedFollowUp: false,
                queuedRunDisposition,
            };
        }
        return { action: 'admit', preserveScheduleNextRunAt: false, queuedRunDisposition };
    }

    if (policy === 'keep_latest') {
        return {
            action: 'skip',
            state: 'skipped',
            skippedReason: 'overlap_coalesced',
            coalescedFollowUp: true,
            queuedRunDisposition,
        };
    }

    // skip_duplicate
    return {
        action: 'skip',
        state: 'skipped',
        skippedReason: 'overlap_coalesced',
        coalescedFollowUp: false,
        queuedRunDisposition,
    };
}

export type ScheduleTriggerPolicyV1 = Readonly<{
    overlapPolicy?: AutomationOverlapPolicyV1;
    pausedUntil?: number;
    pausedIntervalAnchor?: number;
}>;

/**
 * Encodes schedule policy for a write or semantic replay. An existing null
 * envelope keeps the predecessor's one-open behavior when no policy is
 * supplied. New schedules use the current overlap default.
 */
export function encodeScheduleTriggerPolicyEnvelopeV1(policy: Readonly<{
    overlapPolicy?: AutomationOverlapPolicyV1 | null;
    pausedUntil?: number | null;
    pausedIntervalAnchor?: number | null;
}>, existingEnvelope?: string | null): string | null {
    const existing = decodeScheduleTriggerPolicyEnvelopeV1(existingEnvelope);
    const retainsLegacyOverlap = existingEnvelope === null
        || (existing.pausedUntil !== undefined && existing.overlapPolicy === undefined);
    const overlapPolicy = resolveAutomationScheduleOverlapPolicy(policy.overlapPolicy, retainsLegacyOverlap);
    const pausedUntil = policy.pausedUntil === undefined ? existing.pausedUntil : policy.pausedUntil;
    if (pausedUntil == null) return overlapPolicy === undefined ? null : JSON.stringify({ v: 1, overlapPolicy });
    const pausedIntervalAnchor = policy.pausedIntervalAnchor === undefined ? existing.pausedIntervalAnchor : policy.pausedIntervalAnchor;
    return JSON.stringify({ v: 1, overlapPolicy: overlapPolicy ?? null, pausedUntil,
        ...(pausedIntervalAnchor == null ? {} : { pausedIntervalAnchor }) });
}

/**
 * Decodes the closed schedule policy envelope. Invalid or absent envelopes return `{}`.
 */
export function decodeScheduleTriggerPolicyEnvelopeV1(
    raw: string | null | undefined,
): ScheduleTriggerPolicyV1 {
    if (typeof raw !== 'string' || raw.trim().length === 0) {
        return {};
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            return {};
        }
        const record = parsed as Record<string, unknown>;
        if (record.v !== 1) return {};
        const overlap = AutomationOverlapPolicyV1Schema.safeParse(record.overlapPolicy);
        if (Object.keys(record).length === 2) return overlap.success ? { overlapPolicy: overlap.data } : {};
        const hasIntervalAnchor = 'pausedIntervalAnchor' in record;
        if (Object.keys(record).length !== (hasIntervalAnchor ? 4 : 3) || (!overlap.success && record.overlapPolicy !== null)) return {};
        const timestamp = AutomationOnceScheduleSchema.shape.scheduledAt;
        const pausedUntil = timestamp.safeParse(record.pausedUntil);
        const pausedIntervalAnchor = hasIntervalAnchor ? timestamp.safeParse(record.pausedIntervalAnchor) : undefined;
        if (!pausedUntil.success || pausedIntervalAnchor?.success === false) return {};
        return {
            ...(overlap.success ? { overlapPolicy: overlap.data } : {}),
            pausedUntil: pausedUntil.data,
            ...(pausedIntervalAnchor ? { pausedIntervalAnchor: pausedIntervalAnchor.data } : {}),
        };
    } catch {
        return {};
    }
}
