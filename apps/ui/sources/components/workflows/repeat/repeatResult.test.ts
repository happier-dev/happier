import type { Message } from '@happier-dev/session-core/messages';
import { describe, expect, it } from 'vitest';

import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerAddRequestV1Schema, WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import type { ReturnedResultRow } from '../../results/useReturnedResults';

import { buildTriggerDefinition, buildTriggerTarget } from '../triggers/sessionTriggerForm';
import {
    buildRepeatResultRunRequest, buildRepeatResultWrite, createRepeatResultForm, findRepeatResultSchedules,
    followRepeatResultSchedule, readRepeatResultForm, readRepeatResultMonths,
    readRepeatResultPeriod, readRepeatResultRunOutcome, type RepeatResultSession,
} from './repeatResult';

const sessionId = 'result-session';
const timezone = 'America/Los_Angeles';
const prompt = '  Review the shop and make the monthly report.\n';
const origin = { serverId: 'home', returned: { v: 1, at: 25, by: { kind: 'session', id: sessionId } } } as const;
/** The Agent's own step that kept the page: the one proof of which turn made it. */
const savingStep = (seq: number, artifactId: string): Message => ({
    kind: 'tool-call', id: `saved-${seq}`, localId: null, seq, createdAt: seq, children: [],
    tool: { id: `tool-${seq}`, name: 'mcp__happier__action_execute', state: 'completed', createdAt: seq, startedAt: seq, completedAt: seq, description: null,
        input: { actionId: 'artifact.publish_from_file', input: { path: 'report.html', title: 'Shop report' } },
        result: { ok: true, result: { artifactId, revision: { headerVersion: 1, bodyVersion: 1 } } } },
}) as Message;
const session: RepeatResultSession = {
    serverId: origin.serverId, sessionId,
    turns: [
        { turnId: 'first', initiator: 'user', status: 'completed', startedAt: 10, updatedAt: 30, terminalAt: 30,
            transcriptAnchors: { startUserMessageSeq: 4, startSeqInclusive: 4, endSeqInclusive: 6 } },
        { turnId: 'later', initiator: 'user', status: 'completed', startedAt: 35, updatedAt: 50, terminalAt: 50,
            transcriptAnchors: { startUserMessageSeq: 8, startSeqInclusive: 8, endSeqInclusive: 10 } },
    ],
    messages: [
        { kind: 'user-text', id: 'original', localId: null, seq: 4, text: prompt, createdAt: 10 },
        savingStep(5, 'monthly-report'),
        { kind: 'user-text', id: 'unrelated', localId: null, seq: 8, text: 'Change the subject', createdAt: 35 },
    ],
};

const row: ReturnedResultRow = {
    ...origin,
    key: 'monthly-report',
    returnedVersion: 1,
    latestVersion: 1,
    artifact: { id: 'monthly-report', title: 'Shop report', isDecrypted: true, headerVersion: 1, seq: 1, createdAt: 25, updatedAt: 25 },
};

function readSavedSet(automationId: string, scopeSessionId: string | null, retainedTarget: unknown, enabled = true) {
    return WorkflowTriggerSetV1Schema.parse({ automationId, scopeSessionId, revision: 1, enabled,
        health: 'available', target: retainedTarget, triggers: [{ id: 'schedule', revision: 1, createdAt: 1, updatedAt: 1,
            triggerDefinitionEnvelope: null, kind: 'schedule', enabled: true,
            schedule: { kind: 'cron', scheduleExpr: '0 9 * * 1#1', everyMs: null, timezone }, nextRunAt: 100 }] });
}

