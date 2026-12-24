import { describe, expect, it } from 'vitest';

import type { Message } from '../../messages/index.js';
import { normalizeRawMessage, type NormalizedMessage } from '../../raw/index.js';
import { createReducer, reducer } from '../reducer.js';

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
    const messages = new Map<string, Message>();
    for (const batch of batches) for (const message of reducer(state, batch).messages) messages.set(message.id, message);
    return [...messages.values()].flatMap(message => message.kind === 'tool-call' ? [message] : []);
}

describe('permission rows in the transcript', () => {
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

    it('settle a subagent call that arrived after its request', () => {
        const [root] = apply([[task(1)], [pending(2)], [call(3)], [settled(4)]]).filter(message => message.tool.id === 'task');
        expect(root!.children).toMatchObject([{ tool: { id: 'write', permission: { status: 'approved' } } }]);
    });

    it('finish an approved request that belongs to no call', () => {
        expect(apply([[pending(1)], [settled(2)]])).toMatchObject([{ tool: { id: 'write', state: 'completed', permission: { status: 'approved' } } }]);
    });

    it('do not reopen a call that already has its result', () => {
        const rootCall = row(1, { type: 'tool-call', callId: 'write', id: 'write', name: 'Write', input: { file_path: 'a.txt' } });
        const result = row(3, { type: 'tool-result', callId: 'write', id: 'result', output: 'done' }, { source: 'runtime', runtimeEventKind: 'tool-result' });
        const [message] = apply([[rootCall, pending(2), result]]);
        expect(message!.tool).toMatchObject({ state: 'completed', result: 'done' });
        expect(message!.tool.permission).toBeUndefined();
    });
});
