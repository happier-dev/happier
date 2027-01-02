import { deriveAutomationDefinitionDisplayV1 } from '@happier-dev/protocol/automations/automationDefinitionDisplayV1';
import { isJsonObject, sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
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
import { WorkflowStepReportFileV1Schema, type WorkflowDefinitionV1, type WorkflowInputDefinition } from '@happier-dev/protocol/workflows/workflowV1';
import type { Message } from '@happier-dev/session-core/messages';

import { presentReturnedResult, readReturnedArtifactReference } from '../../results/returnedResult';
import type { ReturnedResultRow } from '../../results/useReturnedResults';
import { readAnswerApprovalSaves, readSavedResults, type AnswerResult } from '../../sessions/transcript/markers/answerResults';
import type { WorkflowRunNowRequest } from '../run/useWorkflowRunNowController';
import {
    buildTriggerDefinition,
    buildTriggerExecutionTarget,
    buildTriggerTarget,
    readWorkflowTriggerSetForm,
    type ExecutableTriggerFormValue,
    type TriggerRunsIn,
    type TriggerThenKind,
    type TriggerThenValue,
    type TriggerWhenValue,
} from '../triggers/sessionTriggerForm';
import { buildSimpleScheduleCron } from '../triggers/triggerSchedule';
import { workflowCloudProject, type WorkflowPresetPlacement } from '@/sync/domains/workflows/workflowProjectTarget';

export type RepeatResultSession = Readonly<{
    ownerAccountId?: string;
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
    then: Exclude<TriggerThenValue, { kind: 'kept' }>;
}>;
type RepeatPromptForm = RepeatResultForm & Readonly<{ then: Extract<TriggerThenValue, { kind: 'sendPrompt' }> }>;
export type RepeatResultPeriod = Readonly<{ startDate: string; endDate: string }>;
export type RepeatResultSchedule = Readonly<{
    set: WorkflowTriggerSetV1;
    trigger: Extract<WorkflowTriggerSetV1['triggers'][number], { kind: 'schedule' }>;
}>;
export type RepeatResultWrite =
    | Readonly<{ kind: 'add'; request: WorkflowTriggerAddRequestV1 }>
    | Readonly<{ kind: 'update'; request: WorkflowTriggerUpdateRequestV1 }>;

/**
 * Which of the schedule editor's choices still bring the result back as this one's next. The window draws exactly these.
 * A choice joins once this module writes it and reads it back as this repeat, and its Run reports to this chat:
 * today only a prompt's own step does, and only in the chat itself or in a new Session.
 */
export type RepeatResultReach = Readonly<{
    then: readonly TriggerThenKind[];
    runsIn: readonly TriggerRunsIn['kind'][];
    /** `A session…` may be another one than the chat the result belongs to. */
    otherSessions: boolean;
}>;
export const REPEAT_RESULT_REACH: RepeatResultReach = { then: ['sendPrompt', 'runWorkflow', 'doAction', 'notifyMe'], runsIn: ['newSession', 'session', 'backgroundRun'], otherSessions: true };

const REPEAT_STEP_ID = 'repeat-result';
const RETURN_TO_CHAT = { kind: 'originating_session' } as const;
const PERIOD_INPUT = {
    name: 'period', valueType: 'json', required: true, defaultFrom: { kind: 'previous_calendar_month' },
} as const satisfies WorkflowInputDefinition;
const PERIOD_BINDING = { kind: 'input', name: PERIOD_INPUT.name } as const;
const EVENT_INPUT = { name: 'payload', valueType: 'json', required: true } as const satisfies WorkflowInputDefinition;

function isCalendarPeriod(input: WorkflowInputDefinition): boolean {
    return input.name === PERIOD_INPUT.name && input.valueType === PERIOD_INPUT.valueType
        && input.required === true && typeof input.defaultFrom === 'object' && input.defaultFrom.kind === PERIOD_INPUT.defaultFrom.kind;
}

function readPromptStep(definition: WorkflowDefinitionV1) {
    const step = definition.blocks.length === 1 ? definition.blocks[0] : undefined;
    return step?.kind === 'step' && step.inputMode !== 'none' ? step : null;
}

export function repeatSupportsCloudReport(form: RepeatResultForm, sessionId: string): form is RepeatPromptForm {
    if (form.then.kind !== 'sendPrompt') return false;
    const { runsIn } = form.then;
    return runsIn === undefined || runsIn.kind === 'newSession' || (runsIn.kind === 'session' && runsIn.sessionId === sessionId);
}

export function readRepeatCloudReport(form: RepeatResultForm, result: RepeatResultSubject, sessionId: string) {
    if (!repeatSupportsCloudReport(form, sessionId)) return null;
    const source = form.then.sourceDefinition ?? buildRepeatPromptDefinition(form.then.prompt, form.when.schedule?.repeat === 'monthlyWeekday');
    const step = readPromptStep(source);
    if (!step) return null;
    const placement = form.project?.sessionPlacement;
    const chosen = placement?.kind === 'preset' && step.reportFile !== undefined;
    const { artifact, returnedVersion } = result;
    const declared = artifact.bodyVersion === returnedVersion ? WorkflowStepReportFileV1Schema.safeParse({
        name: artifact.provenance?.source?.path, mimeType: artifact.header?.mime,
    }).data : undefined;
    const reportFile = step.reportFile ?? declared;
    if (!reportFile) return null;
    return {
        chosen,
        select: (preset: Pick<WorkflowPresetPlacement, 'homeId' | 'presetId'>): RepeatResultForm => ({
            ...form, project: workflowCloudProject({ kind: 'preset', ...preset }),
            then: { ...form.then, runsIn: { kind: 'newSession' }, sourceDefinition: { ...source, blocks: [{ ...step, reportFile }] } },
        }),
        useChat: (): RepeatResultForm => ({ ...form, project: null, then: { ...form.then, runsIn: undefined } }),
    };
}

export function readRepeatResultDelivery(then: RepeatResultForm['then']): Readonly<{ returnsReport: boolean | undefined }> {
    if (then.kind === 'runWorkflow') return { returnsReport: undefined };
    return { returnsReport: then.kind === 'sendPrompt' };
}

function repeatDelivery(form: RepeatResultForm, sessionId: string) {
    if (readRepeatResultDelivery(form.then).returnsReport === false) return undefined;
    if (form.then.kind === 'sendPrompt') {
        const { runsIn } = form.then;
        if (runsIn?.kind === 'session' && runsIn.sessionId === sessionId) return undefined;
        if (runsIn === undefined && form.project === null) return undefined;
    }
    return RETURN_TO_CHAT;
}

function buildRepeatResultTarget(form: RepeatResultForm, sessionId: string) {
    if (form.then.kind !== 'sendPrompt') return buildTriggerTarget(form.then);
    const runsIn = form.then.runsIn ?? (form.project === null ? undefined : { kind: 'newSession' } as const);
    const inOrigin = runsIn === undefined || (runsIn.kind === 'session' && runsIn.sessionId === sessionId);
    const source = form.then.sourceDefinition ?? buildRepeatPromptDefinition(form.then.prompt, form.when.schedule?.repeat === 'monthlyWeekday');
    const step = readPromptStep(source);
    if (!step) return null;
    const { reportFile, ...ordinaryStep } = step;
    const nextStep = form.project?.sessionPlacement?.kind === 'preset' && reportFile ? { ...ordinaryStep, reportFile } : ordinaryStep;
    const conversation = { kind: 'origin_session' } as const;
    return buildTriggerTarget({ ...form.then, runsIn: inOrigin ? undefined : runsIn, sourceDefinition: {
        ...source,
        ...(inOrigin ? { defaults: { ...source.defaults, conversation } } : {}),
        blocks: [inOrigin && step.execution?.conversation ? { ...nextStep, execution: { ...step.execution, conversation } } : nextStep],
    } });
}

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
    const approvals = readAnswerApprovalSaves(session.messages, session.ownerAccountId);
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
}>): RepeatPromptForm {
    const prompt = readRepeatTurnPrompt(findRepeatResultTurn(input.result, input.session), input.session);
    const schedule = { repeat: 'monthlyWeekday', ordinal: 'first', day: 1, hour: 9, minute: 0 } as const;
    return {
        enabled: true,
        project: null,
        when: { kind: 'schedule', schedule, expression: buildSimpleScheduleCron(schedule), timezone: input.timezone },
        then: { kind: 'sendPrompt', prompt, sourceDefinition: buildRepeatPromptDefinition(prompt, true) },
    };
}

