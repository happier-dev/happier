import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import { deriveAutomationOccurrenceKeyV1, type AutomationSessionLifecycleOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AUTOMATION_SESSION_LIFECYCLE_COST_FIELD_V1, snapshotAutomationSessionLifecyclePolicy } from '@happier-dev/protocol/automations/automationSessionLifecycle';
import type { AutomationSessionLifecycleStructuralTrigger } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { resolveRequestFollowEventV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import type { SessionUserActionRequiredOccurrenceV1 } from '@happier-dev/protocol/sessions/userActionRequiredOccurrenceV1';

type SessionLifecycleOccurrence = AutomationSessionLifecycleOccurrenceEvidenceV1;

export function projectSessionLifecycleOccurrenceWithProfile(
    occurrence: SessionLifecycleOccurrence,
    launchProfileId: string | null | undefined,
): SessionLifecycleOccurrence {
    return launchProfileId ? { ...occurrence, facts: { ...occurrence.facts, launchProfileId } } : occurrence;
}

/** Project the committed request owner's delivery intent into lifecycle admission facts. */
export function buildSessionUserActionRequiredLifecycleOccurrence(params: Readonly<{
    sessionId: string;
    occurrence: SessionUserActionRequiredOccurrenceV1;
}>): Extract<SessionLifecycleOccurrence, { event: 'userActionRequired' }> {
    const { occurrence } = params;
    const attentionKind = occurrence.followEvent?.kind === 'needs_you'
        ? occurrence.followEvent.type
        : resolveRequestFollowEventV1({ requestKind: occurrence.requestKind }).type;
    return {
        v: 1, kind: 'sessionLifecycle', event: 'userActionRequired', sourceSessionId: params.sessionId,
        sourceTurnId: occurrence.sourceTurnId, requestId: occurrence.requestId,
        requestKind: occurrence.requestKind, occurredAt: occurrence.occurredAt,
        facts: { attentionKind },
    };
}

/** The cost event is identified by the amount selected on this trigger, not by the observed spend. */
export function deriveSessionLifecycleOccurrenceKey(params: Readonly<{
    triggerId: string;
    filter: AutomationSessionLifecycleStructuralTrigger["filter"];
    occurrence: SessionLifecycleOccurrence;
}>): string {
    let { occurrence } = params;
    if (occurrence.event === "costThresholdReached") {
        let thresholdUsd = 0;
        for (const clause of params.filter?.all ?? []) {
            if (clause.field === AUTOMATION_SESSION_LIFECYCLE_COST_FIELD_V1 && (clause.op === "gt" || clause.op === "gte")) {
                // All clauses must match, so the largest lower bound sets the amount.
                thresholdUsd = Math.max(thresholdUsd, Number(clause.value));
            }
        }
        if (thresholdUsd > 0) occurrence = { ...occurrence, signalId: `session-cost:${thresholdUsd}` };
    }
    return deriveAutomationOccurrenceKeyV1({ triggerId: params.triggerId, evidence: occurrence });
}

export function buildLifecycleCause(params: Readonly<{
    triggerId: string;
    triggerRevision: number;
    definition: AutomationSessionLifecycleStructuralTrigger;
    occurrence: SessionLifecycleOccurrence;
    sourceProjectId?: string | null;
}>) {
    const { occurrence } = params;
    const normalizedSourceProjectId = typeof params.sourceProjectId === "string" && params.sourceProjectId.trim().length > 0
        ? params.sourceProjectId.trim()
        : undefined;
    const cause = AutomationRunCauseSchema.parse({
        kind: "trigger",
        triggerId: params.triggerId,
        triggerRevision: params.triggerRevision,
        triggerKind: "sessionLifecycle",
        occurrenceKey: deriveSessionLifecycleOccurrenceKey({ triggerId: params.triggerId, filter: params.definition.filter, occurrence }),
        occurredAt: occurrence.occurredAt,
        evidence: {
            event: occurrence.event,
            sourceSessionId: occurrence.sourceSessionId,
            ...(occurrence.event === "sessionArchived" && occurrence.originRunId !== undefined
                ? { originRunId: occurrence.originRunId } : {}),
            ...("sourceTurnId" in occurrence && occurrence.sourceTurnId !== undefined
                ? { sourceTurnId: occurrence.sourceTurnId } : {}),
            ...(occurrence.event === "userActionRequired"
                ? {
                    requestId: occurrence.requestId,
                    requestKind: occurrence.requestKind,
                    ...(occurrence.facts?.attentionKind !== undefined
                        ? { attentionKind: occurrence.facts.attentionKind }
                        : {}),
                    ...(normalizedSourceProjectId !== undefined
                        ? { sourceProjectId: normalizedSourceProjectId }
                        : {}),
                }
                : {}),
            policy: snapshotAutomationSessionLifecyclePolicy(params.definition.policy),
        },
    });
    if (cause.kind !== "trigger" || cause.triggerKind !== "sessionLifecycle") {
        throw new Error("Session lifecycle cause codec returned the wrong cause arm");
    }
    return cause;
}
