import { describe, expect, it } from 'vitest';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { executeSessionTriage } from './sessionTriage';
import { createSessionActionTarget } from './sessionActionContext';
import { createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';

function readableTarget(id: string, read: boolean) {
    return createSessionActionTarget({ session: createSessionFixture({ id, seq: 4,
        latestTurnStatus: 'completed', latestReadyEventSeq: 4,
        viewer: createSessionViewerFixture({ readState: { state: 'tracking', lastViewedSessionSeq: read ? 4 : 0, unreadSince: null } }),
    }) });
}

describe('Session triage', () => {
    it('schedules a selected reminder once with the captured version and clears without a version check', async () => {
        const target = { sessionId: 'session', serverId: 'home', agentStateVersion: 4 };
        const calls: unknown[] = [];
        const refusal = { ok: false, errorCode: 'SESSION_ATTENTION_CHANGED', error: 'Attention changed' } as const;
        const execute: Parameters<typeof executeSessionTriage>[0]['execute'] = async (id, input, scoped) => {
            calls.push([id, input, scoped]);
            return refusal;
        };
        const schedule = await executeSessionTriage({ verb: 'snooze', remindAt: 1234, targets: [target], execute });
        await executeSessionTriage({ verb: 'snooze', remindAt: null, targets: [target], execute });
        expect(calls).toEqual([
            ['session.attention.set', { sessionIds: ['session'], remindAt: 1234, expectedAgentStateVersion: 4 }, target],
            ['session.attention.set', { sessionIds: ['session'], remindAt: null }, target],
        ]);
        expect(schedule[0]?.result).toBe(refusal);
    });

    it('returns the typed read refusal after the standing clear has committed', async () => {
        const refusal = { ok: false, errorCode: 'forbidden', error: 'Read refused' } as const;
        let standing = true;
        const results = await executeSessionTriage({ verb: 'settle', targets: [{ sessionId: 'session' }],
            execute: async id => {
                if (id !== 'session.attention.set') return refusal;
                standing = false;
                return { ok: true, result: {} };
            },
        });
        expect(standing).toBe(false);
        expect(results[0]?.result).toBe(refusal);
    });
    it('preserves the read owner absent action instead of guessing an unread row', async () => {
        const target = createSessionActionTarget({ session: createSessionFixture({ id: 'empty', seq: 0 }) });
        const inputs: unknown[] = [];
        const results = await executeSessionTriage({ verb: 'toggleRead',
            targets: [{ sessionId: 'empty', actionTarget: target }, { sessionId: 'readable', actionTarget: readableTarget('readable', true) }],
            execute: async (_id, input) => { inputs.push(input); return { ok: true, result: {} }; },
        });
        expect(results[0]?.result).toMatchObject({ ok: false, errorCode: 'unsupported_action' });
        expect(inputs).toEqual([{ sessionId: 'readable', state: 'unread' }]);
    });
    it('continues after a thrown executor refusal and retains its typed cause for that row', async () => {
        const refusal = { ok: false, errorCode: 'forbidden', error: 'denied', requestId: 'request-a' } as const;
        const results = await executeSessionTriage({ verb: 'toggleRead', targets: [{ sessionId: 'a', actionTarget: readableTarget('a', false) },
            { sessionId: 'b', actionTarget: readableTarget('b', false) }],
            execute: async (_id, _input, target) => {
                if (target.sessionId === 'a') throw refusal;
                return { ok: true, result: {} };
            },
        });
        expect(results.map(entry => entry.result.ok)).toEqual([false, true]);
        expect(results[0]?.result).toMatchObject(refusal);
    });
    it('keeps a deferred settle pending without marking the row read before approval', async () => {
        const calls: string[] = [];
        const deferred = { ok: true, result: { kind: 'approval_request_created', artifactId: 'approval' } } as const;
        const results = await executeSessionTriage({ verb: 'settle', targets: [{ sessionId: 'a' }],
            execute: async actionId => { calls.push(actionId); return deferred; },
        });
        expect(calls).toEqual(['session.attention.set']);
        expect(results[0]?.result).toBe(deferred);
    });
    it('settles every selected Session through attention then read, preserving each failure', async () => {
        const calls: unknown[] = [];
        const refusal = { ok: false, errorCode: 'forbidden', error: 'denied', requestId: 'request-b' } as const;
        const results = await executeSessionTriage({ verb: 'settle',
            targets: [{ sessionId: 'a', serverId: 'home-a' }, { sessionId: 'b', serverId: 'home-b' }, { sessionId: 'c', serverId: 'home-a' }],
            execute: async (actionId, input, target): Promise<ActionExecuteResult> => {
                calls.push([actionId, input, target.serverId]);
                return target.sessionId === 'b' ? refusal : { ok: true, result: {} };
            },
        });
        expect(calls).toEqual([
            ['session.attention.set', { sessionIds: ['a'], standing: false }, 'home-a'],
            ['session.read_state.set', { sessionId: 'a', state: 'read' }, 'home-a'],
            ['session.attention.set', { sessionIds: ['b'], standing: false }, 'home-b'],
            ['session.attention.set', { sessionIds: ['c'], standing: false }, 'home-a'],
            ['session.read_state.set', { sessionId: 'c', state: 'read' }, 'home-a'],
        ]);
        expect(results.map(entry => entry.result.ok)).toEqual([true, false, true]);
        expect(results[1]?.result).toBe(refusal);
    });

    it('toggles each row from its own read state rather than the first selected row', async () => {
        const inputs: unknown[] = [];
        await executeSessionTriage({ verb: 'toggleRead',
            targets: [{ sessionId: 'a', actionTarget: readableTarget('a', true) }, { sessionId: 'b', actionTarget: readableTarget('b', false) }],
            execute: async (_id, input) => { inputs.push(input); return { ok: true, result: {} }; },
        });
        expect(inputs).toEqual([{ sessionId: 'a', state: 'unread' }, { sessionId: 'b', state: 'read' }]);
    });
});