export function buildRepeatEventPromptDefinition(prompt: string): WorkflowDefinitionV1 {
    return buildRepeatPromptDefinition(prompt, false, EVENT_INPUT);
}

function buildRepeatPromptDefinition(prompt: string, monthly: boolean, eventInput?: typeof EVENT_INPUT): WorkflowDefinitionV1 {
    const input = monthly ? PERIOD_INPUT : eventInput;
    return {
        version: 1,
        defaults: { conversation: { kind: 'origin_session' } },
        inputs: input ? [input] : [],
        finalOutput: { kind: 'result', producer: { blockId: REPEAT_STEP_ID, scope: { kind: 'current' } }, path: [] },
        blocks: [{
            kind: 'step', id: REPEAT_STEP_ID, document: { text: prompt, references: [], attachments: [] },
            input: input ? [{ kind: 'input', name: input.name }] : [], result: { kind: 'text' },
        }],
    };
}

export function findRepeatResultSchedules(sets: readonly WorkflowTriggerSetV1[], sessionId?: string): RepeatResultSchedule[] {
    return sets.flatMap(set => {
        if (!set.scopeSessionId || (sessionId !== undefined && set.scopeSessionId !== sessionId)
            || set.health !== 'available' || set.context?.repeatResult !== true) return [];
        return set.triggers.flatMap(trigger => trigger.kind === 'schedule' ? [{ set, trigger }] : []);
    });
}

