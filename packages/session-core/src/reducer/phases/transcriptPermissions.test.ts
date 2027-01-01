import { describe, expect, it } from 'vitest';
import { namespaceSidechainCallId } from '@happier-dev/protocol/tools/v2/subAgentFamilies';

import { listPendingPermissionRequests } from '../../pending/listPendingRequests.js';
import { normalizeRawMessage, type NormalizedMessage } from '../../raw/index.js';
import { AgentStateSchema } from '../../state/agentState.js';
import { applyReducedMessages, type OrderedTranscript } from '../../transcript/orderedMessages.js';
import { createReducer, projectSidechainMessages, reducer } from '../reducer.js';

const nativeChoices = { requirementId: 'write', source: 'agent', choices: [
    { id: 'allow', label: 'Allow', decision: 'approved', scope: 'once', response: { approved: true, decision: 'approved' } },
] };

function row(seq: number, data: Record<string, unknown>, meta?: Record<string, unknown>): NormalizedMessage {
    const normalized = normalizeRawMessage(`row-${seq}`, `row-${seq}`, seq * 100,
        { role: 'agent', content: { type: 'acp', agentId: 'claude', data }, ...(meta ? { meta } : {}) }, { seq });
    if (!normalized) throw new Error(`row ${seq} was not readable`);
    return normalized;
}

const task = (seq: number) => row(seq, { type: 'tool-call', callId: 'task', id: 'task', name: 'Task', input: { prompt: 'Write it' } });
const call = (seq: number) => row(seq, { type: 'tool-call', callId: 'write', id: 'write', name: 'Write', input: { file_path: 'a.txt' }, sidechainId: 'task' });
const pending = (seq: number) => row(seq, { type: 'tool-call', callId: 'write', id: 'pending', name: 'Write', input: { file_path: 'a.txt' },
    permission: { id: 'write', status: 'pending', nativeChoices } });
const settled = (seq: number, status = 'approved') => row(seq, { type: 'tool-call', callId: 'write', id: 'settled', name: 'Write', input: {},
    permission: { id: 'write', status } });

function apply(batches: readonly NormalizedMessage[][]) {
    const state = createReducer();
    let transcript: OrderedTranscript = { messageIdsOldestFirst: [], messagesById: {} };
    for (const batch of batches) {
        const update = reducer(state, batch);
        transcript = applyReducedMessages(transcript, update.messages, update.removedRootMessageIds);
    }
    return transcript.messageIdsOldestFirst.flatMap(id => {
        const message = transcript.messagesById[id];
        return message?.kind === 'tool-call' ? [message] : [];
    });
}

