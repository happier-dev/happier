import { deriveAutomationDefinitionDisplayV1 } from '@happier-dev/protocol/automations/automationDefinitionDisplayV1';
import {
    WorkflowTriggerAddRequestV1Schema,
    WorkflowTriggerUpdateRequestV1Schema,
    type WorkflowTriggerSetV1,
} from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { presentReturnedResult, readReturnedArtifactReference } from '@/components/results/returnedResult';
import type { ReturnedResultRow } from '@/components/results/useReturnedResults';
import { arePluginContributionIdentitiesEqual } from '@/sync/domains/automations/pluginEventAutomationCurrentness';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { addWorkflowTrigger, updateWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';

import { isFollowedEvent } from '../checks/eventCheck';
import { buildTriggerDefinition, readTriggerWhen, type TriggerWhenValue } from '../triggers/sessionTriggerForm';
import { resolvePluginTriggerGlyph } from '../triggers/triggerEventGroups';
import { readWorkflowTriggerStartId, type WorkflowTriggerEventOption } from '../triggers/workflowTriggerStarts';
import { buildRepeatEventPromptDefinition, type RepeatResultWrite } from './repeatResult';
import type { RepeatResultSource } from './repeatResultSources';

type EventWhen = Extract<TriggerWhenValue, { kind: 'pluginEvent' }>;
type EventTrigger = Extract<WorkflowTriggerSetV1['triggers'][number], { kind: 'pluginEvent' }>;

export type RepeatResultEventChoice = Readonly<{
    id: string;
    title: string;
    sentenceTitle: WorkflowTriggerEventOption['sentenceTitle'];
    description: WorkflowTriggerEventOption['description'];
    pluginName: WorkflowTriggerEventOption['pluginName'];
    when: EventWhen;
    fromResult: boolean;
    sourceIcon: RepeatResultSource['icon'];
    glyph: NonNullable<ReturnType<typeof resolvePluginTriggerGlyph>>;
}>;

export type SavedRepeatResultEvent = Readonly<{
    set: WorkflowTriggerSetV1;
    when: EventWhen;
    on: boolean;
    eventEdit: Readonly<{ automationId: string; triggerId: EventTrigger['id'] }>;
}>;

/** Use the origin computer's trigger Event catalog, the same catalog used by Event Check. */
export function readRepeatResultEventChoices(
    sessionId: string | null,
    events: readonly WorkflowTriggerEventOption[],
    sources: readonly RepeatResultSource[],
): readonly RepeatResultEventChoice[] {
    if (!sessionId) return [];
    const marks = new Map<string, NonNullable<RepeatResultSource['icon']>>();
    for (const { pluginId, icon } of sources) {
        if (pluginId && icon && !marks.has(pluginId)) marks.set(pluginId, icon);
    }
    const usedPlugins = new Set(sources.map(source => source.pluginId));
    const first: RepeatResultEventChoice[] = [];
    const rest: RepeatResultEventChoice[] = [];
    const seen = new Set<string>();
    for (const event of events) {
        if (!isFollowedEvent(event.eventRef)) continue;
        const when: EventWhen = {
            kind: 'pluginEvent',
            value: null,
            eventRef: event.eventRef,
            displayLabel: event.title,
            payloadSchema: event.payloadSchema,
        };
        const id = readWorkflowTriggerStartId(when);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const fromResult = usedPlugins.has(event.eventRef.pluginId);
        const choice: RepeatResultEventChoice = {
            id, title: event.title, sentenceTitle: event.sentenceTitle, description: event.description,
            pluginName: event.pluginName, when, fromResult,
            sourceIcon: marks.get(event.eventRef.pluginId),
            glyph: resolvePluginTriggerGlyph(event.eventRef) ?? 'lightning',
        };
        (fromResult ? first : rest).push(choice);
    }
    return [...first, ...rest];
}

/** Reopen the enabled Event, or the disabled definition that its Undo can restore. */
export function readRepeatResultEvent(sets: readonly WorkflowTriggerSetV1[], sessionId: string | null): SavedRepeatResultEvent | null {
    if (!sessionId) return null;
    let off: SavedRepeatResultEvent | null = null;
    for (const set of sets) {
        if (set.scopeSessionId !== sessionId || set.health !== 'available' || set.context?.repeatResult !== true || set.observationOnly) continue;
        for (const trigger of set.triggers) {
            if (trigger.kind !== 'pluginEvent') continue;
            const when = readTriggerWhen(trigger);
            if (when?.kind !== 'pluginEvent') continue;
            const saved = { set, when, on: set.enabled && trigger.enabled,
                eventEdit: { automationId: set.automationId, triggerId: trigger.id } };
            if (saved.on) return saved;
            off ??= saved;
        }
    }
    return off;
}

export function buildRepeatResultEventSwitch(saved: SavedRepeatResultEvent, enabled: boolean): RepeatResultWrite {
    return { kind: 'update', request: {
        ...saved.eventEdit, expectedRevision: saved.set.revision, patch: { enabled },
    } };
}

export function buildRepeatResultEventWrite(params: Readonly<{
    sessionId: string | null;
    result: Pick<ReturnedResultRow, 'artifact'>;
    /** Original prompt, used only when creating the Event. */
    prompt: string;
    when: EventWhen;
    existing?: SavedRepeatResultEvent | null;
}>): RepeatResultWrite | null {
    const { sessionId, when, existing } = params;
    if (!sessionId || when.observationOnly || (existing && existing.set.scopeSessionId !== sessionId)) return null;
    if (when.value === null && existing && when.eventRef && existing.when.eventRef
        && arePluginContributionIdentitiesEqual(when.eventRef, existing.when.eventRef)) {
        return buildRepeatResultEventSwitch(existing, true);
    }
    const trigger = buildTriggerDefinition({ when, enabled: true, sessionId });
    if (trigger?.kind !== 'pluginEvent' || !('sourceInstanceId' in trigger)) return null;
    if (existing) {
        const { enabled, ...definition } = trigger;
        const parsed = WorkflowTriggerUpdateRequestV1Schema.safeParse({
            ...existing.eventEdit, expectedRevision: existing.set.revision, patch: { enabled, trigger: definition },
        });
        return parsed.success ? { kind: 'update', request: parsed.data } : null;
    }
    if (!params.prompt.trim()) return null;
    const display = deriveAutomationDefinitionDisplayV1(presentReturnedResult(readReturnedArtifactReference(params.result.artifact)));
    const parsed = WorkflowTriggerAddRequestV1Schema.safeParse({
        lifetimeSession: { sessionId }, repeatResult: true, display, trigger,
        target: { kind: 'inline', definition: buildRepeatEventPromptDefinition(params.prompt) },
        executionTarget: { kind: 'session' },
    });
    return parsed.success ? { kind: 'add', request: parsed.data } : null;
}

/** Submit from the window's captured Home. The receipt is the new state and revision for Undo. */
export function writeRepeatResultEvent(
    write: RepeatResultWrite,
    accountLifetime: ServerAccountScopeLifetime,
    existing?: SavedRepeatResultEvent | null,
) {
    return write.kind === 'add' ? addWorkflowTrigger(write.request, { accountLifetime })
        : updateWorkflowTrigger(write.request, { accountLifetime, previousSet: existing?.set });
}
