import { NotificationDestinationSelectionV1Schema } from '@happier-dev/channels-protocol/v1';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/publicTypes';
import { normalizeWorkflowIngress } from '@happier-dev/protocol/workflows/workflowValidationV1';
import { readWorkflowEngineChoiceV1, resolveWorkflowStepSelectionV1, workflowSelectionChoosesEngineV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { SessionInitialTriggerDefinitionV1Schema, type WorkflowTriggerSetV1, type SessionInitialTriggerDefinitionV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import {
    AUTOMATION_SESSION_LIFECYCLE_EVENT_GROUPS_V1,
    AUTOMATION_SESSION_LIFECYCLE_ATTENTION_KINDS_V1,
    AUTOMATION_SESSION_LIFECYCLE_EVENT_FACT_FIELDS_V1,
    isAutomationSessionLifecycleFilterComplete,
    type AutomationSessionLifecycleAttentionKind,
    type AutomationSessionLifecycleEvent,
    type AutomationSessionLifecyclePolicy,
    type AutomationSessionLifecycleSubjectV1,
} from '@happier-dev/protocol/automations/automationSessionLifecycle';
import { projectFollowEventConditionPickerV1, resolveDefaultAutomationOverlapPolicyV1, type AutomationOverlapPolicyV1, type AutomationScheduleTriggerInput, type AutomationTriggerDefinitionInput } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { resolveAutomationScheduleOccurrenceTimezone } from '@happier-dev/protocol/automations/automationSchedule';
import { sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { TriggerTargetV1 } from '@happier-dev/protocol/workflows/triggers/triggerTargetV1';
import type { WorkflowBlock, WorkflowDefinitionV1, WorkflowSessionAuthoringSelection } from '@happier-dev/protocol/workflows/workflowV1';
import type { AutomationRunLifecycleTrigger } from '@happier-dev/protocol/automations/automationRunLifecycle';
import type { AutomationActionTrigger } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import type { AutomationEventFilterV1 } from '@happier-dev/protocol/automations/automationEventFilterV1';

import { readSessionAttentionKindFilter, readSessionLifecycleKind, SESSION_ATTENTION_KIND_FILTER_POINTER, SESSION_LEVEL_FIELDS,
    type SessionNumericThresholdField, type TriggerSummarySource } from './formatTriggerSummary';
import { buildSimpleScheduleCron, parseSimpleSchedule, resolveOnceSchedule, type OnceScheduleDraft, type SimpleSchedule, type TriggerIntervalUnit } from './triggerSchedule';
import { toHappierLocalDateTimeDraft } from '@happier-dev/plugin-ui/presentation';
import type { PluginEventAutomationFilterClauseDraft } from '@/components/automations/editor/pluginEventAutomationFilterBuilder';
import { readDeviceTimeZone } from '@/utils/datetime/cachedIntlFormatters';
import { withWorkflowAuthoringEngineFields } from '@/sync/domains/workflows/workflowAuthoringEngineSelection';
import { projectWorkflowRunInputFields, buildWorkflowRunStartInputs, type WorkflowRunInputFieldState } from '@/sync/domains/workflows/workflowAuthoring';

export { readDeviceTimeZone, readSessionAttentionKindFilter };
export { readSessionNumericThresholdFilter, type SessionNumericThresholdField } from './formatTriggerSummary';

/**
 * What a session or Account trigger's popover edits (FIN 04 §5.4–§5.5; 07 S16, S16b): **When** and
 * **Then**, written as the Protocol trigger definition and target through the one owner of each
 * (`workflow.trigger.*`). This module only translates between the two; it
 * decides nothing about admission, which the trigger owner refuses with its typed reason.
 */

type SessionLifecycleKind = keyof typeof AUTOMATION_SESSION_LIFECYCLE_EVENT_GROUPS_V1;

export const SESSION_LIFECYCLE_AUTHORING_KINDS =
    Object.keys(AUTOMATION_SESSION_LIFECYCLE_EVENT_GROUPS_V1) as SessionLifecycleKind[];

/** The session kinds, in 07 S16's order. */
export const SESSION_TRIGGER_WHEN_KINDS = [
    ...SESSION_LIFECYCLE_AUTHORING_KINDS,
    ...projectFollowEventConditionPickerV1({ usage: 'automation' }).flatMap(({ condition }) =>
        condition.kind === 'schedule' || condition.kind === 'prComment' || condition.kind === 'ciFailed' ? [condition.kind] : []),
];
export type SessionTriggerWhenKind = (typeof SESSION_TRIGGER_WHEN_KINDS)[number] | 'pluginEvent';

/** Saved projections omit private source setup; only the exact Event editor can supply it. */
export type PluginEventTriggerInput = Extract<AutomationTriggerDefinitionInput, Readonly<{ kind: 'pluginEvent'; sourceInstanceId: string }>>;

export type SessionLifecycleWhen = {
    [Kind in keyof typeof AUTOMATION_SESSION_LIFECYCLE_EVENT_GROUPS_V1]: Readonly<{
        kind: Kind;
        subject?: AutomationSessionLifecycleSubjectV1;
        filter?: AutomationEventFilterV1;
        /** An unfinished editor operand must never become an unfiltered saved habit. */
        filterInvalid?: true;
        /** Unfinished clauses stay in the editable When until the filter is complete. */
        filterDraft?: readonly PluginEventAutomationFilterClauseDraft[];
        /** Keep a saved subset until the person chooses a different Event group. */
        events?: readonly AutomationSessionLifecycleEvent[];
        /** A saved current-turn policy stays bound to its original turn. */
        sourceTurnId?: string;
        nextTimeOnly?: true;
        /** Retained until the person deliberately chooses a different firing policy. */
        policy?: Extract<AutomationSessionLifecyclePolicy, { kind: 'nextMatches' }>;
        /** Invalid or unfinished count text stays in the editable When, outside the saved definition. */
        policyCountDraft?: string;
    }>;
}[keyof typeof AUTOMATION_SESSION_LIFECYCLE_EVENT_GROUPS_V1];

type SavedPluginEventTrigger = Extract<WorkflowTriggerSetV1['triggers'][number], { kind: 'pluginEvent' }>;

export type TriggerWhenValue =
    | AutomationRunLifecycleTrigger
    | AutomationActionTrigger
    | Readonly<{ kind: 'pluginEvent'; value: PluginEventTriggerInput | null; eventRef?: Readonly<{ pluginId: string; localId: string }>;
        observationOnly?: Readonly<{ kind: 'observationOnly' }>; payloadSchema?: PluginJsonSchemaV2 | null;
        displayLabel?: string;
        sourceSetupRequired?: SavedPluginEventTrigger['sourceSetupRequired'];
        sourceStatus?: SavedPluginEventTrigger['sourceStatus'];
        /** The Machine a saved source is watched from; a new one names its own in `value`. */
        watcherMachineId?: string }>
    | SessionLifecycleWhen
    /** A simple schedule, a raw cron, an interval, or one absolute occurrence. */
    | Readonly<{ kind: 'schedule'; schedule: SimpleSchedule | null; expression: string; everyMs?: number; timezone: string | null;
        intervalUnit?: TriggerIntervalUnit; once?: OnceScheduleDraft;
        /** What the saved schedule does with a date that comes while an earlier one waits; choosing another Repeat lets it go. */
        overlapPolicy?: AutomationOverlapPolicyV1 }>
    | Readonly<{ kind: 'prComment' | 'ciFailed'; pullRequest: Readonly<{ repository: string; number: number }> | null;
        deadline?: Extract<AutomationTriggerDefinitionInput, { kind: 'prComment' | 'ciFailed' }>['deadline'];
        /** Chosen here: null is the person's own approval settings; absent means nothing was chosen. */
        defaultApprovalProfileId?: string | null }>;

export function isSessionLifecycleWhen(when: TriggerWhenValue): when is SessionLifecycleWhen {
    return Object.hasOwn(AUTOMATION_SESSION_LIFECYCLE_EVENT_GROUPS_V1, when.kind);
}

export type SessionAttentionFilterOption = 'any' | AutomationSessionLifecycleAttentionKind;

export function readSessionAttentionFilterOptions(): readonly SessionAttentionFilterOption[] {
    return ['any', ...AUTOMATION_SESSION_LIFECYCLE_ATTENTION_KINDS_V1];
}

export function setSessionAttentionKindFilter(
    filter: AutomationEventFilterV1 | undefined,
    option: SessionAttentionFilterOption,
): AutomationEventFilterV1 | undefined {
    const remaining = (filter?.all ?? []).filter(
        (candidate) => candidate.field !== SESSION_ATTENTION_KIND_FILTER_POINTER,
    );
    const selected = readSessionAttentionKindFilter(filter);
    const previousKinds = selected.kind === 'kinds' ? selected.kinds : [];
    let kinds: readonly AutomationSessionLifecycleAttentionKind[] = [];
    if (option !== 'any') {
        kinds = previousKinds.includes(option)
            ? previousKinds.filter(kind => kind !== option)
            : [...previousKinds, option];
    }
    const firstKind = kinds[0];
    if (firstKind === undefined) {
        return remaining.length === 0 ? undefined : { v: 1, all: remaining };
    }
    const attention: AutomationEventFilterV1['all'][number] = kinds.length === 1
        ? { field: SESSION_ATTENTION_KIND_FILTER_POINTER, op: 'eq', value: firstKind }
        : { field: SESSION_ATTENTION_KIND_FILTER_POINTER, op: 'in', values: [...kinds] };
    return { v: 1, all: [attention, ...remaining] };
}

export function isSessionNumericThresholdClause(
    clause: Pick<AutomationEventFilterV1['all'][number], 'field' | 'op'>,
    field: SessionNumericThresholdField,
): boolean {
    return clause.field === field && (clause.op === 'gte' || clause.op === 'gt');
}

export function setSessionNumericThresholdFilter(
    filter: AutomationEventFilterV1 | undefined,
    field: SessionNumericThresholdField,
    threshold: number | null,
): AutomationEventFilterV1 | undefined {
    const remaining = (filter?.all ?? []).filter(
        (candidate) => !isSessionNumericThresholdClause(candidate, field),
    );
    if (threshold === null || !Number.isFinite(threshold)) {
        return remaining.length === 0 ? undefined : { v: 1, all: remaining };
    }
    return {
        v: 1,
        all: [{ field, op: 'gte', value: threshold }, ...remaining],
    };
}

export const TRIGGER_THEN_KINDS = ['sendPrompt', 'doAction', 'notifyMe', 'runWorkflow'] as const;
export type TriggerThenKind = (typeof TRIGGER_THEN_KINDS)[number];

export const NOTIFY_ME_ACTION_ID = 'notifications.notify_me';

/**
 * Where an Account trigger's prompt goes (07 S16b "Runs in", X12): a new session on Runs on's
 * machine and folder, an existing session there, or a background run. A session trigger's prompt
 * always continues its own session.
 */
export type TriggerRunsIn =
    | Readonly<{ kind: 'newSession' }>
    | Readonly<{ kind: 'session'; sessionId: string; machineId: string }>
    | Readonly<{ kind: 'backgroundRun' }>;

export type TriggerThenValue =
    | Readonly<{ kind: 'sendPrompt'; prompt: string; runsIn?: TriggerRunsIn;
        selection?: WorkflowSessionAuthoringSelection;
        /** Keep retained settings that the compact prompt and Agent controls do not edit. */
        sourceDefinition?: WorkflowDefinitionV1 }>
    /** One Action step with literal field values, its fields drawn from the Action's own input hints. */
    | Readonly<{ kind: 'doAction'; actionId: string | null; input: Readonly<Record<string, unknown>>; stepId?: string }>
    | Readonly<{ kind: 'notifyMe'; message: string; title: string; channels: readonly NotificationSendTo[]; stepId?: string }>
    | Readonly<{ kind: 'runWorkflow'; ref: string | null; inputs: Readonly<Record<string, JsonValue>> }>
    /** Steps this popover does not author (several steps, an Action step): kept exactly as they are. */
    | Readonly<{ kind: 'kept'; target: TriggerTargetV1; inputs: Readonly<Record<string, JsonValue>> }>;

export type ExecutableTriggerFormValue = Readonly<{
    kind?: 'execution'; when: TriggerWhenValue; then: TriggerThenValue; enabled: boolean;
}>;
export type ObservationOnlyTriggerFormValue = Readonly<{
    kind: 'observationOnly';
    when: Extract<TriggerWhenValue, { kind: 'pluginEvent' }> & Readonly<{ observationOnly: Readonly<{ kind: 'observationOnly' }> }>;
    enabled: boolean;
    then?: never;
}>;
export type TriggerFormValue = ExecutableTriggerFormValue | ObservationOnlyTriggerFormValue;

/** Trigger input presentation delegates ordinary fields to the shared authoring owner. */
export function projectSessionTriggerWorkflowInputFields(
    params: Omit<Parameters<typeof projectWorkflowRunInputFields>[0], 'admittedScheduleTimezone'> & Readonly<{
        when?: TriggerWhenValue;
        schedules?: readonly AutomationScheduleTriggerInput['schedule'][];
        manual?: boolean;
    }>,
): readonly WorkflowRunInputFieldState[] {
    const { when } = params;
    const inputs = (when?.kind === 'prComment' || when?.kind === 'ciFailed') && when.deadline === undefined
        ? params.inputs.filter(input => input.name !== 'prUpdate' || input.valueType !== 'json')
        : params.inputs;
    // The admitted lifecycle occurrence supplies its own Session. Keep an
    // explicit value, but do not turn the editor's context into a saved input.
    const deferOriginSessionDefault = params.deferOriginSessionDefault || (!params.manual && when !== undefined && isSessionLifecycleWhen(when));
    const zones = params.manual ? undefined : params.schedules?.map(schedule =>
        resolveAutomationScheduleOccurrenceTimezone(schedule.kind, 'timezone' in schedule ? schedule.timezone : null));
    // A shared input can stay blank only if every schedule can provide it. A zoneless schedule needs the Workflow fallback.
    const admittedScheduleTimezone = zones?.includes(null) ? null : zones?.[0];
    return projectWorkflowRunInputFields({ ...params, inputs, deferOriginSessionDefault, admittedScheduleTimezone,
        originSession: deferOriginSessionDefault ? undefined : params.originSession });
}

export function buildSessionTriggerWorkflowInputs(params: Readonly<{
    when: TriggerWhenValue;
    fields: readonly WorkflowRunInputFieldState[];
    declarations: WorkflowDefinitionV1['inputs'];
    retainedInputs: Readonly<Record<string, JsonValue>>;
}>): Readonly<Record<string, JsonValue>> {
    const inputs = buildWorkflowRunStartInputs(params.fields) ?? {};
    // A shared target may also have manual or scheduled triggers. Their
    // retained constant remains available even though a PR occurrence wins it.
    if ((params.when.kind === 'prComment' || params.when.kind === 'ciFailed')
        && params.declarations.some(input => input.name === 'prUpdate' && input.valueType === 'json')
        && !params.fields.some(field => field.definition.name === 'prUpdate')
        && params.retainedInputs.prUpdate !== undefined) {
        return { ...inputs, prUpdate: params.retainedInputs.prUpdate };
    }
    return inputs;
}

const LIFECYCLE_EVENTS = AUTOMATION_SESSION_LIFECYCLE_EVENT_GROUPS_V1;

export function readSessionLifecycleFilterOptions(when: SessionLifecycleWhen): ReadonlySet<string> {
    const events = when.events ?? LIFECYCLE_EVENTS[when.kind];
    return new Set(['/launchProfileId', ...events.flatMap(event => AUTOMATION_SESSION_LIFECYCLE_EVENT_FACT_FIELDS_V1[event])]);
}

export function isSessionLifecycleFilterComplete(when: SessionLifecycleWhen): boolean {
    const events = when.events ?? LIFECYCLE_EVENTS[when.kind];
    return isAutomationSessionLifecycleFilterComplete(events, when.filter);
}

/** Exact event identity for a When, independent of persisted event ordering. */
export function matchesSessionLifecycleEvents(
    events: readonly AutomationSessionLifecycleEvent[],
    kind: keyof typeof LIFECYCLE_EVENTS,
): boolean {
    const actual = new Set(events);
    const expected = LIFECYCLE_EVENTS[kind];
    return actual.size === expected.length && expected.every(event => actual.has(event));
}

export function createDefaultWhen(
    kind: SessionTriggerWhenKind | 'schedule',
    pullRequestLinks: readonly Readonly<{ repository: string; number: number }>[] = [],
): TriggerWhenValue {
    if (kind === 'schedule') {
        const schedule: SimpleSchedule = { repeat: 'daily', hour: 9, minute: 0, day: 1 };
        return { kind: 'schedule', schedule, expression: buildSimpleScheduleCron(schedule), timezone: readDeviceTimeZone() };
    }
    if (kind === 'prComment' || kind === 'ciFailed') {
        const link = pullRequestLinks.length === 1 ? pullRequestLinks[0] : undefined;
        return { kind, pullRequest: link ? { repository: link.repository, number: link.number } : null };
    }
    if (kind === 'pluginEvent') return { kind, value: null };
    // A level trigger without a level would start at the first reading.
    if (kind === 'contextNearLimit') return { kind, filter: setSessionNumericThresholdFilter(undefined, SESSION_LEVEL_FIELDS[kind], 80) };
    if (kind === 'costThresholdReached') return { kind, filter: setSessionNumericThresholdFilter(undefined, SESSION_LEVEL_FIELDS[kind], 5) };
    return { kind };
}

/**
 * A pull request start chosen in place of another keeps the approval profile on screen, else the saved one. A save that
 * leaves the profile out keeps the saved one, so without this the form would show a different profile than the one that applies.
 */
export function carryPullRequestApprovalProfile(next: TriggerWhenValue, ...earlier: readonly (TriggerWhenValue | null | undefined)[]): TriggerWhenValue {
    if (!('pullRequest' in next) || next.defaultApprovalProfileId !== undefined) return next;
    const from = earlier.find((when) => when != null && 'pullRequest' in when);
    return from && 'pullRequest' in from && from.defaultApprovalProfileId !== undefined
        ? { ...next, defaultApprovalProfileId: from.defaultApprovalProfileId } : next;
}

export function createDefaultThen(kind: TriggerThenKind): TriggerThenValue {
    switch (kind) {
        case 'sendPrompt':
            return { kind: 'sendPrompt', prompt: '' };
        case 'doAction':
            return { kind: 'doAction', actionId: null, input: {} };
        case 'notifyMe':
            return { kind: 'notifyMe', message: '', title: '', channels: [] };
        case 'runWorkflow':
            return { kind: 'runWorkflow', ref: null, inputs: {} };
    }
}

/** A written definition names its overlap only where it isn't what the Home does anyway. */
export function authoredScheduleOverlap(policy: AutomationOverlapPolicyV1 | undefined): Readonly<{ overlapPolicy?: AutomationOverlapPolicyV1 }> {
    return policy === undefined || policy === resolveDefaultAutomationOverlapPolicyV1('schedule') ? {} : { overlapPolicy: policy };
}

/** The trigger definition for a When, or null while it is not complete (a schedule without a valid cron). */
export function buildTriggerDefinition(params: Readonly<{
    when: TriggerWhenValue;
    enabled: boolean;
    sessionId: string | null;
}>): AutomationTriggerDefinitionInput | null {
    const { when, enabled } = params;
    // An Action trigger is set up once its Action is chosen.
    if (when.kind === 'action') return when.actionIds.length === 0 ? null : { ...when, enabled };
    if (when.kind === 'runLifecycle') return { ...when, enabled };
    if (when.kind === 'pluginEvent') return when.value === null ? null : { ...when.value, enabled };
    if (when.kind === 'schedule') {
        if (when.once !== undefined) {
            const scheduledAt = resolveOnceSchedule(when.once);
            return scheduledAt === null ? null : { kind: 'schedule', enabled, schedule: { kind: 'once', scheduledAt } };
        }
        if (when.schedule === null && when.everyMs !== undefined) {
            return { kind: 'schedule', enabled, schedule: { kind: 'interval', scheduleExpr: null, everyMs: when.everyMs, timezone: when.timezone },
                ...authoredScheduleOverlap(when.overlapPolicy) };
        }
        const expression = when.schedule ? buildSimpleScheduleCron(when.schedule) : when.expression.trim();
        if (expression.length === 0) return null;
        return { kind: 'schedule', enabled, schedule: { kind: 'cron', scheduleExpr: expression, everyMs: null, timezone: when.timezone },
            // Every month's date counts, also those that came while the computer was off.
            ...authoredScheduleOverlap(when.overlapPolicy ?? (when.schedule?.repeat === 'monthlyWeekday' ? 'queue_all' : undefined)) };
    }
    if ('pullRequest' in when) {
        return params.sessionId === null || when.pullRequest === null ? null : { kind: when.kind, enabled, pullRequest: when.pullRequest,
            ...(when.deadline === undefined ? {} : { deadline: when.deadline }),
            ...(when.defaultApprovalProfileId === undefined ? {} : { defaultApprovalProfileId: when.defaultApprovalProfileId }) };
    }
    if (when.filterInvalid || when.policyCountDraft !== undefined || (enabled && !isSessionLifecycleFilterComplete(when))) return null;
    if (when.sourceTurnId !== undefined && when.subject?.kind !== 'session') return null;
    return {
        kind: 'sessionLifecycle',
        enabled,
        ...(when.subject === undefined ? {} : { subject: when.subject }),
        ...(when.filter === undefined ? {} : { filter: when.filter }),
        events: [...(when.events ?? LIFECYCLE_EVENTS[when.kind])],
        policy: when.sourceTurnId !== undefined
            ? { kind: 'currentTurn', sourceTurnId: when.sourceTurnId }
            : when.policy ?? (when.nextTimeOnly ? { kind: 'firstMatch' } : { kind: 'everyMatch' }),
    };
}

/** What an unfinished When already says about how the workflow starts, or null while no event is chosen. */
export function readUnfinishedTriggerSummary(when: TriggerWhenValue): TriggerSummarySource | null {
    if (when.kind === 'action' || when.kind === 'runLifecycle') return when;
    if (when.kind === 'pluginEvent') {
        const eventRef = when.value?.eventRef ?? when.eventRef;
        return eventRef === undefined ? null : { ...when.value, kind: 'pluginEvent', eventRef };
    }
    if (when.kind === 'schedule') return { kind: 'schedule', schedule: { kind: 'interval', scheduleExpr: null, everyMs: null } };
    if ('pullRequest' in when) return { kind: when.kind, ...(when.pullRequest === null ? {} : { pullRequest: when.pullRequest }) };
    return { kind: 'sessionLifecycle', events: when.events ?? LIFECYCLE_EVENTS[when.kind] };
}

/** A creation draft leaves the lifecycle source to the session-birth owner. */
export function buildInitialTriggerDefinition(params: Readonly<{
    when: TriggerWhenValue;
    enabled: boolean;
}>): SessionInitialTriggerDefinitionV1 | null {
    const { when, enabled } = params;
    if (when.kind === 'pluginEvent' || when.kind === 'runLifecycle' || when.kind === 'action') return null;
    if (when.kind === 'schedule') {
        const trigger = buildTriggerDefinition({ ...params, sessionId: null });
        return trigger?.kind === 'schedule' ? trigger : null;
    }
    if ('pullRequest' in when) {
        return when.pullRequest === null ? null : { kind: when.kind, enabled, pullRequest: when.pullRequest,
            ...(when.deadline === undefined ? {} : { deadline: when.deadline }),
            ...(when.defaultApprovalProfileId === undefined ? {} : { defaultApprovalProfileId: when.defaultApprovalProfileId }) };
    }
    if (when.filterInvalid || when.policyCountDraft !== undefined || (enabled && !isSessionLifecycleFilterComplete(when))) return null;
    if (when.sourceTurnId !== undefined) return null;
    return SessionInitialTriggerDefinitionV1Schema.parse({
        kind: 'sessionLifecycle', enabled, events: [...(when.events ?? LIFECYCLE_EVENTS[when.kind])],
        ...(when.filter === undefined ? {} : { filter: when.filter }),
        policy: when.policy ?? (when.nextTimeOnly ? { kind: 'firstMatch' } : { kind: 'everyMatch' }),
    });
}

function normalizeInline(ingress: unknown): WorkflowDefinitionV1 | null {
    const outcome = normalizeWorkflowIngress(ingress);
    return outcome.kind === 'parsed' ? outcome.definition : null;
}

/**
 * The target a Then writes, or null while it is incomplete. A session trigger's prompt continues
 * the session it belongs to (`origin_session`, 01 §5.5); an Account trigger's prompt starts a new
 * session (`fresh`, 07 S16b "A new session"). Notify me is one Notify me Action step whose empty
 * **Send to** means your notification settings (03 §3.4).
 */
export function buildTriggerTarget(then: TriggerThenValue, scope: 'session' | 'account' = 'session'): TriggerTargetV1 | null {
    switch (then.kind) {
        case 'kept':
            return then.target;
        case 'runWorkflow':
            return then.ref === null ? null : { kind: 'workflow', ref: then.ref };
        case 'sendPrompt': {
            const source = then.sourceDefinition;
            const only = source?.blocks.length === 1 ? source.blocks[0] : undefined;
            // A schedule-only edit must not normalize a retained Agent prompt's bytes.
            const prompt = only?.kind === 'step' && only.document.text === then.prompt ? then.prompt : then.prompt.trim();
            if (prompt.trim().length === 0) return null;
            const storedConversation = only?.kind === 'step' ? only.execution?.conversation ?? source?.defaults.conversation : undefined;
            // Viewing a retained Habit in a Session does not make that Session its destination.
            // Preserve both authored conversation locations until Runs in actually changes.
            const keepConversation = source !== undefined && (then.runsIn === undefined
                || (then.runsIn.kind === 'session'
                    ? storedConversation?.kind === 'existing_session'
                        && storedConversation.sessionId === then.runsIn.sessionId
                        && storedConversation.machineId === then.runsIn.machineId
                    : storedConversation?.kind === 'fresh'));
            const conversation = then.runsIn?.kind === 'session'
                ? { kind: 'existing_session', sessionId: then.runsIn.sessionId, machineId: then.runsIn.machineId }
                : then.runsIn !== undefined || scope === 'account' ? { kind: 'fresh' } : { kind: 'origin_session' };
            const selection = then.selection;
            let defaults = source?.defaults ?? {};
            let execution = only?.kind === 'step' ? only.execution : undefined;
            if (selection !== undefined) {
                if (workflowSelectionChoosesEngineV1(execution)) {
                    execution = withWorkflowAuthoringEngineFields(execution, selection);
                } else {
                    defaults = withWorkflowAuthoringEngineFields(defaults, selection);
                }
            }
            const effective = resolveWorkflowStepSelectionV1({ defaults, step: execution, purpose: 'authoring' }).selection;
            if (!keepConversation && scope === 'account' && conversation.kind === 'fresh' && effective.agentTarget == null
                && readWorkflowEngineChoiceV1(defaults, execution) === undefined) return null;
            const definition = normalizeInline(source && only?.kind === 'step'
                ? { ...source, defaults: { ...defaults, ...(keepConversation ? {} : { conversation }) }, blocks: [{ ...only,
                    document: { ...only.document, text: prompt },
                    ...(execution ? { execution: { ...execution,
                        ...(!keepConversation && execution.conversation ? { conversation } : {}),
                    } } : {}),
                }] }
                : { version: 1, defaults: { ...defaults, conversation }, blocks: [prompt] });
            return definition === null ? null : { kind: 'inline', definition };
        }
        case 'doAction': {
            if (then.actionId === null) return null;
            const input = Object.fromEntries(Object.entries(then.input)
                .filter(([, value]) => value !== undefined && value !== '')
                .map(([key, value]) => [key, { kind: 'literal', value }]));
            const definition = normalizeInline({ version: 1, blocks: [{ kind: 'action', id: then.stepId ?? 'action', actionId: then.actionId, input }] });
            return definition === null ? null : { kind: 'inline', definition };
        }
        case 'notifyMe': {
            const message = then.message.trim();
            if (message.length === 0) return null;
            const title = then.title.trim();
            const definition = normalizeInline({
                version: 1,
                blocks: [{
                    kind: 'action',
                    id: then.stepId ?? 'notify',
                    actionId: NOTIFY_ME_ACTION_ID,
                    input: {
                        message: { kind: 'literal', value: message },
                        ...(title.length === 0 ? {} : { title: { kind: 'literal', value: title } }),
                        ...Object.fromEntries(Object.entries(writeNotificationSendTo(then.channels)).map(([key, value]) => [key, { kind: 'literal', value }])),
                    },
                }],
            });
            return definition === null ? null : { kind: 'inline', definition };
        }
    }
}

type ActionBinding = Extract<WorkflowBlock, Readonly<{ kind: 'action' }>>['input'][string] | undefined;

/** Use the Then destination when it exposes one, or keep the trigger set's existing destination. */
export function buildTriggerExecutionTarget(then: TriggerThenValue,
    retained?: Readonly<{ kind: 'session' | 'detached_run' }>,
): Readonly<{ kind: 'session' | 'detached_run' }> {
    if (then.kind === 'runWorkflow' || then.kind === 'doAction' || then.kind === 'kept') return retained ?? { kind: 'session' };
    return then.kind === 'sendPrompt' && then.runsIn?.kind === 'backgroundRun' ? { kind: 'detached_run' } : { kind: 'session' };
}

function readLiteralString(binding: ActionBinding): string | null {
    return binding?.kind === 'literal' && typeof binding.value === 'string' ? binding.value : null;
}

/** One Send to choice: the channel, and who receives it when that channel needs a recipient (an email address, a chat). */
export type NotificationSendTo = ReturnType<typeof NotificationDestinationSelectionV1Schema.parse>;

/** Send to as `notifications.notify_me` and the Board digest read it; no choice means the Account's notification settings. */
export function writeNotificationSendTo(selected: readonly NotificationSendTo[]) {
    if (selected.length === 0) return {};
    return selected.some(entry => entry.destination !== undefined)
        ? { channelDestinations: selected.map(entry => ({ ...entry })) }
        : { channels: selected.map(entry => entry.channelId) };
}

export function readNotificationSendTo(input: Readonly<Record<string, unknown>>): readonly NotificationSendTo[] {
    const entries = Array.isArray(input.channelDestinations) ? input.channelDestinations
        : Array.isArray(input.channels) ? input.channels.map((channelId: unknown) => ({ channelId })) : [];
    return entries.flatMap(entry => {
        const parsed = NotificationDestinationSelectionV1Schema.safeParse(entry);
        return parsed.success ? [parsed.data] : [];
    });
}

/** Reads a target back as the Then it was written with; anything else is kept as it is. */
export function readTriggerThen(
    target: TriggerTargetV1,
    executionTarget?: Readonly<{ kind: string }>,
    inputs: Readonly<Record<string, JsonValue>> = {},
    ownsPromptInput?: (input: WorkflowDefinitionV1['inputs'][number]) => boolean,
): TriggerThenValue {
    if (target.kind === 'workflow') return { kind: 'runWorkflow', ref: target.ref, inputs };
    // The compact prompt/Action forms cannot reconstruct declared inputs or their bindings.
    if (target.definition.inputs.some(input => !ownsPromptInput?.(input))) return { kind: 'kept', target, inputs };
    const blocks = target.definition.blocks;
    const only = blocks.length === 1 ? blocks[0] : undefined;
    if (only?.kind === 'step' && only.inputMode !== 'none') {
        const conversation = only.execution?.conversation ?? target.definition.defaults.conversation;
        const runsIn: TriggerRunsIn | undefined = executionTarget?.kind === 'detached_run'
            ? { kind: 'backgroundRun' }
            : conversation?.kind === 'existing_session'
                ? { kind: 'session', sessionId: conversation.sessionId, machineId: conversation.machineId }
                : conversation?.kind === 'fresh' ? { kind: 'newSession' } : undefined;
        return { kind: 'sendPrompt', prompt: only.document.text, sourceDefinition: target.definition,
            ...(runsIn === undefined ? {} : { runsIn }) };
    }
    if (only?.kind === 'action' && only.actionId === NOTIFY_ME_ACTION_ID) {
        const message = readLiteralString(only.input['message']);
        if (message !== null) {
            const compact: TriggerThenValue = {
                kind: 'notifyMe',
                ...(only.id === 'notify' ? {} : { stepId: only.id }),
                message,
                title: readLiteralString(only.input['title']) ?? '',
                channels: readNotificationSendTo(Object.fromEntries(Object.entries(only.input)
                    .flatMap(([key, binding]) => binding.kind === 'literal' ? [[key, binding.value]] : []))),
            };
            if (sameStrictJsonValue(buildTriggerTarget(compact, 'account'), target)) return compact;
        }
        return { kind: 'kept', target, inputs };
    }
    if (only?.kind === 'action') {
        const entries = Object.entries(only.input);
        // Only literal values are this popover's to edit. A step with more (another binding, a condition) is kept.
        if (entries.every(([, binding]) => binding.kind === 'literal')) {
            const compact: TriggerThenValue = {
                kind: 'doAction',
                ...(only.id === 'action' ? {} : { stepId: only.id }),
                actionId: only.actionId,
                input: Object.fromEntries(entries.map(([key, binding]) => [key, binding.kind === 'literal' ? binding.value : undefined])),
            };
            if (sameStrictJsonValue(buildTriggerTarget(compact, 'account'), target)) return compact;
        }
    }
    return { kind: 'kept', target, inputs };
}

type SetTrigger = WorkflowTriggerSetV1['triggers'][number];

/** The one reading of a saved schedule as a When: a cron as written, or an interval as its period. */
export function readScheduleWhen(schedule: Readonly<{ kind: 'once'; scheduledAt: number }> | Readonly<{
    kind: 'cron' | 'interval';
    scheduleExpr: string | null;
    everyMs: number | null;
    timezone: string | null;
}>): Extract<TriggerWhenValue, Readonly<{ kind: 'schedule' }>> {
    if (schedule.kind === 'once') return { kind: 'schedule', schedule: null, expression: '', timezone: readDeviceTimeZone(),
        once: { ...toHappierLocalDateTimeDraft(new Date(schedule.scheduledAt)), relative: '', scheduledAt: schedule.scheduledAt } };
    if (schedule.kind === 'interval' && schedule.everyMs !== null) {
        return { kind: 'schedule', schedule: null, expression: '', everyMs: schedule.everyMs, timezone: schedule.timezone };
    }
    const expression = schedule.scheduleExpr ?? '';
    return { kind: 'schedule', schedule: parseSimpleSchedule(expression), expression, timezone: schedule.timezone };
}

/** Reads a saved trigger back as the When it was written with. */
export function readTriggerWhen(
    trigger: SetTrigger | SessionInitialTriggerDefinitionV1 | Omit<Extract<AutomationTriggerDefinitionInput, { kind: 'sessionLifecycle' }>, 'enabled'>
        | Omit<Extract<AutomationTriggerDefinitionInput, Readonly<{ kind: 'prComment' | 'ciFailed'; pullRequest: object }>>, 'enabled'>,
    observationOnly?: Readonly<{ kind: 'observationOnly' }>,
): TriggerWhenValue | null {
    if (trigger.kind === 'pluginEvent') return { kind: 'pluginEvent', value: null, eventRef: trigger.eventRef,
        ...('displayLabel' in trigger && trigger.displayLabel ? { displayLabel: trigger.displayLabel } : {}),
        ...('sourceSetupRequired' in trigger && trigger.sourceSetupRequired ? { sourceSetupRequired: trigger.sourceSetupRequired } : {}),
        ...('sourceStatus' in trigger && trigger.sourceStatus ? { sourceStatus: trigger.sourceStatus } : {}),
        ...('observation' in trigger && trigger.observation.kind !== 'durablePush' && trigger.observation.watcher
            ? { watcherMachineId: trigger.observation.watcher.machineId } : {}),
        ...(observationOnly ? { observationOnly } : {}) };
    if (trigger.kind === 'prComment' || trigger.kind === 'ciFailed') {
        const deadline = 'watch' in trigger ? trigger.watch?.deadline
            : 'deadline' in trigger ? trigger.deadline : undefined;
        return { kind: trigger.kind, pullRequest: trigger.pullRequest ?? null,
            ...(deadline === undefined ? {} : { deadline }),
            ...(trigger.defaultApprovalProfileId === undefined ? {} : { defaultApprovalProfileId: trigger.defaultApprovalProfileId }) };
    }
    if (trigger.kind === 'schedule') return { ...readScheduleWhen(trigger.schedule),
        ...(trigger.overlapPolicy === undefined ? {} : { overlapPolicy: trigger.overlapPolicy }) };
    if (trigger.kind === 'runLifecycle') return { kind: 'runLifecycle', source: trigger.source, condition: trigger.condition };
    if (trigger.kind === 'action' && !('consentFor' in trigger)) {
        // Home derives reach on admission. The editor compares only the authored definition.
        const { id: _id, revision: _revision, enabled: _enabled, createdAt: _createdAt, updatedAt: _updatedAt,
            reachesOthers: _reachesOthers, ...definition } = trigger;
        return definition;
    }
    if (trigger.kind === 'sessionLifecycle') {
        const kind = readSessionLifecycleKind(trigger.events);
        const source = {
            ...('subject' in trigger && trigger.subject !== undefined ? { subject: trigger.subject } : {}),
            ...(trigger.filter === undefined ? {} : { filter: trigger.filter }),
        };
        const retained = matchesSessionLifecycleEvents(trigger.events, kind) ? source : { ...source, events: trigger.events };
        return trigger.policy.kind === 'currentTurn'
            ? { kind, ...retained, sourceTurnId: trigger.policy.sourceTurnId }
            : trigger.policy.kind === 'firstMatch' ? { kind, ...retained, nextTimeOnly: true }
                : trigger.policy.kind === 'nextMatches' ? { kind, ...retained, policy: trigger.policy } : { kind, ...retained };
    }
    return null;
}

/** Reads either saved definition arm without inventing execution state for an Event enrollment. */
export function readWorkflowTriggerSetForm(set: WorkflowTriggerSetV1, triggerId: string | null,
    ownsPromptInput?: Parameters<typeof readTriggerThen>[3],
): TriggerFormValue | null {
    if (set.health !== 'available') return null;
    const trigger = set.triggers.find(candidate => candidate.id === triggerId);
    const when = trigger ? readTriggerWhen(trigger, set.observationOnly)
        : set.triggers.length === 0 && !set.observationOnly ? createDefaultWhen('schedule') : null;
    if (!when) return null;
    const enabled = set.legacy?.lockedReason === 'review_required' ? trigger?.enabled ?? true
        : set.enabled && (trigger?.enabled ?? true);
    if (set.observationOnly) return when.kind === 'pluginEvent'
        ? { kind: 'observationOnly', when: { ...when, observationOnly: { kind: 'observationOnly' } }, enabled }
        : null;
    return set.target ? { kind: 'execution', when,
        then: readTriggerThen(set.target, set.context?.executionTarget, set.context?.inputs, ownsPromptInput), enabled } : null;
}