describe('permission rows in the transcript', () => {
    it('projects the first plan ID from pending and settled transcript rows', () => {
        const plan = (seq: number, status: 'pending' | 'denied', revisesPlanRequestId?: string) => row(seq, {
            type: 'tool-call', callId: 'second-plan', id: `permission-request:second-plan:100:${status === 'pending' ? 'pending' : 'settled'}`,
            name: 'ExitPlanMode', input: { plan: 'The changed plan' },
            permission: { id: 'second-plan', status, nativeChoices, revisesPlanRequestId },
        });
        const pending = plan(1, 'pending', 'first-plan');
        const settled = plan(2, 'denied', 'first-plan');
        const offered = apply([[pending]]);
        expect(offered).toMatchObject([{ tool: { permission: { status: 'pending', revisesPlanRequestId: 'first-plan' } } }]);
        expect(listPendingPermissionRequests({ sessionId: 'session', active: true, agentState: null, permissionRelationship: 'sharedApprover',
            actionConfirmations: null, presentationCompletedRequests: null, projected: null }, offered))
            .toMatchObject([{ id: 'second-plan', requestCreatedAt: 100, revisesPlanRequestId: 'first-plan' }]);
        expect(apply([[pending], [settled]])).toMatchObject([{ tool: { permission: { status: 'denied', revisesPlanRequestId: 'first-plan' } } }]);
        expect(apply([[plan(1, 'pending')]])[0]?.tool.permission).not.toHaveProperty('revisesPlanRequestId');
    });

    it('keeps a permission without its tool call in sequence when paging through older history', () => {
        const state = createReducer();
        let transcript: OrderedTranscript = { messageIdsOldestFirst: [], messagesById: {} };
        const text = (seq: number, label: string, createdAt = seq * 100): NormalizedMessage => ({
            id: `row-${seq}`, localId: null, seq, createdAt,
            isSidechain: false, role: 'user', content: { type: 'text', text: label },
        });
        const loadPage = (rows: NormalizedMessage[], atStart: boolean) => {
            const update = reducer(state, rows, null, [], { mainHistoryStartLoaded: atStart });
            transcript = applyReducedMessages(transcript, update.messages, update.removedRootMessageIds);
            return transcript.messageIdsOldestFirst.map(id => {
                const message = transcript.messagesById[id]!;
                if (message.kind === 'user-text') return message.text;
                if (message.kind === 'tool-call') return message.tool.permission?.status;
                return message.kind;
            });
        };
        // The call is on a newer, unloaded page. Adjacent stored rows can share a millisecond.
        expect(loadPage([text(803, 'before'), pending(804), text(805, 'after', 80400)], false))
            .toEqual(['before', 'pending', 'after']);
        expect(loadPage([text(801, 'earlier'), text(802, 'next earlier')], false))
            .toEqual(['earlier', 'next earlier', 'before', 'pending', 'after']);
    });

    it('mark a subagent call in place, live and after reopening', () => {
        const rows = [task(1), call(2), pending(3)];
        for (const batches of [rows.map(item => [item]), [rows]]) {
            const roots = apply(batches);
            expect(roots.map(message => message.tool.id)).toEqual(['task']);
            expect(roots[0]!.children).toMatchObject([{ tool: { id: 'write', permission: { status: 'pending', nativeChoices } } }]);
            const answered = apply([...batches, [settled(4)]]);
            expect(answered.map(message => message.tool.id)).toEqual(['task']);
            expect(answered[0]!.children).toMatchObject([{ tool: { state: 'running', permission: { status: 'approved' } } }]);
        }
    });

    it.each(['same batch', 'settlement first', 'call first'])('applies a Run refusal to its own call (%s)', order => {
        const originalCall = call(2);
        const otherCall = row(3, { type: 'tool-call', callId: 'write', name: 'Write', input: { file_path: 'b.txt' }, sidechainId: 'other' });
        const refusal = row(4, { type: 'tool-call', callId: 'run-request', id: 'permission-request:run-request:200:settled',
            name: 'Write', input: {}, sidechainId: 'task',
            permission: { id: 'run-request', status: 'denied', decision: 'denied', toolCallId: 'write' } });
        const batches = order === 'same batch' ? [[originalCall, otherCall, refusal]]
            : order === 'settlement first' ? [[otherCall, refusal], [originalCall]] : [[originalCall, otherCall], [refusal]];
        const state = createReducer();
        for (const batch of batches) reducer(state, batch);
        expect(toolRows(projectSidechainMessages(state, 'task'))).toMatchObject([
            { id: 'write', input: { file_path: 'a.txt' }, permission: { status: 'denied', decision: 'denied' } },
        ]);
        expect(toolRows(projectSidechainMessages(state, 'other'))).toMatchObject([{ id: 'write', input: { file_path: 'b.txt' } }]);
        expect(toolRows(projectSidechainMessages(state, 'other'))[0]!.permission).toBeUndefined();
    });

    it('settle a subagent call that arrived after its request', () => {
        const [root] = apply([[task(1)], [pending(2)], [call(3)], [settled(4)]]).filter(message => message.tool.id === 'task');
        expect(root!.children).toMatchObject([{ tool: { id: 'write', permission: { status: 'approved' } } }]);
    });

    it.each(['approved', 'denied'])('reuses the command card for a %s request in every arrival order', status => {
        const parent = row(1, { type: 'tool-call', callId: 'script', id: 'script', name: 'Script', input: { code: 'run()' } });
        const input = { command: 'echo made', cwd: '/work' };
        const bash = row(2, { type: 'tool-call', callId: 'exec-1', id: 'exec-1', name: 'Bash', input, sidechainId: 'script' });
        const offer = row(3, { type: 'tool-call', callId: 'exec-1', id: 'permission-request:exec-1:300:pending',
            name: 'Bash', input, permission: { id: 'exec-1', status: 'pending', turnId: 'native-turn-1', nativeChoices } });
        const answer = row(4, { type: 'tool-call', callId: 'exec-1', id: 'permission-request:exec-1:300:settled',
            name: 'Bash', input, permission: { id: 'exec-1', status, turnId: 'native-turn-1' } });
        const output = status === 'approved'
            ? { status: 'failed', aggregatedOutput: 'namespace failure', exitCode: 1 }
            : { status: 'declined', aggregatedOutput: null, exitCode: null };
        const result = row(5, { type: 'tool-result', callId: 'exec-1', id: 'result', output,
            isError: status === 'approved', sidechainId: 'script' }, { source: 'runtime', runtimeEventKind: 'tool-result' });
        for (const batches of [
            [[parent, bash, offer, answer, result]],
            [[parent], [offer], [answer], [bash], [result]],
            [[parent], [answer], [offer], [result], [bash]],
            [[offer], [answer], [result], [bash], [parent]],
            [[parent, bash], [offer], [result], [answer]],
        ]) {
            const roots = apply(batches);
            expect(roots.map(message => message.tool.name), batches.map(batch => batch.map(message => message.seq).join(',')).join(' / ')).toEqual(['Script']);
            expect(roots[0]!.children).toMatchObject([{ tool: { id: 'exec-1', permission: { status }, result: output } }]);
        }
    });

    it.each([undefined, 'native-turn'])('shows a stored write refusal even without a tool call (%s)', turnId => {
        const refusal = row(1, { type: 'tool-call', callId: 'write', name: 'Write', input: { file_path: 'a.txt' },
            permission: { id: 'write', status: 'denied', decision: 'denied', reason: 'plan_write_refused',
                ...(turnId ? { turnId, toolCallId: 'write' } : {}) } });
        expect(apply([[refusal]])).toMatchObject([
            { tool: { name: 'Write', state: 'error', permission: { status: 'denied', reason: 'plan_write_refused' } } },
        ]);
    });

    it.each([
        { stored: 'The person changed your plan.', read: 'The person changed your plan.' },
        { stored: 'Private words of the answer', read: undefined },
    ])('tell everybody in the Session that a plan was changed, and no other stored words ($stored)', ({ stored, read }) => {
        const plan = (seq: number, status: 'pending' | 'denied') => row(seq, { type: 'tool-call', callId: 'plan',
            id: `permission-request:plan:100:${status === 'pending' ? 'pending' : 'settled'}`, name: 'ExitPlanMode', input: { plan: 'Summer sale' },
            permission: { id: 'plan', status, turnId: 'native-turn', toolCallId: 'elicitation', nativeChoices,
                ...(status === 'denied' ? { decision: 'denied', reason: stored } : {}) } });
        const [message] = apply([[plan(1, 'pending')], [plan(2, 'denied')]]);
        expect(message!.tool.permission).toMatchObject({ status: 'denied' });
        expect(message!.tool.permission?.reason).toBe(read);
    });

    it('finish an approved request that belongs to no call', () => {
        expect(apply([[pending(1)], [settled(2)]])).toMatchObject([{ tool: { id: 'write', state: 'completed', permission: { status: 'approved' } } }]);
    });

    it.each([[[1], [2]], [[1, 2]]])('say what a call that came without its command wants to run (%j)', (...batches) => {
        const rows = [
            row(1, { type: 'tool-call', callId: 'bash', id: 'bash', name: 'Bash', input: { description: 'Print' } }),
            row(2, { type: 'tool-call', callId: 'bash', id: 'asked', name: 'Bash', input: { command: 'printf hello' },
                permission: { id: 'bash', status: 'pending', nativeChoices } }),
        ];
        const answered = apply([...batches.map(seqs => seqs.map(seq => rows[seq - 1]!)),
            [row(3, { type: 'tool-call', callId: 'bash', id: 'settled', name: 'Bash', input: {}, permission: { id: 'bash', status: 'approved' } })]]);
        expect(answered).toMatchObject([{ tool: { input: { description: 'Print', command: 'printf hello' }, permission: { status: 'approved' } } }]);
        expect(apply(batches.map(seqs => seqs.map(seq => rows[seq - 1]!)))).toMatchObject([
            { tool: { id: 'bash', input: { description: 'Print', command: 'printf hello' }, permission: { status: 'pending' } } }]);
    });

    it('do not reopen a call that already has its result', () => {
        const rootCall = row(1, { type: 'tool-call', callId: 'write', id: 'write', name: 'Write', input: { file_path: 'a.txt' } });
        const result = row(3, { type: 'tool-result', callId: 'write', id: 'result', output: 'done' }, { source: 'runtime', runtimeEventKind: 'tool-result' });
        const [message] = apply([[rootCall, pending(2), result]]);
        expect(message!.tool).toMatchObject({ state: 'completed', result: 'done' });
        expect(message!.tool.permission).toBeUndefined();
    });
});