export function readRepeatResultForm({ set, trigger }: RepeatResultSchedule): RepeatResultForm | null {
    const saved = readWorkflowTriggerSetForm(set, trigger.id, isCalendarPeriod);
    if (!saved || saved.kind === 'observationOnly' || saved.when.kind !== 'schedule' || saved.then.kind === 'kept') return null;
    const inOrigin = saved.then.kind === 'sendPrompt' && saved.then.runsIn === undefined;
    return { ...saved, when: saved.when, then: saved.then, project: inOrigin ? null : set.project ?? null };
}

export function followRepeatResultSchedule(form: RepeatResultForm, when: RepeatResultForm['when']): RepeatResultForm {
    if (form.then.kind !== 'sendPrompt') return { ...form, when };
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
    const target = buildRepeatResultTarget(form, sessionId);
    const trigger = buildTriggerDefinition({ when: form.when, enabled: form.enabled, sessionId });
    if (!target || trigger?.kind !== 'schedule') return null;
    const previousProject = existing?.set.project ?? undefined;
    const resetProject = form.project === null && existing !== undefined
        && readRepeatResultForm(existing)?.project != null;
    if (resetProject && originProject === undefined) return null;
    const nextProject = form.project ?? (resetProject ? originProject : undefined);
    const project = nextProject === undefined || sameStrictJsonValue(nextProject, previousProject ?? originProject)
        ? undefined : nextProject;
    const placement = project === undefined ? {} : { project };
    const onComplete = repeatDelivery(form, sessionId);
    const executionTarget = buildTriggerExecutionTarget(form.then);
    const inputs = form.then.kind === 'runWorkflow' ? form.then.inputs : undefined;
    if (edit) {
        const { enabled, ...definition } = trigger;
        const request = WorkflowTriggerUpdateRequestV1Schema.safeParse({
            ...edit, patch: { enabled, target, trigger: definition, ...placement, executionTarget,
                inputs: inputs ?? {}, onComplete: onComplete ?? null },
        });
        return request.success ? { kind: 'update', request: request.data } : null;
    }
    const display = deriveAutomationDefinitionDisplayV1(presentReturnedResult(readReturnedArtifactReference(result.artifact)));
    const request = WorkflowTriggerAddRequestV1Schema.safeParse({
        lifetimeSession: { sessionId, ...(onComplete ? { onComplete } : {}) },
        repeatResult: true, display, target, trigger, executionTarget, ...(inputs ? { inputs } : {}), ...placement,
    });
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
    if (form.then.kind !== 'sendPrompt') return null;
    const source = buildRepeatResultTarget(form, sessionId);
    if (source?.kind !== 'inline') return null;
    const onComplete = repeatDelivery(form, sessionId);
    return {
        source, originSessionId: sessionId, refusal: 'inline',
        ...(form.project === null ? {} : { project: form.project }),
        ...(onComplete === undefined ? {} : { onComplete }),
        ...(form.then.runsIn?.kind !== 'backgroundRun' ? {} : { executionTarget: { kind: 'detached_run' } }),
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
    const approvals = session && turns.length > 0 ? readAnswerApprovalSaves(session.messages, session.ownerAccountId) : null;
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
        approvals ??= readAnswerApprovalSaves(session.messages, session.ownerAccountId);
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
