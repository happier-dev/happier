import { readAutomationCalendarInputTime } from '@happier-dev/protocol/automations/automationSchedule';
import { decodeStoredText } from '@/storage/storedContent';
import { MAX_AUTOMATION_OCCURRED_AT_MS } from '@happier-dev/protocol/automations/automationOccurredAtV1';
import {
    AUTOMATION_SESSION_LIFECYCLE_MAX_MATCH_COUNT,
    AUTOMATION_SESSION_LIFECYCLE_SIGNAL_EVENTS_V1,
} from '@happier-dev/protocol/automations/automationSessionLifecycle';
import {
    AutomationRunCauseSchema,
    type AutomationRunAdmissionCause,
    type AutomationRunCause,
} from '@happier-dev/protocol/automations/run-cause';
import type { Prisma } from "@prisma/client";

import { automationRunCauseSelect, automationRunItemSelect } from "./automationPersistenceSelect";
import type { AutomationRunItem } from "./automationTypes";

/**
 * The decoder's row contract, derived from the canonical cause column set so a
 * read that omits one cause column cannot reach the decoder.
 */
export type CauseRow = Prisma.AutomationRunGetPayload<{
    select: typeof automationRunCauseSelect;
}>;

export type AutomationCauseRow = CauseRow & Readonly<{
    originKind: "automation";
    causeKind: NonNullable<CauseRow["causeKind"]>;
}>;

type StoredAutomationRunRow = Prisma.AutomationRunGetPayload<{
    select: typeof automationRunItemSelect;
}>;

/** The canonical physical-row origin correspondence guard. */
export function isAutomationCauseRow<T extends Readonly<{
    originKind: string;
    automationId?: string | null;
    causeKind: CauseRow["causeKind"];
}>>(row: T): row is T & Readonly<{
    originKind: "automation";
    automationId: string;
    causeKind: NonNullable<CauseRow["causeKind"]>;
}> {
    return row.originKind === "automation"
        && row.automationId !== null
        && row.automationId !== undefined
        && row.causeKind !== null;
}

/**
 * Projects a generalized physical Run row into the Automation-only domain.
 * The database correspondence constraint is rechecked at this read boundary;
 * direct Workflow rows remain owned by the Workflow service.
 */
export function projectAutomationOriginRun(row: StoredAutomationRunRow): AutomationRunItem | null {
    if (!isAutomationCauseRow(row)) return null;
    const { resultEnvelopeBytes, ...run } = row;
    return { ...run, resultEnvelope: decodeStoredText(row.resultEnvelope, resultEnvelopeBytes) } as AutomationRunItem;
}