const turnId = 'turn-current';
const toolCallId = 'native-write';
const requestId = 'request-approval';
const sidechainId = 'attached-run';
const linkedRequest = { tool: 'Write', arguments: { file_path: 'a.txt' }, createdAt: 100, turnId, toolCallId, nativeChoices };

function nativeCall(seq: number, scope: { turnId?: string; sidechainId?: string }) {
    const id = scope.sidechainId ? namespaceSidechainCallId({ sidechainId: scope.sidechainId, toolCallId }) : toolCallId;
    return row(seq, { type: 'tool-call', callId: id, name: 'Write', input: { file_path: 'a.txt', mode: 'write' },
        ...(scope.sidechainId ? { sidechainId: scope.sidechainId } : {}) },
    scope.turnId ? { source: 'runtime', runtimeTurnId: scope.turnId } : undefined);
}

const toolRows = (messages: readonly Message[]) => messages.flatMap(message => message.kind === 'tool-call' ? [message.tool] : []);

describe('Claude terminal Edit refusals', () => {
    const id = 'toolu_walk35_000018';
    const turn = 'native-turn-walk35-5';
    const input = { file_path: 'refusal.txt', old_string: 'original', new_string: 'unexpected edit' };
    const refusal = {
        id, toolCallId: id, turnId: turn, status: 'denied', decision: 'denied', reason: 'plan_write_refused',
    };
    const call = row(36, { type: 'tool-call', callId: id, name: 'Edit', input },
        { source: 'runtime', runtimeEventKind: 'tool-call', runtimeTurnId: turn });
    const settlement = row(37, { type: 'tool-call', callId: id, name: 'Edit', input, permission: refusal });
    const output = { content: 'Tool use rejected', tool_use_result: 'User rejected tool use' };
    const result = (runtimeTurnId: string) => row(38, { type: 'tool-result', callId: id, isError: true, output },
        { source: 'runtime', runtimeEventKind: 'tool-result', runtimeTurnId });

    function reduceTranscript() {
        const state = createReducer();
        let transcript: OrderedTranscript = { messageIdsOldestFirst: [], messagesById: {} };
        return (rows: NormalizedMessage[], agentState: ReturnType<typeof AgentStateSchema.parse> | null = null) => {
            const update = reducer(state, rows, agentState, [], { mainHistoryStartLoaded: true });
            transcript = applyReducedMessages(transcript, update.messages, update.removedRootMessageIds);
            return transcript.messageIdsOldestFirst.map(id => transcript.messagesById[id]);
        };
    }

    function completed(turnId: string) {
        return AgentStateSchema.parse({ completedRequests: {
            [id]: {
                ...refusal, turnId, tool: 'Edit', arguments: { description: 'Edit file refusal.txt -----' },
                createdAt: 3800, completedAt: 3907, source: 'claude_unified_terminal_dialog_choice',
            },
        } });
    }

    it.each(['transcript first', 'state first'] as const)('keeps one Edit and its stored result after %s', order => {
        const deliver = reduceTranscript();
        const agentState = completed(turn);
        if (order === 'state first') deliver([], agentState);
        deliver([call, settlement]);
        deliver([result('native-result-walk35')]);
        expect(deliver([], agentState)).toMatchObject([
            { seq: 36, tool: { name: 'Edit', input, result: output, permission: {
                ...refusal, source: 'claude_unified_terminal_dialog_choice',
            } } },
        ]);
    });

    it('keeps two refusals when another turn reuses the tool and request id', () => {
        const deliver = reduceTranscript();
        deliver([call, settlement]);
        const laterTurn = 'native-turn-walk35-6';
        deliver([result(laterTurn)]);
        expect(deliver([], completed(laterTurn))).toMatchObject([
            { seq: 36, tool: { name: 'Edit', input, result: output, permission: refusal } },
            { realID: null, tool: { name: 'Edit', permission: { ...refusal, turnId: laterTurn } } },
        ]);
    });
});

