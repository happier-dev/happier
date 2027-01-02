import type { Message } from '@happier-dev/session-core/messages';
import { describe, expect, it } from 'vitest';

import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerAddRequestV1Schema, WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import type { WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import type { ReturnedResultRow } from '../../results/useReturnedResults';

import { buildRepeatResultEventWrite, readRepeatResultEvent, readRepeatResultEventChoices } from './repeatResultEvent';
import { buildTriggerDefinition, buildTriggerTarget } from '../triggers/sessionTriggerForm';
import {
    buildRepeatResultRunRequest, buildRepeatResultWrite, createRepeatResultForm, findRepeatResultSchedules,
    followRepeatResultSchedule, readRepeatMadeRunIds, readRepeatResultForm, readRepeatResultMonths,
    readRepeatResultPeriod, readRepeatResultRunOutcome, readRepeatResultDelivery, type RepeatResultSession,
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
        health: 'available', target: retainedTarget,
        context: { executionTarget: { kind: 'session' }, repeatResult: true },
        triggers: [{ id: 'schedule', revision: 1, createdAt: 1, updatedAt: 1,
            triggerDefinitionEnvelope: null, kind: 'schedule', enabled: true,
            schedule: { kind: 'cron', scheduleExpr: '0 9 * * 1#1', everyMs: null, timezone }, nextRunAt: 100 }] });
}

describe('repeating a result on an Event', () => {
    const eventRef = { pluginId: 'com.acme.shop', localId: 'order-completed' };
    const catalog = [
        { eventRef: { pluginId: 'com.acme.files', localId: 'file-arrived' }, title: 'File arrived', pluginName: 'Files' },
        { eventRef, title: 'Order completed', pluginName: 'Shop' },
    ];

    it('puts events from the result sources first, and has no choices without a Session', () => {
        const sources = [{ name: 'Orders', icon: 'tag', pluginId: eventRef.pluginId }];
        expect(readRepeatResultEventChoices(null, catalog, sources)).toEqual([]);
        expect(readRepeatResultEventChoices(sessionId, catalog, sources)).toMatchObject([
            { title: 'Order completed', fromResult: true, sourceIcon: 'tag', when: { kind: 'pluginEvent', eventRef, value: null } },
            { title: 'File arrived', fromResult: false },
        ]);
    });

    it('writes the original Session and an occurrence input through an ordinary Event trigger', () => {
        const [choice] = readRepeatResultEventChoices(sessionId, catalog.slice(1), []);
        const when = { ...choice!.when, value: {
            kind: 'pluginEvent' as const, enabled: true, eventRef, sourceInstanceId: 'shop', sourceContractVersion: 1,
            sourceConfig: {}, displayLabel: 'Order completed', filter: null, maximumObservationAgeMs: null,
            observationTransport: { kind: 'checkpointedPull' as const,
                watcherMaterializationRef: { machineId: 'machine', pluginId: eventRef.pluginId, materializationId: 'observer' } },
        } };
        expect(buildRepeatResultEventWrite({ sessionId: null, result: row, when, prompt })).toBeNull();
        expect(buildRepeatResultEventWrite({ sessionId, result: row, when, prompt })).toMatchObject({
            kind: 'add',
            request: { lifetimeSession: { sessionId }, repeatResult: true, executionTarget: { kind: 'session' },
                trigger: { kind: 'pluginEvent', eventRef, enabled: true },
                target: { kind: 'inline', definition: { defaults: { conversation: { kind: 'origin_session' } },
                    inputs: [{ name: 'payload', valueType: 'json', required: true }],
                    blocks: [{ document: { text: prompt }, input: [{ kind: 'input', name: 'payload' }] }],
                } },
            },
        });
        expect(readRepeatResultEvent([readSavedSet('monthly', sessionId, { kind: 'workflow', ref: 'builtin:keep-going' })], sessionId)).toBeNull();
    });
});

