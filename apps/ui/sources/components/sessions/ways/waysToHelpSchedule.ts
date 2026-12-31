import { deriveAutomationDefinitionDisplayV1 } from '@happier-dev/protocol/automations/automationDefinitionDisplayV1';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { isSessionWorkSuggestionWorkflowV1, readJoinedSessionWorkSuggestionActionV1 } from '@happier-dev/protocol/workflows/builtins/sessionWorkSuggestion';
import {
    WorkflowTriggerAddRequestV1Schema,
    WorkflowTriggerUpdateRequestV1Schema,
    type WorkflowTriggerAddRequestV1,
    type WorkflowTriggerFixedReadReviewV1,
    type WorkflowTriggerSetV1,
    type WorkflowTriggerUpdateRequestV1,
} from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { buildTriggerDefinition, type TriggerWhenValue } from '@/components/workflows/triggers/sessionTriggerForm';
import { buildSimpleScheduleCron } from '@/components/workflows/triggers/triggerSchedule';
import { buildWaysToHelpTarget, type WaysSource } from './waysToHelpRun';

export type WaysWhen = Extract<TriggerWhenValue, { kind: 'schedule' }>;
export type WaysSchedule = Readonly<{ set: WorkflowTriggerSetV1; trigger: Extract<WorkflowTriggerSetV1['triggers'][number], { kind: 'schedule' }> }>;
type WaysTarget = ReturnType<typeof buildWaysToHelpTarget>;

/** The look of one conversation that repeats: the one that is on, else the one turned off last. */
export function findWaysSchedule(sets: readonly WorkflowTriggerSetV1[], sessionId: string): WaysSchedule | null {
    const found: WaysSchedule[] = [];
    for (const set of sets) {
        if (set.scopeSessionId !== sessionId || set.health !== 'available' || set.target?.kind !== 'inline') continue;
        const { definition } = set.target;
        if (!isSessionWorkSuggestionWorkflowV1(definition) && !readJoinedSessionWorkSuggestionActionV1(definition)) continue;
        for (const trigger of set.triggers) if (trigger.kind === 'schedule') found.push({ set, trigger });
    }
    return found.find(isWaysScheduleOn) ?? found[0] ?? null;
}

export function isWaysScheduleOn({ set, trigger }: WaysSchedule): boolean {
    return set.enabled && trigger.enabled;
}

/** What a saved look reads: the work it was asked about, and the connected place beside it. */
export function readWaysScheduleChoice({ set }: WaysSchedule): Readonly<{ itemId: string | null; source: WaysSource | null }> {
    const inputs = set.context?.inputs;
    const actionId = set.target?.kind === 'inline' ? readJoinedSessionWorkSuggestionActionV1(set.target.definition) : undefined;
    const held = isJsonObject(inputs) ? inputs : null;
    return { itemId: typeof held?.itemId === 'string' ? held.itemId : null,
        source: actionId && held?.sourceRead !== undefined ? { actionId, sourceRead: held.sourceRead } : null };
}

export function createWaysWhen(timezone: string): WaysWhen {
    const schedule = { repeat: 'weekly', day: 4, hour: 8, minute: 0 } as const;
    return { kind: 'schedule', schedule, expression: buildSimpleScheduleCron(schedule), timezone };
}

/** Turning it on, or changing it: always with the reads the person has in front of them. */
export function buildWaysScheduleWrite(input: Readonly<{ sessionId: string; name: string; target: WaysTarget; when: WaysWhen; review: WorkflowTriggerFixedReadReviewV1; existing: WaysSchedule | null }>):
    | Readonly<{ kind: 'add'; request: WorkflowTriggerAddRequestV1 }> | Readonly<{ kind: 'update'; request: WorkflowTriggerUpdateRequestV1 }> | null {
    const { sessionId, target: { definition, inputs }, review, existing } = input;
    const trigger = buildTriggerDefinition({ when: input.when, enabled: true, sessionId });
    if (trigger?.kind !== 'schedule') return null;
    const target = { kind: 'inline', definition } as const;
    if (existing) {
        const { enabled, ...schedule } = trigger;
        const request = WorkflowTriggerUpdateRequestV1Schema.safeParse({ automationId: existing.set.automationId, triggerId: existing.trigger.id,
            expectedRevision: existing.set.revision, fixedReadReview: review, patch: { enabled, target, inputs, trigger: schedule, actionApproval: 'automatic' } });
        return request.success ? { kind: 'update', request: request.data } : null;
    }
    const request = WorkflowTriggerAddRequestV1Schema.safeParse({ lifetimeSession: { sessionId }, display: deriveAutomationDefinitionDisplayV1({ title: input.name }),
        target, inputs, trigger, actionApproval: 'automatic', fixedReadReview: review });
    return request.success ? { kind: 'add', request: request.data } : null;
}