describe('linked AgentState approvals without a matching call', () => {
    it.each(['turn-previous', undefined])('keeps the Session approval answerable beside a call from %s', previousTurnId => {
        const state = createReducer();
        const requests = AgentStateSchema.parse({ requests: { [requestId]: linkedRequest } });
        const tools = toolRows(reducer(state, [nativeCall(1, { turnId: previousTurnId })], requests).messages);
        expect(tools.find(tool => tool.id === toolCallId)?.permission).toBeUndefined();
        expect(tools).toContainEqual(expect.objectContaining({
            permission: expect.objectContaining({ id: requestId, status: 'pending', nativeChoices }),
        }));
        const completed = AgentStateSchema.parse({ completedRequests: {
            [requestId]: { ...linkedRequest, status: 'denied', completedAt: 200, reason: 'Refused' },
        } });
        const updated = toolRows(reducer(state, [], completed).messages);
        expect(updated).toEqual([expect.objectContaining({
            state: 'error', permission: expect.objectContaining({ id: requestId, status: 'denied' }),
        })]);
    });

    it('settles the original Session request when another turn reuses its reserved call id', () => {
        const state = createReducer();
        const requests = AgentStateSchema.parse({ requests: { [requestId]: linkedRequest } });
        const [original] = reducer(state, [], requests).messages;
        expect(original?.kind === 'tool-call' && original.tool.permission?.id).toBe(requestId);

        const laterCall = toolRows(reducer(state, [nativeCall(2, { turnId: 'turn-later' })]).messages);
        expect(laterCall.map(tool => tool.id)).toEqual([toolCallId]);
        expect(laterCall[0]?.permission).toBeUndefined();

        const completed = AgentStateSchema.parse({ completedRequests: {
            [requestId]: { ...linkedRequest, status: 'denied', completedAt: 300 },
        } });
        expect(reducer(state, [], completed).messages).toEqual([expect.objectContaining({
            id: original?.id,
            tool: expect.objectContaining({ permission: expect.objectContaining({ id: requestId, status: 'denied' }) }),
        })]);
    });

    it.each(['request first', 'call first'])('indexes the nested approval by its own request ID (%s)', order => {
        const state = createReducer();
        const scope = { turnId, sidechainId };
        const approval = AgentStateSchema.parse({ requests: { [requestId]: { ...linkedRequest, ...scope } } });
        const call = nativeCall(2, scope);
        const otherSidechainId = 'unrelated-run';
        reducer(state, [nativeCall(1, { turnId, sidechainId: otherSidechainId })]);
        if (order === 'request first') {
            reducer(state, [], approval);
            const [placeholder] = projectSidechainMessages(state, sidechainId);
            expect(state.sidechainToolIdToMessageId.get(requestId)).toBe(placeholder?.id);
            reducer(state, [call]);
        } else {
            reducer(state, [call]);
            reducer(state, [], approval);
        }
        const [nested] = projectSidechainMessages(state, sidechainId);
        const [unrelated] = projectSidechainMessages(state, otherSidechainId);
        expect(nested).toMatchObject({ realID: call.id, tool: { permission: { id: requestId } } });
        expect(state.sidechainToolIdToMessageId.get(requestId)).toBe(nested?.id);
        expect(state.sidechainToolIdToMessageId.get(namespaceSidechainCallId({ sidechainId: otherSidechainId, toolCallId }))).toBe(unrelated?.id);
    });

    it.each(['Session', 'attached Run'] as const)('keeps the %s request when its call arrives on a later pass without AgentState', surface => {
        const scope = surface === 'Session' ? { turnId } : { turnId, sidechainId };
        const state = createReducer();
        const agentState = AgentStateSchema.parse({ requests: { [requestId]: { ...linkedRequest, ...scope } } });
        const first = reducer(state, [], agentState);
        const firstTools = toolRows(scope.sidechainId ? projectSidechainMessages(state, scope.sidechainId) : first.messages);
        expect(firstTools).toEqual([expect.objectContaining({
            permission: expect.objectContaining({ id: requestId, status: 'pending', nativeChoices }),
        })]);

        const next = reducer(state, [nativeCall(2, scope)]);
        const tools = toolRows(scope.sidechainId ? projectSidechainMessages(state, scope.sidechainId) : next.messages);
        expect(tools).toEqual([expect.objectContaining({
            input: { file_path: 'a.txt', mode: 'write' },
            permission: expect.objectContaining({ id: requestId, status: 'pending', nativeChoices }),
        })]);
    });

    it.each([
        { order: 'pending', output: 'written' },
        { order: 'answered', output: 'written' },
        { order: 'answered before result', output: 'written' },
        { order: 'answered before result', output: 'Approved' },
    ] as const)(
        'settles a late scoped call with output $output when the approval is $order', ({ order, output }) => {
            const state = createReducer();
            const scope = { turnId, sidechainId };
            const id = namespaceSidechainCallId({ sidechainId, toolCallId });
            const outcome = row(3, { type: 'tool-result', callId: id, output, sidechainId });
            const request = { ...linkedRequest, ...scope };
            const approval = AgentStateSchema.parse(order === 'pending' ? {
                requests: { [requestId]: request },
            } : {
                completedRequests: { [requestId]: { ...request, status: 'approved', completedAt: 150 } },
            });
            if (order !== 'answered before result') reducer(state, [outcome], null);
            reducer(state, [], approval, [], { mainHistoryStartLoaded: true });
            const [placeholder] = projectSidechainMessages(state, sidechainId);
            expect(placeholder).toMatchObject({
                tool: { permission: { id: requestId, status: order === 'pending' ? 'pending' : 'approved' } },
            });
            if (order === 'answered before result') {
                reducer(state, [outcome], null);
                expect(toolRows(projectSidechainMessages(state, sidechainId))).toMatchObject([
                    { state: 'completed', result: output },
                ]);
            }

            reducer(state, [nativeCall(2, scope)], null);
            expect(projectSidechainMessages(state, sidechainId)).toMatchObject([{
                id: placeholder!.id,
                realID: 'row-2',
                tool: { state: 'completed', result: output, permission: { id: requestId } },
            }]);
        },
    );

    it.each([
        { order: 'result first', output: 'written' },
        { order: 'approval first', output: 'written' },
        { order: 'approval first', output: 'Approved' },
    ] as const)('keeps output $output of a Session call that arrives last ($order)', ({ order, output }) => {
        const state = createReducer();
        const outcome = row(3, { type: 'tool-result', callId: toolCallId, output }, { source: 'runtime', runtimeTurnId: turnId });
        const approval = AgentStateSchema.parse({ completedRequests: {
            [requestId]: { ...linkedRequest, status: 'approved', completedAt: 150 },
        } });
        const messages = new Map<string, Message>();
        const deliver = (rows: NormalizedMessage[], agentState: typeof approval | null) => {
            for (const message of reducer(state, rows, agentState, [], { mainHistoryStartLoaded: true }).messages) messages.set(message.id, message);
        };
        if (order === 'result first') deliver([outcome], null);
        deliver([], approval);
        if (order === 'approval first') deliver([outcome], null);
        deliver([nativeCall(2, { turnId })], null);
        expect(toolRows([...messages.values()])).toMatchObject([
            { state: 'completed', result: output, permission: { id: requestId, status: 'approved' } },
        ]);
    });

    it.each(['Session', 'attached Run'] as const)('keeps a completed %s approval whose call never arrived', surface => {
        const scope = surface === 'Session' ? {} : { sidechainId };
        const completed = AgentStateSchema.parse({ completedRequests: {
            [requestId]: { ...linkedRequest, ...scope, status: 'approved', completedAt: 200 },
        } });
        const state = createReducer();
        const output = reducer(state, [], completed, [], { mainHistoryStartLoaded: true });
        expect(toolRows(scope.sidechainId ? projectSidechainMessages(state, scope.sidechainId) : output.messages))
            .toEqual([expect.objectContaining({
                state: 'completed', result: 'Approved', permission: expect.objectContaining({ id: requestId, status: 'approved' }),
            })]);
        const partial = createReducer();
        expect(toolRows(reducer(partial, [], completed).messages)).toEqual([]);
        expect(projectSidechainMessages(partial, sidechainId)).toEqual([]);
    });
});