describe('repeating a returned result', () => {
    it.each(['runWorkflow', 'doAction', 'notifyMe', 'session', 'backgroundRun'] as const)(
        'reopens and turns off a Repeat saved with %s',
        (choice) => {
            const initial = createRepeatResultForm({ result: row, session, timezone });
            const then = choice === 'runWorkflow'
                ? { kind: 'runWorkflow', ref: 'builtin:review-and-converge', inputs: {} } as const
                : choice === 'doAction'
                    ? { kind: 'doAction', actionId: 'session.list', input: {} } as const
                    : choice === 'notifyMe'
                        ? { kind: 'notifyMe', message: 'A monthly reminder', title: '', channels: [] } as const
                        : { ...initial.then, runsIn: choice === 'session'
                            ? { kind: 'session', sessionId: 'target-session', machineId: 'target-machine' } as const
                            : { kind: 'backgroundRun' } as const };
            const form = { ...initial, then };
            const write = buildRepeatResultWrite(form, row, sessionId);
            if (write?.kind !== 'add') throw new Error('test needs a new repeat');
            if ('observationOnly' in write.request) throw new Error('Expected a Repeat with a Workflow target');
            expect(write.request.lifetimeSession?.onComplete?.kind).toBe(
                choice === 'doAction' || choice === 'notifyMe' ? undefined : 'originating_session');
            expect(write.request.executionTarget?.kind ?? 'session').toBe(choice === 'backgroundRun' ? 'detached_run' : 'session');
            const saved = readSavedSet('repeat', sessionId, write.request.target);
            const [existing] = findRepeatResultSchedules([{
                ...saved, context: { executionTarget: write.request.executionTarget ?? { kind: 'session' }, repeatResult: write.request.repeatResult },
            }], sessionId);
            if (!existing) throw new Error('saved Repeat must appear in this chat');
            expect(readRepeatResultForm(existing)?.then).toMatchObject({ kind: then.kind,
                ...('runsIn' in then ? { runsIn: then.runsIn } : {}) });
            expect(readRepeatResultDelivery(form.then).returnsReport).toBe(
                choice === 'runWorkflow' ? undefined : choice !== 'doAction' && choice !== 'notifyMe');
            expect(buildRepeatResultWrite({ ...form, enabled: false }, row, sessionId, existing)).toMatchObject({
                kind: 'update', request: { patch: { enabled: false } },
            });
        },
    );

    it('saves an ordinary first-Monday schedule whose Session prompt consumes the occurrence period', () => {
        const form = createRepeatResultForm({ result: row, session, timezone });
        expect(form.project).toBeNull();
        const write = buildRepeatResultWrite(form, row, sessionId);
        if (write?.kind !== 'add') throw new Error('test needs a new repeat');
        expect(write.request).toMatchObject({ lifetimeSession: { sessionId }, repeatResult: true });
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

    it('uses the saved Repeat tag to distinguish otherwise identical chat schedules', () => {
        const form = createRepeatResultForm({ result: row, session, timezone });
        const write = buildRepeatResultWrite(form, row, sessionId);
        if (write?.kind !== 'add') throw new Error('test needs a new repeat');
        const { target } = write.request;
        expect(findRepeatResultSchedules([
            readSavedSet('first', sessionId, target), readSavedSet('disabled', sessionId, target, false),
            readSavedSet('account', null, target),
            { ...readSavedSet('ordinary', sessionId, target), context: { executionTarget: { kind: 'session' } } },
        ], sessionId).map(({ set, trigger }) => [set.automationId, set.enabled, trigger.nextRunAt])).toEqual([
            ['first', true, 100], ['disabled', false, 100],
        ]);
    });

    it('prepares an inline start with the local current dates or a full named month', () => {
        const form = createRepeatResultForm({ result: row, session, timezone });
        const period = readRepeatResultPeriod({ at: Date.parse('2026-03-01T04:30:00Z'), timezone });
        const request = buildRepeatResultRunRequest(form, sessionId, period);
        expect(request).not.toHaveProperty('onComplete');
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
        expect(reopened?.then).toMatchObject({ kind: 'sendPrompt', prompt });
        expect(reopened?.then).not.toHaveProperty('runsIn');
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

    it.each([
        { machineId: 'other-machine', directory: '/other/shop' },
        { directory: '~', sessionPlacement: { kind: 'preset', homeId: 'home', presetId: 'cloud' } },
    ] satisfies WorkflowRunsOnTargetV1[])('reopens the same repeat on %j and can switch it back to the chat', project => {
        const originProject = { machineId: 'chat-machine', directory: '/chat/shop' };
        const form = createRepeatResultForm({ result: row, session, timezone });

        const added = buildRepeatResultWrite({ ...form, project }, row, sessionId);
        if (added?.kind !== 'add') throw new Error('test needs a new repeat');
        expect(added.request).toMatchObject({
            lifetimeSession: { sessionId, onComplete: { kind: 'originating_session' } }, project,
            target: { definition: { defaults: { conversation: { kind: 'fresh' } } } },
        });
        expect(added.request.trigger).toMatchObject({ kind: 'schedule', schedule: { timezone } });

        const savedSet = { ...readSavedSet('repeat', sessionId, added.request.target), project: added.request.project };
        const schedules = findRepeatResultSchedules([savedSet], sessionId);
        expect(schedules).toHaveLength(1);
        const existing = schedules[0]!;
        const reopened = readRepeatResultForm(existing);
        if (!reopened) throw new Error('test needs the reopened repeat');
        expect(reopened.project).toEqual(project);

        const period = readRepeatResultPeriod({ month: '2024-02' });
        expect(buildRepeatResultRunRequest(reopened, sessionId, period)).toMatchObject({
            project, originSessionId: sessionId, onComplete: { kind: 'originating_session' }, inputs: { period },
            source: { definition: { defaults: { conversation: { kind: 'fresh' } } } },
        });
        expect(buildRepeatResultWrite(reopened, row, sessionId, existing)).toMatchObject({
            kind: 'update', request: { automationId: 'repeat', patch: { onComplete: { kind: 'originating_session' } } },
        });

        if (reopened.then.kind !== 'sendPrompt') throw new Error('test needs a prompt');
        const thisChat = { ...reopened, project: null, then: { ...reopened.then, runsIn: undefined } };
        expect(buildRepeatResultWrite(thisChat, row, sessionId, existing)).toBeNull();
        const updated = buildRepeatResultWrite(thisChat, row, sessionId, existing, originProject);
        if (updated?.kind !== 'update') throw new Error('test needs to edit the same repeat');
        expect(updated.request.patch).toHaveProperty('onComplete', null);
        expect(updated.request).toMatchObject({
            automationId: 'repeat', triggerId: 'schedule', expectedRevision: 1,
            patch: { project: originProject, target: { definition: { defaults: { conversation: { kind: 'origin_session' } } } } },
        });
        const [backHome] = findRepeatResultSchedules([{ ...readSavedSet('repeat', sessionId, updated.request.patch.target),
            project: updated.request.patch.project }], sessionId);
        expect(backHome && readRepeatResultForm(backHome)?.project).toBeNull();
    });

    it('makes the next ones in a new Session in the chat\'s own place, which the Home names', () => {
        const originProject = { machineId: 'chat-machine', directory: '/chat/shop' };
        const form = { ...createRepeatResultForm({ result: row, session, timezone }), project: originProject };
        const added = buildRepeatResultWrite(form, row, sessionId, undefined, originProject);
        if (added?.kind !== 'add') throw new Error('test needs a new repeat');
        expect(added.request).toMatchObject({ lifetimeSession: { sessionId, onComplete: { kind: 'originating_session' } },
            target: { definition: { defaults: { conversation: { kind: 'fresh' } } } } });
        expect(added.request).not.toHaveProperty('project');

        // The Home answers with the chat's Project as it knows it.
        const [here] = findRepeatResultSchedules([{ ...readSavedSet('repeat', sessionId, added.request.target), project: originProject }], sessionId);
        const reopened = readRepeatResultForm(here!);
        expect(reopened?.project).toEqual(originProject);
        const again = buildRepeatResultWrite(reopened!, row, sessionId, here, originProject);
        expect(again).toMatchObject({ kind: 'update', request: { patch: { onComplete: { kind: 'originating_session' } } } });
        expect(again?.kind === 'update' && again.request.patch).not.toHaveProperty('project');

        const [elsewhere] = findRepeatResultSchedules([{ ...readSavedSet('repeat', sessionId, added.request.target),
            project: { machineId: 'other-machine', directory: '/other/shop' } }], sessionId);
        expect(buildRepeatResultWrite(form, row, sessionId, elsewhere, originProject)).toMatchObject({ kind: 'update',
            request: { patch: { project: originProject, target: { definition: { defaults: { conversation: { kind: 'fresh' } } } } } } });
    });

    it('marks a completed month only when the exact returned Artifact and accepted dates match', () => {
        const run = (id: string, startDate: string, endDate: string) => ({
            run: { id }, acceptedContext: { inputs: { period: { startDate, endDate } } },
        });
        const fromRun = (id: string): ReturnedResultRow => ({ ...row, returned: { ...row.returned,
            by: { kind: 'workflow_run', id, sessionId: 'worker-session' }, forSessionId: sessionId } });
        const returned = [fromRun('exact'), fromRun('partial'), row];
        const held: RepeatResultSession = { ...session, turns: [{
            ...session.turns[0]!, workflowInvocation: { runId: 'session-only', invocationRecordId: 'invocation' },
        }] };
        expect(readRepeatResultMonths([
            run('exact', '2024-02-01', '2024-02-29'),
            run('partial', '2024-03-01', '2024-03-11'),
            run('session-only', '2024-04-01', '2024-04-30'),
            run('other', '2024-05-01', '2024-05-31'),
        ], readRepeatMadeRunIds(held, returned))).toEqual(['2024-02', '2024-04']);
        expect(readRepeatResultRunOutcome('exact', returned, held)).toEqual({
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