describe('repeating a returned result', () => {
    it('saves an ordinary first-Monday schedule whose Session prompt consumes the occurrence period', () => {
        const form = createRepeatResultForm({ result: row, session, timezone });
        const trigger = buildTriggerDefinition({ when: form.when, enabled: form.enabled, sessionId });
        const target = buildTriggerTarget(form.then);
        expect(trigger).toMatchObject({
            kind: 'schedule', schedule: { kind: 'cron', scheduleExpr: '0 9 * * 1#1', timezone },
        });
        const accepted = WorkflowTriggerAddRequestV1Schema.parse({ lifetimeSession: { sessionId }, target, trigger });
        expect(accepted).toMatchObject({ target: { kind: 'inline', definition: {
            defaults: { conversation: { kind: 'origin_session' } },
            inputs: [{ name: 'period', valueType: 'json', required: true, defaultFrom: { kind: 'previous_calendar_month' } }],
            blocks: [{ kind: 'step', document: { text: prompt }, input: [{ kind: 'input', name: 'period' }] }],
        } } });
    });

    it('leaves the prompt blank for unloaded or differently scoped history and will not launch the blank draft', () => {
        for (const held of [undefined, { ...session, serverId: 'other-home' }, { ...session, messages: [session.messages[2]!] }]) {
            const form = createRepeatResultForm({ result: row, session: held, timezone });
            expect(form.then.prompt).toBe('');
            expect(buildRepeatResultRunRequest(form, sessionId, readRepeatResultPeriod({ month: '2024-02' }))).toBeNull();
        }
    });

    it('reopens every matching schedule and leaves an account schedule or a different destination out', () => {
        const form = createRepeatResultForm({ result: row, session, timezone });
        const target = buildTriggerTarget(form.then);
        if (target?.kind !== 'inline') throw new Error('test needs a runnable inline target');
        const moved = { ...target, definition: { ...target.definition, defaults: {
            conversation: { kind: 'existing_session', sessionId: 'other-session', machineId: 'machine' },
        } } };
        expect(findRepeatResultSchedules([
            readSavedSet('first', sessionId, target), readSavedSet('disabled', sessionId, target, false),
            readSavedSet('account', null, target), readSavedSet('other', sessionId, moved),
        ], sessionId).map(({ set, trigger }) => [set.automationId, set.enabled, trigger.nextRunAt])).toEqual([
            ['first', true, 100], ['disabled', false, 100],
        ]);
    });

    it('prepares an inline start with the local current dates or a full named month', () => {
        const form = createRepeatResultForm({ result: row, session, timezone });
        const period = readRepeatResultPeriod({ at: Date.parse('2026-03-01T04:30:00Z'), timezone });
        const request = buildRepeatResultRunRequest(form, sessionId, period);
        expect(request).toMatchObject({ originSessionId: sessionId, inputs: { period: {
            startDate: '2026-02-01', endDate: '2026-02-28',
        } } });
        const parsed = WorkflowRunStartRequestV1Schema.parse({
            runId: '11111111-1111-4111-8111-111111111111', source: request?.source, inputs: request?.inputs,
        });
        expect(parsed.source).toMatchObject(buildTriggerTarget(form.then)!);
        expect(readRepeatResultPeriod({ month: '2024-02' })).toEqual({ startDate: '2024-02-01', endDate: '2024-02-29' });
    });

    it('edits Repeats through the existing trigger requests and reads a saved nonmonthly form back', () => {
        const monthly = createRepeatResultForm({ result: row, session, timezone });
        expect(buildRepeatResultWrite(monthly, row, sessionId)).toMatchObject({
            kind: 'add', request: { lifetimeSession: { sessionId }, display: { name: 'Shop report', description: null } },
        });
        expect(buildRepeatResultWrite({ ...monthly, then: { ...monthly.then, prompt: '' } }, row, sessionId)).toBeNull();
        expect(buildRepeatResultWrite({ ...monthly, when: { ...monthly.when, schedule: null, expression: '' } }, row, sessionId)).toBeNull();

        const daily = followRepeatResultSchedule(monthly, {
            ...monthly.when, schedule: { repeat: 'daily', day: 1, hour: 9, minute: 0 },
        });
        expect(buildTriggerTarget(daily.then)).toMatchObject({ definition: { inputs: [],
            blocks: [{ document: { text: prompt }, input: [] }] } });
        const edited = followRepeatResultSchedule(daily, monthly.when);
        expect(buildTriggerTarget(edited.then)).toEqual(buildTriggerTarget(monthly.then));

        const savedSet = readSavedSet('repeat', sessionId, buildTriggerTarget(monthly.then));
        const [existing] = findRepeatResultSchedules([savedSet], sessionId);
        if (!existing) throw new Error('test needs a saved repeat schedule');
        const reopened = readRepeatResultForm(existing);
        expect(reopened?.then.prompt).toBe(prompt);
        expect(reopened?.then.runsIn).toBeUndefined();
        expect(buildRepeatResultWrite(daily, row, sessionId, existing)).toMatchObject({
            kind: 'update',
            request: { automationId: 'repeat', triggerId: 'schedule', expectedRevision: 1,
                patch: { enabled: true, trigger: { schedule: { scheduleExpr: '0 9 * * *' } }, target: { definition: { inputs: [] } } } },
        });
        expect(buildRepeatResultWrite({ ...monthly, enabled: false }, row, sessionId, existing)).toEqual({
            kind: 'update', request: { automationId: 'repeat', triggerId: 'schedule', expectedRevision: 1, patch: { enabled: false } },
        });

        const dailySet = readSavedSet('repeat', sessionId, buildTriggerTarget(daily.then));
        const found = findRepeatResultSchedules([{ ...dailySet, triggers: dailySet.triggers.map(trigger =>
            trigger.kind === 'schedule' && trigger.schedule.kind === 'cron'
                ? { ...trigger, schedule: { ...trigger.schedule, scheduleExpr: '0 9 * * *' } } : trigger) }], sessionId);
        expect(found).toHaveLength(1);
        expect(readRepeatResultForm(found[0]!)?.when.schedule?.repeat).toBe('daily');
    });

    it('marks a completed month only when the exact returned Artifact and accepted dates match', () => {
        const run = (id: string, startDate: string, endDate: string) => ({
            run: { id }, acceptedContext: { inputs: { period: { startDate, endDate } } },
        });
        const fromRun = (id: string): ReturnedResultRow => ({ ...row, returned: { ...row.returned,
            by: { kind: 'workflow_run', id, sessionId } } });
        expect(readRepeatResultMonths([
            run('exact', '2024-02-01', '2024-02-29'),
            run('partial', '2024-03-01', '2024-03-11'),
            run('session-only', '2024-04-01', '2024-04-30'),
        ], ['exact', 'partial'])).toEqual(['2024-02']);
        expect(readRepeatResultRunOutcome('exact', [fromRun('exact'), row])).toEqual({
            results: [fromRun('exact')], turnIds: [], saved: [],
        });
    });

    it('never takes a turn for the maker because of the time', () => {
        const unproved = { ...session, messages: session.messages.filter(message => message.kind !== 'tool-call') };
        expect(createRepeatResultForm({ result: row, session: unproved, timezone }).then.prompt).toBe('');
    });

    it('finds what a Run saved while it worked in the conversation, and nothing another turn saved', () => {
        const exact: RepeatResultSession = { ...session, turns: [session.turns[0]!, {
            ...session.turns[1]!, workflowInvocation: { runId: 'run', invocationRecordId: 'invocation' },
        }], messages: [...session.messages, savingStep(9, 'next-report')] };
        expect(readRepeatResultRunOutcome('run', [], exact)).toMatchObject({ results: [], turnIds: ['later'], saved: [{ artifactId: 'next-report', bodyVersion: 1 }] });
        expect(readRepeatResultRunOutcome('other', [], exact)).toEqual({ results: [], turnIds: [], saved: [] });
    });
});
