import {
    AutomationEventFilterV1Schema,
    type AutomationEventFilterV1,
} from '@happier-dev/protocol/automations/automationEventFilterV1';
import { evaluateAutomationEventFilterV1 } from '@happier-dev/protocol/automations/automationEventV1';
import {
    AutomationOverlapPolicyV1Schema,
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

export type ScheduleTriggerPolicyV1 = Readonly<{
    preflightFilter?: AutomationEventFilterV1;
    overlapPolicy?: AutomationOverlapPolicyV1;
}>;

/**
 * Encodes schedule policy for a write or semantic replay. An existing null
 * envelope keeps the predecessor's one-open behavior when neither field is
 * supplied. New schedules use the current default.
 */
export function encodeScheduleTriggerPolicyEnvelopeV1(policy: Readonly<{
    preflightFilter?: AutomationEventFilterV1 | null;
    overlapPolicy?: AutomationOverlapPolicyV1 | null;
}>, existingEnvelope?: string | null): string | null {
    const preflightFilter = policy.preflightFilter ?? undefined;
    const overlapPolicy = policy.overlapPolicy
        ?? (existingEnvelope === null && preflightFilter === undefined
            ? undefined
            : resolveDefaultAutomationOverlapPolicyV1('schedule'));
    if (preflightFilter === undefined && overlapPolicy === undefined) {
        return null;
    }
    return JSON.stringify({
        v: 1,
        ...(preflightFilter !== undefined ? { preflightFilter } : {}),
        ...(overlapPolicy !== undefined ? { overlapPolicy } : {}),
    });
}

/**
 * Decodes persisted schedule `preflightFilter` and `overlapPolicy` from
 * `AutomationTrigger.schedulePolicyEnvelope`. Invalid or absent envelopes return `{}`.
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
        const preflightParsed = record.preflightFilter !== undefined
            ? AutomationEventFilterV1Schema.safeParse(record.preflightFilter)
            : null;
        const overlapParsed = record.overlapPolicy !== undefined
            ? AutomationOverlapPolicyV1Schema.safeParse(record.overlapPolicy)
            : null;
        return {
            ...(preflightParsed?.success ? { preflightFilter: preflightParsed.data } : {}),
            ...(overlapParsed?.success ? { overlapPolicy: overlapParsed.data } : {}),
        };
    } catch {
        return {};
    }
}