const OCCURRENCE_KEY_V1_RE = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const SOURCE_SELECTOR_UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PLUGIN_ID_RE = /^(?!.*(?:^|\.)(?:__proto__|constructor|prototype)(?:\.|$))[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const PLUGIN_LOCAL_ID_RE = /^[a-z0-9]+(?:[-/][a-z0-9]+)*$/;
const ASCII_PRINTABLE_RE = /^[\x21-\x7e]+$/;
const SESSION_LIFECYCLE_TURN_EVENT_SET = new Set<string>([
    "parentTurnStarted",
    "parentTurnCompleted",
    "parentTurnFailed",
    "parentTurnCancelled",
    "turnCommitted",
]);
const SESSION_LIFECYCLE_SIGNAL_EVENT_SET = new Set<string>(AUTOMATION_SESSION_LIFECYCLE_SIGNAL_EVENTS_V1);
const SESSION_LIFECYCLE_REQUEST_KIND_SET = new Set<string>(["permission", "user_action"]);
const SESSION_LIFECYCLE_ATTENTION_KIND_SET = new Set<string>(["decision", "approval", "blocked"]);

function hasExactOwnKeyCount(value: object, expectedKeys: number): boolean {
    let count = 0;
    for (const key in value) {
        if (Object.hasOwn(value, key)) {
            count += 1;
            if (count > expectedKeys) return false;
        }
    }
    return count === expectedKeys;
}

function isPlainRecordWithKeyCount(value: unknown, expectedKeys: number): value is Readonly<Record<string, unknown>> {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return (proto === Object.prototype || proto === null) && hasExactOwnKeyCount(value, expectedKeys);
}

function isCanonicalOccurredAt(value: unknown): value is number {
    return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_AUTOMATION_OCCURRED_AT_MS;
}

function isCanonicalTriggerRevision(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isCanonicalIdentifier(value: unknown): value is string {
    return typeof value === "string" && value.length >= 1 && value.length <= 191 && value.trim() === value;
}

function isCanonicalAsciiWorkflowRunId(value: unknown): value is string {
    return typeof value === "string" && value.length >= 1 && value.length <= 191 && ASCII_PRINTABLE_RE.test(value);
}

function isCanonicalOccurrenceKey(value: unknown): value is string {
    return typeof value === "string" && value.length === 43 && OCCURRENCE_KEY_V1_RE.test(value);
}

function isCanonicalSourceSelectorId(value: unknown): value is string {
    return typeof value === "string" && value.length === 36 && SOURCE_SELECTOR_UUID_V4_RE.test(value);
}

function isCanonicalPluginId(value: unknown): value is string {
    return typeof value === "string" && value.length >= 3 && value.length <= 256 && PLUGIN_ID_RE.test(value);
}

function isCanonicalPluginLocalId(value: unknown): value is string {
    return typeof value === "string" && value.length >= 1 && value.length <= 256 && PLUGIN_LOCAL_ID_RE.test(value);
}

function isCanonicalSessionLifecyclePolicy(value: unknown): boolean {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return false;
    const record = value as Readonly<Record<string, unknown>>;
    if (record.kind === "currentTurn" || record.kind === "firstMatch" || record.kind === "everyMatch") {
        return hasExactOwnKeyCount(record, 1);
    }
    if (record.kind === "nextMatches") {
        return hasExactOwnKeyCount(record, 2)
            && typeof record.count === "number"
            && Number.isInteger(record.count)
            && record.count >= 1
            && record.count <= AUTOMATION_SESSION_LIFECYCLE_MAX_MATCH_COUNT;
    }
    return false;
}

function isCanonicalSessionLifecycleEvidence(value: unknown): boolean {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return false;
    const record = value as Readonly<Record<string, unknown>>;
    const event = record.event;
    if (typeof event !== "string" || !isCanonicalIdentifier(record.sourceSessionId) || !isCanonicalSessionLifecyclePolicy(record.policy)) {
        return false;
    }
    if (SESSION_LIFECYCLE_TURN_EVENT_SET.has(event)) {
        return hasExactOwnKeyCount(record, 4) && isCanonicalIdentifier(record.sourceTurnId);
    }
    if (event === "sessionStarted") {
        return hasExactOwnKeyCount(record, 3);
    }
    if (event === "sessionArchived") {
        if (Object.hasOwn(record, "originRunId")) {
            return hasExactOwnKeyCount(record, 4) && isCanonicalAsciiWorkflowRunId(record.originRunId);
        }
        return hasExactOwnKeyCount(record, 3);
    }
    if (event === "userActionRequired") {
        if (!isCanonicalIdentifier(record.sourceTurnId)
            || !isCanonicalIdentifier(record.requestId)
            || typeof record.requestKind !== "string"
            || !SESSION_LIFECYCLE_REQUEST_KIND_SET.has(record.requestKind)) {
            return false;
        }
        const hasAttentionKind = Object.hasOwn(record, "attentionKind");
        const hasSourceProjectId = Object.hasOwn(record, "sourceProjectId");
        if (hasAttentionKind && (typeof record.attentionKind !== "string"
            || !SESSION_LIFECYCLE_ATTENTION_KIND_SET.has(record.attentionKind))) {
            return false;
        }
        if (hasSourceProjectId && !isCanonicalIdentifier(record.sourceProjectId)) return false;
        return hasExactOwnKeyCount(record, 6 + Number(hasAttentionKind) + Number(hasSourceProjectId));
    }
    if (SESSION_LIFECYCLE_SIGNAL_EVENT_SET.has(event)) {
        if (Object.hasOwn(record, "sourceTurnId")) {
            return hasExactOwnKeyCount(record, 4) && isCanonicalIdentifier(record.sourceTurnId);
        }
        return hasExactOwnKeyCount(record, 3);
    }
    return false;
}

function isCanonicalRunLifecycleSource(value: unknown): boolean {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return false;
    const record = value as Readonly<Record<string, unknown>>;
    if (record.kind === "workflow_run") {
        return hasExactOwnKeyCount(record, 2) && isCanonicalIdentifier(record.runId);
    }
    if (record.kind === "execution_run") {
        if (Object.hasOwn(record, "observation")) return false;
        if (!isCanonicalIdentifier(record.machineId) || !isCanonicalIdentifier(record.runId)) return false;
        if (Object.hasOwn(record, "sessionId")) {
            return hasExactOwnKeyCount(record, 4) && isCanonicalIdentifier(record.sessionId);
        }
        return hasExactOwnKeyCount(record, 3);
    }
    return false;
}

function isCanonicalRunLifecycleEvidence(value: unknown): boolean {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return false;
    const record = value as Readonly<Record<string, unknown>>;
    if ((record.condition !== "terminal" && record.condition !== "needs_attention")
        || !isCanonicalTriggerRevision(record.sourceRevision)
        || !isCanonicalRunLifecycleSource(record.source)) {
        return false;
    }
    if (Object.hasOwn(record, "originRunId")) {
        return hasExactOwnKeyCount(record, 4) && isCanonicalIdentifier(record.originRunId);
    }
    return hasExactOwnKeyCount(record, 3);
}

/**
 * Fail-closed fast path for canonical AutomationRunCause objects. Any untrimmed
 * string, extra key, action arm, non-ASCII workflow ID, or malformed input
 * falls back to the canonical Zod union schema unchanged.
 */
function parseCanonicalAutomationRunCause(candidate: unknown): AutomationRunAdmissionCause | null {
    if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate)) return null;
    const proto = Object.getPrototypeOf(candidate);
    if (proto !== Object.prototype && proto !== null) return null;
    const record = candidate as Readonly<Record<string, unknown>>;
    if (record.kind === "manual") {
        return hasExactOwnKeyCount(record, 2) && isCanonicalOccurredAt(record.invokedAt)
            ? record as unknown as AutomationRunAdmissionCause
            : null;
    }
    if (record.kind === "conversation") {
        if (!isCanonicalOccurrenceKey(record.occurrenceKey) || !isCanonicalOccurredAt(record.occurredAt)) return null;
        if (Object.hasOwn(record, "triggerId")) {
            return hasExactOwnKeyCount(record, 4) && isCanonicalIdentifier(record.triggerId)
                ? record as unknown as AutomationRunAdmissionCause
                : null;
        }
        return hasExactOwnKeyCount(record, 3) ? record as unknown as AutomationRunAdmissionCause : null;
    }
    if (record.kind !== "trigger") return null;
    if (!hasExactOwnKeyCount(record, 7)
        || !isCanonicalIdentifier(record.triggerId)
        || !isCanonicalTriggerRevision(record.triggerRevision)
        || !isCanonicalOccurrenceKey(record.occurrenceKey)
        || !isCanonicalOccurredAt(record.occurredAt)) {
        return null;
    }
    if (record.triggerKind === "schedule") {
        return isPlainRecordWithKeyCount(record.evidence, 1)
            && isCanonicalOccurredAt(record.evidence.scheduledFor)
            ? record as unknown as AutomationRunAdmissionCause
            : null;
    }
    if (record.triggerKind === "pluginEvent") {
        return isPlainRecordWithKeyCount(record.evidence, 2)
            && isCanonicalSourceSelectorId(record.evidence.sourceSelectorId)
            && isPlainRecordWithKeyCount(record.evidence.eventRef, 2)
            && isCanonicalPluginId(record.evidence.eventRef.pluginId)
            && isCanonicalPluginLocalId(record.evidence.eventRef.localId)
            ? record as unknown as AutomationRunAdmissionCause
            : null;
    }
    if (record.triggerKind === "sessionLifecycle") {
        return isCanonicalSessionLifecycleEvidence(record.evidence)
            ? record as unknown as AutomationRunAdmissionCause
            : null;
    }
    if (record.triggerKind === "runLifecycle") {
        return isCanonicalRunLifecycleEvidence(record.evidence)
            ? record as unknown as AutomationRunAdmissionCause
            : null;
    }
    return null;
}