describe('linked Session permission deliveries', () => {
    it.each(['approved', 'denied'] as const)('restores the offered write path for a %s call from transcript alone', status => {
        const scope = { id: requestId, turnId, toolCallId };
        const meta = { source: 'runtime', runtimeTurnId: turnId };
        const call = row(1, { type: 'tool-call', callId: toolCallId, name: 'Write', input: { provider: 'OpenCode' } }, {
            ...meta, runtimeEventKind: 'tool-call',
        });
        const offer = row(2, {
            type: 'tool-call', callId: requestId, id: `permission-request:${requestId}:200:pending`,
            name: 'Write', input: { file_path: '/home/happier/hello.txt' }, permission: { ...scope, status: 'pending', nativeChoices },
        });
        const settlement = row(3, {
            type: 'tool-call', callId: requestId, id: `permission-request:${requestId}:200:settled`,
            name: 'Write', input: {}, permission: { ...scope, status, decision: status },
        });
        const result = row(4, { type: 'tool-result', callId: toolCallId, output: status, isError: status === 'denied' }, {
            ...meta, runtimeEventKind: 'tool-result',
        });
        for (const batches of [[[call, offer, settlement, result]], [[call, settlement, result], [offer]]]) {
            expect(apply(batches)).toMatchObject([{ tool: {
                input: { provider: 'OpenCode', file_path: '/home/happier/hello.txt' }, permission: { status },
            } }]);
        }
    });

    it.each(['approved', 'denied'] as const)('shows each %s call once across state, transcript and paging', status => {
        const orders = ['state first', 'offer first', 'call first', 'result first', 'newest page first', 'distinct request ids', 'distinct request ids on reload'] as const;
        for (const order of orders) {
            const state = createReducer();
            let transcript: OrderedTranscript = { messageIdsOldestFirst: [], messagesById: {} };
            let completedRequests: NonNullable<ReturnType<typeof AgentStateSchema.parse>['completedRequests']> = {};
            const deliver = (rows: NormalizedMessage[], requests?: unknown, mainHistoryStartLoaded = true) => {
                const agentState = AgentStateSchema.parse({ requests, completedRequests });
                const update = reducer(state, rows, agentState, [], { mainHistoryStartLoaded });
                transcript = applyReducedMessages(transcript, update.messages, update.removedRootMessageIds);
                return transcript.messageIdsOldestFirst.flatMap(id => {
                    const message = transcript.messagesById[id];
                    return message?.kind === 'tool-call' ? [message] : [];
                });
            };

            for (const offset of order === 'state first' ? [0, 4] : [0]) {
                const turnId = `native-turn-${offset}`;
                const requestId = `${toolCallId}:write:approval-${offset}`;
                const seq = offset + 1;
                const request = { ...linkedRequest, turnId, createdAt: (seq + 1) * 100 };
                const nativeRequestId = 'c0c27adf-4637-4019-afc1-d0da4cb37fc1';
                const nativeRequest = { ...request, createdAt: request.createdAt - 10 };
                const { tool: name, arguments: input, createdAt } = request;
                const permission = { id: requestId, turnId, toolCallId };
                const offered = row(seq + 1, {
                    type: 'tool-call', callId: requestId, id: `permission-request:${requestId}:${createdAt}:pending`,
                    name, input, permission: { ...permission, status: 'pending', nativeChoices },
                });
                const call = row(seq, { type: 'tool-call', callId: toolCallId, name, input }, {
                    source: 'runtime', runtimeEventKind: 'tool-call', runtimeTurnId: turnId,
                });
                const settled = row(seq + 2, {
                    type: 'tool-call', callId: requestId, id: `permission-request:${requestId}:${createdAt}:settled`,
                    name, input: {}, permission: { ...permission, status, decision: status },
                });
                const output = status === 'approved' ? { written: turnId } : { error: 'Declined' };
                const result = row(seq + 3, {
                    type: 'tool-result', callId: toolCallId, output, isError: status === 'denied',
                }, { source: 'runtime', runtimeEventKind: 'tool-result', runtimeTurnId: turnId });
                const requests = { [requestId]: request };
                const complete = () => {
                    completedRequests = {
                        ...completedRequests,
                        [requestId]: { ...request, status, decision: status, completedAt: (seq + 2) * 100 },
                    };
                };
                const check = (stage: string, rows: ReturnType<typeof deliver>) => {
                    expect.soft(rows.length, `${order}, ${turnId}, ${stage}`).toBeLessThanOrEqual(offset === 0 ? 1 : 2);
                };

                if (order === 'newest page first' || order === 'distinct request ids on reload') {
                    if (order === 'distinct request ids on reload') {
                        completedRequests = {
                            [nativeRequestId]: { ...nativeRequest, status: 'approved', completedAt: request.createdAt - 5 },
                        };
                    }
                    complete();
                    check('newest page', deliver([settled, result], undefined, false));
                    check('offer page', deliver([offered], undefined, false));
                    check('call page', deliver([call]));
                } else {
                    if (order === 'call first' || order === 'result first' || order === 'distinct request ids') deliver([call]);
                    if (order === 'distinct request ids') {
                        check('native request', deliver([], { [nativeRequestId]: nativeRequest }));
                        completedRequests = {
                            [nativeRequestId]: { ...nativeRequest, status: 'approved', completedAt: request.createdAt - 5 },
                        };
                        check('native completion', deliver([]));
                    }
                    if (order === 'result first') deliver([result]);
                    if (order === 'offer first') deliver([offered]);
                    const pendingRows = deliver([], requests);
                    check('request', pendingRows);
                    if (order === 'result first') {
                        expect.soft(pendingRows.at(-1)?.tool.permission?.status, order).not.toBe('pending');
                    } else {
                        expect.soft(pendingRows.at(-1)?.tool.permission, order).toMatchObject({ ...permission, status: 'pending' });
                    }
                    if (order !== 'offer first') check('stored offer', deliver([offered], requests));
                    if (order === 'state first' || order === 'offer first') check('call', deliver([call], requests));
                    complete();
                    check('completed request', deliver([], undefined));
                    check('stored settlement', deliver([settled]));
                    if (order !== 'result first') check('result', deliver([result]));
                }

                const expected = Object.entries(completedRequests).filter(([id]) => id !== nativeRequestId).map(([id, completed], index) => ({
                    seq: index * 4 + 1,
                    realID: `row-${index * 4 + 1}`,
                    tool: {
                        id: toolCallId,
                        state: status === 'approved' ? 'completed' : 'error',
                        result: status === 'approved' ? { written: completed.turnId } : output,
                        permission: { id, toolCallId, turnId: completed.turnId, status },
                    },
                }));
                expect.soft(deliver([]), `${order}, ${turnId}, settled`).toMatchObject(expected);
            }
        }
    });
});

