import { deriveAutomationDefinitionDisplayV1 } from '@happier-dev/protocol/automations/automationDefinitionDisplayV1';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import {
    WorkflowTriggerAddRequestV1Schema,
    WorkflowTriggerUpdateRequestV1Schema,
    type WorkflowTriggerAddRequestV1,
    type WorkflowTriggerSetV1,
    type WorkflowTriggerUpdateRequestV1,
} from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { WorkflowProjectTargetV1, WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { WorkflowDefinitionV1, WorkflowInputDefinition } from '@happier-dev/protocol/workflows/workflowV1';
import type { Message } from '@happier-dev/session-core/messages';

import { presentReturnedResult, readReturnedArtifactReference } from '../../results/returnedResult';
import type { ReturnedResultRow } from '../../results/useReturnedResults';
import { readAnswerApprovalSaves, readSavedResults, type AnswerResult } from '../../sessions/transcript/markers/answerResults';
import type { WorkflowRunNowRequest } from '../run/useWorkflowRunNowController';
import {
    buildTriggerDefinition,
    buildTriggerTarget,
    readWorkflowTriggerSetForm,
    type ExecutableTriggerFormValue,
    type TriggerThenValue,
    type TriggerWhenValue,
} from '../triggers/sessionTriggerForm';
import { buildSimpleScheduleCron } from '../triggers/triggerSchedule';

export type RepeatResultSession = Readonly<{
    serverId: string;
    sessionId: string;
    turns: readonly SessionTurnV1[];
    messages: readonly Message[];
}>;
export type RepeatResultSubject = Pick<ReturnedResultRow, 'serverId' | 'artifact' | 'returned' | 'returnedVersion'>;
export type RepeatResultForm = ExecutableTriggerFormValue & Readonly<{
    /** Null uses the Project of the chat that owns the repeat. */
    project: WorkflowRunsOnTargetV1 | null;
    when: Extract<TriggerWhenValue, { kind: 'schedule' }>;
    then: Extract<TriggerThenValue, { kind: 'sendPrompt' }>;
}>;
export type RepeatResultPeriod = Readonly<{ startDate: string; endDate: string }>;
export type RepeatResultSchedule = Readonly<{
    set: WorkflowTriggerSetV1;
    trigger: Extract<WorkflowTriggerSetV1['triggers'][number], { kind: 'schedule' }>;
}>;
export type RepeatResultWrite =
    | Readonly<{ kind: 'add'; request: WorkflowTriggerAddRequestV1 }>
    | Readonly<{ kind: 'update'; request: WorkflowTriggerUpdateRequestV1 }>;

const REPEAT_STEP_ID = 'repeat-result';
const RETURN_TO_CHAT = { kind: 'originating_session' } as const;
const PERIOD_INPUT = {
    name: 'period', valueType: 'json', required: true, defaultFrom: { kind: 'previous_calendar_month' },
} as const satisfies WorkflowInputDefinition;
const PERIOD_BINDING = { kind: 'input', name: PERIOD_INPUT.name } as const;

function isCalendarPeriod(input: WorkflowInputDefinition): boolean {
    return input.name === PERIOD_INPUT.name && input.valueType === PERIOD_INPUT.valueType
        && input.required === true && typeof input.defaultFrom === 'object' && input.defaultFrom.kind === PERIOD_INPUT.defaultFrom.kind;
}

function readPromptStep(definition: WorkflowDefinitionV1) {
    const step = definition.blocks.length === 1 ? definition.blocks[0] : undefined;
    return step?.kind === 'step' && step.inputMode !== 'none' ? step : null;
}

function readRepeatScheduleSource(set: WorkflowTriggerSetV1) {
    if (set.target?.kind !== 'inline') return null;
    const { definition } = set.target;
    const step = readPromptStep(definition);
    if (!step) return null;
    const conversation = step.execution?.conversation ?? definition.defaults.conversation;
    const project = conversation?.kind === 'fresh' ? set.project ?? null : null;
    return { definition, step, conversation, project };
}

function buildRepeatResultTarget({ then, project }: RepeatResultForm) {
    if (project !== null) return buildTriggerTarget({ ...then, runsIn: { kind: 'newSession' } });
    const source = then.sourceDefinition;
    const step = source && readPromptStep(source);
    if (!source || !step || (step.execution?.conversation ?? source.defaults.conversation)?.kind !== 'fresh') {
        return buildTriggerTarget(then);
    }
    const conversation = { kind: 'origin_session' } as const;
    return buildTriggerTarget({ ...then, runsIn: undefined, sourceDefinition: {
        ...source,
        defaults: { ...source.defaults, conversation },
        blocks: [step.execution?.conversation
            ? { ...step, execution: { ...step.execution, conversation } }
            : step],
    } });
}

/** What the steps of one turn saved, as the held conversation shows it. */
function readSavedInTurn(
    turn: SessionTurnV1, session: RepeatResultSession, approvals: ReturnType<typeof readAnswerApprovalSaves>,
): readonly AnswerResult[] {
    const { startSeqInclusive: start, endSeqInclusive: end } = turn.transcriptAnchors ?? {};
    if (start === undefined) return [];
    return session.messages.flatMap(message => typeof message.seq === 'number' && message.seq >= start && (end == null || message.seq <= end)
        ? readSavedResults(message, approvals) : []);
}

/** The turn whose own step saved this version. A result the held conversation doesn't show being saved has none; its time proves nothing. */
export function findRepeatResultTurn(result: RepeatResultSubject, session?: RepeatResultSession): SessionTurnV1 | null {
    if (result.returned.by.kind !== 'session' || !session
        || result.serverId !== session.serverId || result.returned.by.id !== session.sessionId) return null;
    const approvals = readAnswerApprovalSaves(session.messages);
    return session.turns.find(turn => readSavedInTurn(turn, session, approvals)
        .some(saved => saved.artifactId === result.artifact.id && saved.bodyVersion === result.returnedVersion)) ?? null;
}

/** The words a person asked for the result with. A turn a Run started has its words in the Run. */
export function readRepeatTurnPrompt(turn: SessionTurnV1 | null, session?: RepeatResultSession): string {
    const seq = turn?.transcriptAnchors?.startUserMessageSeq;
    if (turn?.status !== 'completed' || turn.terminalAt === undefined || turn.initiator !== 'user' || seq === undefined) return '';
    const message = session?.messages.find(candidate => candidate.seq === seq);
    return message?.kind === 'user-text' ? message.text : '';
}

/** The words a Run made it with, when it is one prompt. */
export function readRepeatRunPrompt(run: Pick<WorkflowRunGetResultV1, 'definition'>): string {
    return readPromptStep(run.definition)?.document.text ?? '';
}

export function createRepeatResultForm(input: Readonly<{
    result: RepeatResultSubject;
    session?: RepeatResultSession;
    timezone: string;
}>): RepeatResultForm {
    const prompt = readRepeatTurnPrompt(findRepeatResultTurn(input.result, input.session), input.session);
    const schedule = { repeat: 'monthlyWeekday', ordinal: 'first', day: 1, hour: 9, minute: 0 } as const;
    return {
        enabled: true,
        project: null,
        when: { kind: 'schedule', schedule, expression: buildSimpleScheduleCron(schedule), timezone: input.timezone },
        then: { kind: 'sendPrompt', prompt, sourceDefinition: {
            version: 1,
            defaults: { conversation: { kind: 'origin_session' } },
            inputs: [PERIOD_INPUT],
            blocks: [{
                kind: 'step', id: REPEAT_STEP_ID, document: { text: prompt, references: [], attachments: [] },
                input: [PERIOD_BINDING], result: { kind: 'text' },
            }],
        } },
    };
}

export function findRepeatResultSchedules(sets: readonly WorkflowTriggerSetV1[], sessionId?: string): RepeatResultSchedule[] {
    const found: RepeatResultSchedule[] = [];
    for (const set of sets) {
        const scopeSessionId = set.scopeSessionId;
        if (!scopeSessionId || (sessionId !== undefined && scopeSessionId !== sessionId) || set.health !== 'available'
            || set.context?.executionTarget?.kind === 'detached_run') continue;
        const source = readRepeatScheduleSource(set);
        if (!source) continue;
        const { definition, step, conversation, project } = source;
        const writesIntoOrigin = conversation?.kind === 'origin_session'
            || (conversation?.kind === 'existing_session' && conversation.sessionId === scopeSessionId);
        const isRepeatStep = step.id === REPEAT_STEP_ID;
        if (!isRepeatStep && !definition.inputs.some(isCalendarPeriod)) continue;
        if (!writesIntoOrigin && (!isRepeatStep || project === null)) continue;
        for (const trigger of set.triggers) {
            if (trigger.kind === 'schedule') found.push({ set, trigger });
        }
    }
    return found;
}

export function readRepeatResultForm({ set, trigger }: RepeatResultSchedule): RepeatResultForm | null {
    const saved = readWorkflowTriggerSetForm(set, trigger.id);
    const source = readRepeatScheduleSource(set);
    if (!saved || saved.kind === 'observationOnly' || saved.when.kind !== 'schedule' || !source) return null;
    return { ...saved, project: source.project, when: saved.when,
        then: { kind: 'sendPrompt', prompt: source.step.document.text, sourceDefinition: source.definition } };
}

export function followRepeatResultSchedule(form: RepeatResultForm, when: RepeatResultForm['when']): RepeatResultForm {
    const source = form.then.sourceDefinition;
    const step = source && readPromptStep(source);
    if (!source || !step) return { ...form, when };
    const monthly = when.schedule?.repeat === 'monthlyWeekday';
    const hasPeriod = source.inputs.some(input => input.name === PERIOD_INPUT.name);
    if (monthly === hasPeriod) return { ...form, when };
    const otherBindings = step.input.filter(binding => binding.kind !== PERIOD_BINDING.kind || binding.name !== PERIOD_BINDING.name);
    return {
        ...form, when, then: { ...form.then, sourceDefinition: {
            ...source,
            inputs: monthly ? [...source.inputs, PERIOD_INPUT] : source.inputs.filter(input => input.name !== PERIOD_INPUT.name),
            blocks: [{ ...step, input: monthly ? [...otherBindings, PERIOD_BINDING] : otherBindings }],
        } },
    };
}

export function buildRepeatResultWrite(
    form: RepeatResultForm,
    result: Pick<ReturnedResultRow, 'artifact'>,
    sessionId: string,
    existing?: RepeatResultSchedule,
    originProject?: WorkflowProjectTargetV1,
): RepeatResultWrite | null {
    const edit = existing ? {
        automationId: existing.set.automationId, triggerId: existing.trigger.id, expectedRevision: existing.set.revision,
    } : undefined;
    if (edit && !form.enabled) return { kind: 'update', request: { ...edit, patch: { enabled: false } } };
    const target = buildRepeatResultTarget(form);
    const trigger = buildTriggerDefinition({ when: form.when, enabled: form.enabled, sessionId });
    if (target?.kind !== 'inline' || trigger?.kind !== 'schedule') return null;
    const resetProject = form.project === null && existing !== undefined && readRepeatScheduleSource(existing.set)?.project != null;
    if (resetProject && originProject === undefined) return null;
    const project = form.project ?? (resetProject ? originProject : undefined);
    const placement = project === undefined ? {} : { project };
    const delivery = form.project === null ? {} : { onComplete: RETURN_TO_CHAT };
    if (edit) {
        const { enabled, ...definition } = trigger;
        const request = WorkflowTriggerUpdateRequestV1Schema.safeParse({
            ...edit, patch: { enabled, target, trigger: definition, ...placement, ...(resetProject ? { onComplete: null } : delivery) },
        });
        return request.success ? { kind: 'update', request: request.data } : null;
    }
    const display = deriveAutomationDefinitionDisplayV1(presentReturnedResult(readReturnedArtifactReference(result.artifact)));
    const request = WorkflowTriggerAddRequestV1Schema.safeParse({ lifetimeSession: { sessionId, ...delivery }, display, target, trigger, ...placement });
    return request.success ? { kind: 'add', request: request.data } : null;
}

const CALENDAR_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export function readRepeatResultPeriod(selection: Readonly<{ at: number; timezone: string }> | Readonly<{ month: string }>): RepeatResultPeriod {
    if ('month' in selection) {
        if (!CALENDAR_MONTH.test(selection.month)) throw new RangeError('Invalid calendar month');
        const startDate = `${selection.month}-01`;
        const last = new Date(`${startDate}T00:00:00.000Z`);
        last.setUTCMonth(last.getUTCMonth() + 1, 0);
        return { startDate, endDate: last.toISOString().slice(0, 10) };
    }
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: selection.timezone, calendar: 'iso8601', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(selection.at);
    const month = `${parts.find(part => part.type === 'year')?.value}-${parts.find(part => part.type === 'month')?.value}`;
    return { startDate: `${month}-01`, endDate: `${month}-${parts.find(part => part.type === 'day')?.value}` };
}

export function buildRepeatResultRunRequest(form: RepeatResultForm, sessionId: string, period: RepeatResultPeriod): WorkflowRunNowRequest | null {
    const source = buildRepeatResultTarget(form);
    if (source?.kind !== 'inline') return null;
    return {
        source, originSessionId: sessionId, refusal: 'inline',
        ...(form.project === null ? {} : { project: form.project, onComplete: RETURN_TO_CHAT }),
        ...(source.definition.inputs.some(isCalendarPeriod) ? { inputs: { [PERIOD_INPUT.name]: period } } : {}),
    };
}

function readReturnedRunId({ returned }: Pick<ReturnedResultRow, 'returned'>): string | null {
    return returned.by.kind === 'workflow_run' ? returned.by.id : null;
}

export function readRepeatResultRunOutcome(runId: string, results: readonly ReturnedResultRow[], session?: RepeatResultSession): Readonly<{
    results: readonly ReturnedResultRow[];
    turnIds: readonly string[];
    /** What its turns in the conversation saved. */
    saved: readonly AnswerResult[];
}> {
    const turns = session?.turns.filter(turn => turn.workflowInvocation?.runId === runId) ?? [];
    const approvals = session && turns.length > 0 ? readAnswerApprovalSaves(session.messages) : null;
    return {
        results: results.filter(row => readReturnedRunId(row) === runId),
        turnIds: turns.map(turn => turn.turnId),
        saved: session && approvals ? turns.flatMap(turn => readSavedInTurn(turn, session, approvals)) : [],
    };
}

/** The Runs of this conversation that saved something; each one's own dates say which month is already here. */
export function readRepeatMadeRunIds(session: RepeatResultSession, results: readonly ReturnedResultRow[]): string[] {
    const runIds = new Set(results.flatMap(row => readReturnedRunId(row) ?? []));
    let approvals: ReturnType<typeof readAnswerApprovalSaves> | undefined;
    for (const turn of session.turns) {
        if (!turn.workflowInvocation) continue;
        approvals ??= readAnswerApprovalSaves(session.messages);
        if (readSavedInTurn(turn, session, approvals).length > 0) runIds.add(turn.workflowInvocation.runId);
    }
    return [...runIds];
}

export function readRepeatResultInputPeriod(inputs: WorkflowRunNowRequest['inputs']): RepeatResultPeriod | null {
    const period = inputs?.[PERIOD_INPUT.name];
    if (!isJsonObject(period) || typeof period.startDate !== 'string' || typeof period.endDate !== 'string') return null;
    return { startDate: period.startDate, endDate: period.endDate };
}

export function readWholeRepeatResultMonth(period: RepeatResultPeriod | null): string | null {
    if (period === null) return null;
    const month = period.startDate.slice(0, 7);
    if (!CALENDAR_MONTH.test(month)) return null;
    const full = readRepeatResultPeriod({ month });
    return period.startDate === full.startDate && period.endDate === full.endDate ? month : null;
}

export function readRepeatResultMonths(
    runs: readonly Readonly<{ run: Pick<WorkflowRunGetResultV1['run'], 'id'>; acceptedContext: Pick<WorkflowRunGetResultV1['acceptedContext'], 'inputs'> }>[],
    /** The Runs a kept result came from; the dates of any other prove no month. */
    madeByRunIds: readonly string[],
): string[] {
    const months = new Set<string>();
    for (const { run, acceptedContext } of runs) {
        if (!madeByRunIds.includes(run.id)) continue;
        const month = readWholeRepeatResultMonth(readRepeatResultInputPeriod(acceptedContext.inputs));
        if (month !== null) months.add(month);
    }
    return [...months].sort();
}