function parseAutomationRunCause(candidate: unknown): AutomationRunCause {
    return parseCanonicalAutomationRunCause(candidate) ?? AutomationRunCauseSchema.parse(candidate);
}

function required<T>(value: T | null, field: string): T {
    if (value === null) throw new Error(`Automation Run cause has no ${field}`);
    return value;
}

function checkStoredScheduleTimezone(timezone: string | null): string | null {
    // The schedule owner resolves the occurrence zone; the row retains its spelling.
    if (timezone !== null && !isCanonicalIdentifier(timezone)) {
        throw new Error("Automation Run cause has invalid causeScheduleTimezone");
    }
    return timezone;
}

/** The sole physical-row to immutable cause decoder. */
export function decodeAutomationRunCause(row: AutomationCauseRow): AutomationRunCause;
export function decodeAutomationRunCause(row: CauseRow): AutomationRunCause | null;
export function decodeAutomationRunCause(row: CauseRow): AutomationRunCause | null {
    if (row.originKind === "direct") return null;
    if (row.originKind !== "automation" || row.causeKind === null) {
        throw new Error("Automation Run has invalid origin correspondence");
    }
    if (row.causeKind === "manual") {
        checkStoredScheduleTimezone(row.causeScheduleTimezone);
        return parseAutomationRunCause({
            kind: "manual",
            invokedAt: (row.causeOccurredAt ?? row.createdAt).getTime(),
        });
    }
    if (row.causeKind === "conversation") {
        return parseAutomationRunCause({
            kind: "conversation",
            ...(row.triggerId === null ? {} : { triggerId: row.triggerId }),
            occurrenceKey: required(row.occurrenceKey, "occurrenceKey"),
            occurredAt: required(row.causeOccurredAt, "causeOccurredAt").getTime(),
        });
    }

    const common = {
        kind: "trigger" as const,
        triggerId: required(row.triggerId, "triggerId"),
        triggerRevision: required(row.causeTriggerRevision, "causeTriggerRevision"),
        occurrenceKey: required(row.occurrenceKey, "occurrenceKey"),
        occurredAt: required(row.causeOccurredAt, "causeOccurredAt").getTime(),
    };
    if (row.causeTriggerKind === "schedule") {
        const timezone = checkStoredScheduleTimezone(row.causeScheduleTimezone);
        return parseAutomationRunCause({
            ...common,
            triggerKind: "schedule",
            evidence: { scheduledFor: required(row.causeScheduledFor, "causeScheduledFor").getTime(),
                ...(timezone === null ? {} : { timezone }) },
        });
    }
    if (row.causeTriggerKind === "pluginEvent") {
        return parseAutomationRunCause({
            ...common,
            triggerKind: "pluginEvent",
            evidence: {
                eventRef: {
                    pluginId: required(row.causeEventPluginId, "causeEventPluginId"),
                    localId: required(row.causeEventLocalId, "causeEventLocalId"),
                },
                sourceSelectorId: required(row.causeSourceSelectorId, "causeSourceSelectorId"),
            },
        });
    }
    if (row.causeTriggerKind === "sessionLifecycle") {
        const policyKind = required(
            row.causeSessionLifecyclePolicyKind,
            "causeSessionLifecyclePolicyKind",
        );
        const policy = policyKind === "nextMatches"
            ? {
                kind: policyKind,
                count: required(
                    row.causeSessionLifecycleConfiguredCount,
                    "causeSessionLifecycleConfiguredCount",
                ),
            } as const
            : { kind: policyKind } as const;
        const event = required(
            row.causeSessionLifecycleEvent,
            "causeSessionLifecycleEvent",
        );
        const isSignalEvent = SESSION_LIFECYCLE_SIGNAL_EVENT_SET.has(event);
        return parseAutomationRunCause({
            ...common,
            triggerKind: "sessionLifecycle",
            evidence: {
                event,
                sourceSessionId: required(row.causeSourceSessionId, "causeSourceSessionId"),
                ...(event === "sessionArchived" && row.causeOriginRunId !== null
                    ? { originRunId: row.causeOriginRunId } : {}),
                ...(event === "sessionStarted" || event === "sessionArchived"
                    ? {}
                    : isSignalEvent
                        ? (row.causeSourceTurnId !== null ? { sourceTurnId: row.causeSourceTurnId } : {})
                        : { sourceTurnId: required(row.causeSourceTurnId, "causeSourceTurnId") }),
                ...(event === "userActionRequired"
                    ? {
                        requestId: required(
                            row.causeSessionLifecycleRequestId,
                            "causeSessionLifecycleRequestId",
                        ),
                        requestKind: required(
                            row.causeSessionLifecycleRequestKind,
                            "causeSessionLifecycleRequestKind",
                        ),
                        ...(row.causeSessionLifecycleAttentionKind !== null
                            ? { attentionKind: row.causeSessionLifecycleAttentionKind }
                            : {}),
                        ...(row.causeSourceProjectId !== null
                            ? { sourceProjectId: row.causeSourceProjectId } : {}),
                    }
                    : {}),
                policy,
            },
        });
    }
    if (row.causeTriggerKind === "runLifecycle") {
        return parseAutomationRunCause({ ...common, triggerKind: "runLifecycle",
            evidence: JSON.parse(required(row.causeRunLifecycleEvidenceJson, "causeRunLifecycleEvidenceJson")) });
    }
    if (row.causeTriggerKind === "action") {
        return AutomationRunCauseSchema.parse({ ...common, triggerKind: "action",
            evidence: JSON.parse(required(row.causeActionEvidenceJson, "causeActionEvidenceJson")) });
    }
    throw new Error("Automation trigger cause has no valid trigger kind");
}