describe('an answered question that is opened again', () => {
    const id = 'ask-1';
    const turnId = 'native-turn-1';
    const createdAt = 200;
    const admitted = { questions: [{ id: 'discount', question: 'Who gets the discount?', required: true, selection: 'single',
        options: [{ id: 'choice-1', label: 'Everybody' }], allowCustom: true }] };
    const permission = { id, turnId, toolCallId: id };
    const ask = row(1, { type: 'tool-call', callId: id, name: 'AskUserQuestion',
        input: { questions: [{ question: 'Who gets the discount?', header: 'Discount', multiSelect: false, options: [{ label: 'Everybody' }] }] } },
    { source: 'runtime', runtimeEventKind: 'tool-call', runtimeTurnId: turnId });
    const offered = row(2, { type: 'tool-call', callId: id, id: `permission-request:${id}:${createdAt}:pending`, name: 'AskUserQuestion', input: {},
        permission: { ...permission, status: 'pending', questionFormV1: [{ allowCustom: true, required: true, multiple: false }] } });
    const settled = row(3, { type: 'tool-call', callId: id, id: `permission-request:${id}:${createdAt}:settled`, name: 'AskUserQuestion', input: {},
        permission: { ...permission, status: 'approved', decision: 'approved' } });
    const result = row(4, { type: 'tool-result', callId: id, output: { value: 'Regulars only' } },
        { source: 'runtime', runtimeEventKind: 'tool-result', runtimeTurnId: turnId });
    const request = { tool: 'AskUserQuestion', kind: 'user_action', arguments: admitted, createdAt, turnId, toolCallId: id };
    const completedRequests = { [id]: { ...request, status: 'approved', decision: 'approved', completedAt: 300,
        structuredAnswersV1: { discount: ['Regulars only'] } } };

    it.each([
        ['at once', [[ask, offered, settled, result]]],
        ['page by page', [[settled, result], [ask, offered]]],
    ])('finds the answer by the id of its question when history loads %s', (_order, pages) => {
        const state = createReducer();
        let transcript: OrderedTranscript = { messageIdsOldestFirst: [], messagesById: {} };
        for (const page of pages) {
            const update = reducer(state, page, AgentStateSchema.parse({ completedRequests }));
            transcript = applyReducedMessages(transcript, update.messages, update.removedRootMessageIds);
        }
        const tools = Object.values(transcript.messagesById).flatMap(message => message?.kind === 'tool-call' ? [message.tool] : []);
        expect(tools).toHaveLength(1);
        expect(tools[0]).toMatchObject({ state: 'completed', input: { questions: [{ id: 'discount' }] },
            permission: { questionAnswer: { answers: { discount: ['Regulars only'] } } } });
    });
});
