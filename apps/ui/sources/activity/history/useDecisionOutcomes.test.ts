import { describe, expect, it } from 'vitest';
import type { Message } from '@happier-dev/session-core/messages';
import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { DecisionHistoryRow } from './decisionHistoryTypes';
import { projectDecisionOutcomes } from './useDecisionOutcomes';

describe('decision outcomes', () => {
    it('uses the asking Run’s recorded result and excludes other Session work', () => {
        const scope = { serverId: 'home', accountId: 'person' };
        const row = {
            key: 'run', kind: 'question', tool: 'AskUserQuestion', status: 'approved', completedAt: 20,
            occurrence: { ...scope, runId: 'run_aaaa1111bb', requestId: 'request' },
            source: { scope, sessionId: 'session' }, askingSession: {},
            memorySeed: { kind: 'absent', reason: 'transcript_required' },
        } satisfies DecisionHistoryRow;
        const message = (id: string, createdAt: number): Message => ({
            id, kind: 'agent-text', realID: id, localId: null, text: id, createdAt,
        });
        const run: Message = { id: 'tool', realID: 'tool', localId: null, kind: 'tool-call', createdAt: 10,
            tool: { id: 'tool', name: 'SubAgentRun', state: 'completed', input: { runId: row.occurrence.runId },
                result: { status: 'succeeded' }, createdAt: 10, startedAt: 10, completedAt: 30, description: null },
            children: [message('run-output', 25)] };
        expect(projectDecisionOutcomes(row, null, [run, message('parent-output', 26)], false).items)
            .toMatchObject([{ kind: 'message', at: 25 }, { kind: 'ended', at: 30 }]);
    });

    it('only includes recorded and addressable output after the decision', () => {
        const scope = { serverId: 'home', accountId: 'person' };
        const row = {
            key: 'first', kind: 'question', tool: 'AskUserQuestion', status: 'approved', completedAt: 20,
            occurrence: { ...scope, sessionId: 'session', requestId: 'request' },
            source: { scope, sessionId: 'session' }, askingSession: {},
            memorySeed: { kind: 'absent', reason: 'transcript_required' },
        } satisfies DecisionHistoryRow;
        const message = (id: string, createdAt: number, committed = true): Message => ({
            id, kind: 'agent-text', realID: committed ? id : null, localId: null, text: id, createdAt,
        });
        expect(projectDecisionOutcomes(row, null, [message('before', 19), message('after', 21), message('local', 22, false)], false).items)
            .toEqual([{ key: 'message:after', kind: 'message', at: 21, title: 'after',
                open: { kind: 'session', session: { serverId: 'home', sessionId: 'session' }, messageId: 'after' } }]);
    });

    it('names the last thing the agent said before the person wrote again', () => {
        const scope = { serverId: 'home', accountId: 'person' };
        const row = {
            key: 'first', kind: 'question', tool: 'AskUserQuestion', status: 'approved', completedAt: 20,
            occurrence: { ...scope, sessionId: 'session', requestId: 'request' },
            source: { scope, sessionId: 'session' }, askingSession: {},
            memorySeed: { kind: 'absent', reason: 'transcript_required' },
        } satisfies DecisionHistoryRow;
        const said = (id: string, createdAt: number, text: string): Message => ({ id, kind: 'agent-text', realID: id, localId: null, text, createdAt });
        const next: Message = { id: 'next', kind: 'user-text', realID: 'next', localId: null, text: 'Now the footer', createdAt: 30 };
        const items = projectDecisionOutcomes(row, null, [
            said('start', 21, 'I will use **Thursday**.'), said('end', 25, '## Done\nThe email goes out on Thursday.'), next, said('later', 35, 'The footer is ready.'),
        ], false).items;
        expect(items).toMatchObject([{ key: 'message:end', kind: 'message', at: 25 }]);
        expect(items[0]?.title).toContain('The email goes out on Thursday.');
        expect(items[0]?.title).not.toMatch(/[#\n]/);
    });

    // As recorded live: the call's row carries no permission and is written before the Agent's request.
    const asked = (id: string, realID: string, createdAt: number, completedAt: number | null): Message => ({
        id: realID, realID, localId: null, kind: 'tool-call', createdAt, children: [],
        tool: { id, name: 'AskUserQuestion', state: completedAt === null ? 'running' : 'completed', input: {}, createdAt, startedAt: createdAt, completedAt, description: null },
    });
    const answered = (id: string, requestCreatedAt: number, completedAt: number) => ({
        key: id, kind: 'question', tool: 'AskUserQuestion', status: 'approved', completedAt,
        occurrence: { serverId: 'home', accountId: 'person', sessionId: 'session', requestId: id, turnId: 'turn', requestCreatedAt },
        source: { scope: { serverId: 'home', accountId: 'person' }, sessionId: 'session' }, askingSession: {},
        questions: normalizeAskUserQuestionInput({ questions: [{ question: 'When does it go out?', header: 'When', options: [] }] })!.questions,
        memorySeed: { kind: 'absent', reason: 'transcript_required' },
    } satisfies DecisionHistoryRow);

    it('finds the question that was answered, so that it can be remembered', () => {
        const { memorySeed } = projectDecisionOutcomes(answered('call', 20, 30), null, [asked('other', 'other-row', 10, 31), asked('call', 'call-row', 10, 31)], false);
        expect(memorySeed).toMatchObject({ kind: 'available', seed: { sourceMessageRef: { messageId: 'call-row' } } });
    });

    it('does not take an earlier question for one that used its ID again', () => {
        const { memorySeed } = projectDecisionOutcomes(answered('call', 40, 50), null, [asked('call', 'earlier-row', 10, 31)], false);
        expect(memorySeed?.kind).toBe('absent');
    });

    it('leaves out work the person asked for afterwards', () => {
        const session = createSessionFixture({ id: 'session', latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: 45 });
        const next: Message = { id: 'next', kind: 'user-text', realID: 'next', localId: null, text: 'Now the footer', createdAt: 40 };
        const question = asked('call', 'call-row', 10, 31);
        expect(projectDecisionOutcomes(answered('call', 20, 30), session, [question], false).items).toMatchObject([{ kind: 'running', at: 45 }]);
        expect(projectDecisionOutcomes(answered('call', 20, 30), session, [question, next], false).items).toEqual([]);
    });
});