/**
 * The one durable-cause to retained-V2 frozen-origin projection. The released
 * V2 seam reads this mapping wherever it must name a Run's predecessor origin;
 * no caller keeps a private copy of the decision.
 */
export function retainedV2OriginKindForRun(run: CauseRow): "scheduled" | "manual" | undefined {
    const cause = decodeAutomationRunCause(run);
    if (cause === null) return undefined;
    if (cause.kind === "manual") return "manual";
    return cause.kind === "trigger" && cause.triggerKind === "schedule"
        ? "scheduled"
        : undefined;
}

/** The immutable cause projection used for both Run insertion and stored-row equality. */
export function encodeAutomationRunCause(causeInput: AutomationRunCause, scheduleTimezone: string | null = null) {
    const cause = parseAutomationRunCause(causeInput);
    if (scheduleTimezone !== null && readAutomationCalendarInputTime(cause) === undefined) {
        throw new Error("Only a schedule or manual cause can store causeScheduleTimezone");
    }
    const causeScheduleTimezone = checkStoredScheduleTimezone(scheduleTimezone);
    if (cause.kind === "manual") {
        return {
            triggerId: null,
            causeKind: "manual" as const,
            causeTriggerKind: null,
            causeTriggerRevision: null,
            causeOccurredAt: new Date(cause.invokedAt),
            causeEventPluginId: null,
            causeEventLocalId: null,
            causeScheduledFor: null,
            causeScheduleTimezone,
            causeSessionLifecycleEvent: null,
            causeSourceSessionId: null,
            causeSourceTurnId: null,
            causeSourceProjectId: null,
            causeRunLifecycleEvidenceJson: null,
            causeActionEvidenceJson: null,
            causeOriginRunId: null,
            causeSessionLifecycleRequestId: null,
            causeSessionLifecycleRequestKind: null,
            causeSessionLifecycleAttentionKind: null,
            causeSessionLifecyclePolicyKind: null,
            causeSessionLifecycleConfiguredCount: null,
            occurrenceKey: null,
            causeSourceSelectorId: null,
        };
    }
    if (cause.kind === "conversation") {
        return {
            triggerId: cause.triggerId ?? null,
            causeKind: "conversation" as const,
            causeTriggerKind: null,
            causeTriggerRevision: null,
            causeOccurredAt: new Date(cause.occurredAt),
            causeEventPluginId: null,
            causeEventLocalId: null,
            causeScheduledFor: null,
            causeScheduleTimezone: null,
            causeSessionLifecycleEvent: null,
            causeSourceSessionId: null,
            causeSourceTurnId: null,
            causeSourceProjectId: null,
            causeRunLifecycleEvidenceJson: null,
            causeActionEvidenceJson: null,
            causeOriginRunId: null,
            causeSessionLifecycleRequestId: null,
            causeSessionLifecycleRequestKind: null,
            causeSessionLifecycleAttentionKind: null,
            causeSessionLifecyclePolicyKind: null,
            causeSessionLifecycleConfiguredCount: null,
            occurrenceKey: cause.occurrenceKey,
            causeSourceSelectorId: null,
        };
    }
    return {
        triggerId: cause.triggerId,
        causeKind: "trigger" as const,
        causeTriggerKind: cause.triggerKind,
        causeTriggerRevision: cause.triggerRevision,
        causeRunLifecycleEvidenceJson: cause.triggerKind === "runLifecycle" ? JSON.stringify(cause.evidence) : null,
        causeActionEvidenceJson: cause.triggerKind === "action" ? JSON.stringify(cause.evidence) : null,
        causeOriginRunId: cause.triggerKind === "sessionLifecycle" && cause.evidence.event === "sessionArchived"
            ? cause.evidence.originRunId ?? null : null,
        causeOccurredAt: new Date(cause.occurredAt),
        causeScheduledFor: cause.triggerKind === "schedule" ? new Date(cause.evidence.scheduledFor) : null,
        causeScheduleTimezone,
        causeEventPluginId: cause.triggerKind === "pluginEvent"
            ? cause.evidence.eventRef.pluginId
            : null,
        causeEventLocalId: cause.triggerKind === "pluginEvent"
            ? cause.evidence.eventRef.localId
            : null,
        causeSessionLifecycleEvent: cause.triggerKind === "sessionLifecycle"
            ? cause.evidence.event
            : null,
        causeSourceSessionId: cause.triggerKind === "sessionLifecycle"
            ? cause.evidence.sourceSessionId
            : null,
        causeSourceTurnId: cause.triggerKind === "sessionLifecycle"
            && "sourceTurnId" in cause.evidence
            && cause.evidence.sourceTurnId !== undefined
            ? cause.evidence.sourceTurnId
            : null,
        causeSourceProjectId: cause.triggerKind === "sessionLifecycle"
            && cause.evidence.event === "userActionRequired"
            ? cause.evidence.sourceProjectId ?? null
            : null,
        causeSessionLifecycleRequestId: cause.triggerKind === "sessionLifecycle"
            && cause.evidence.event === "userActionRequired"
            ? cause.evidence.requestId
            : null,
        causeSessionLifecycleRequestKind: cause.triggerKind === "sessionLifecycle"
            && cause.evidence.event === "userActionRequired"
            ? cause.evidence.requestKind
            : null,
        causeSessionLifecycleAttentionKind: cause.triggerKind === "sessionLifecycle"
            && cause.evidence.event === "userActionRequired"
            ? cause.evidence.attentionKind ?? null
            : null,
        causeSessionLifecyclePolicyKind: cause.triggerKind === "sessionLifecycle"
            ? cause.evidence.policy.kind
            : null,
        causeSessionLifecycleConfiguredCount: cause.triggerKind === "sessionLifecycle"
            && cause.evidence.policy.kind === "nextMatches"
            ? cause.evidence.policy.count
            : null,
        occurrenceKey: cause.occurrenceKey,
        causeSourceSelectorId: cause.triggerKind === "pluginEvent"
            ? cause.evidence.sourceSelectorId
            : null,
    };
}
