import { describe, expect, it } from 'vitest';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { buildMentionRefV1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';

import { personOnTask } from './personOnTask';

const assignment = { taskRef: { ownerAccountId: 'nora' }, done: false, responsible: 'sam', ask: { to: 'sam', by: 'nora', at: 10 }, hasAgentClaim: false };
const post = (accountId: string, createdAt: number, words: string): DiscussionOpenedMessageV1 => ({
    id: String(createdAt), discussionId: 'activity', seq: createdAt, createdAt, authorAccountId: accountId,
    content: { v: 1, parts: [{ t: 'text', text: words }] },
} as DiscussionOpenedMessageV1);

describe('person on a Task', () => {
    it('shows a handover even while the giver remains Responsible and ignores old Tasks with no Ask', () => {
        const running = { ...assignment, responsible: 'nora', state: 'started' as const };
        expect(personOnTask('sam', running, [])).toEqual({ kind: 'asked', accountId: 'nora' });
        expect(personOnTask('nora', running, [])).toMatchObject({ kind: 'waiting', accountId: 'sam' });
        expect(personOnTask('sam', { ...running, ask: undefined }, [])).toBeNull();
    });

    it('shows a declined Ask with its newest line only while the Task is open', () => {
        const declined = { ...assignment, responsible: 'nora', ask: { ...assignment.ask, answer: 'not_now' as const, answeredAt: 13 } };
        expect(personOnTask('nora', declined, [post('sam', 12, 'Tomorrow')]))
            .toMatchObject({ kind: 'givenBack', accountId: 'sam', line: 'Tomorrow' });
        expect(personOnTask('sam', declined, [post('sam', 12, 'Tomorrow')])).toBeNull();
        expect(personOnTask('alex', declined, [post('sam', 12, 'Tomorrow')]))
            .toMatchObject({ kind: 'givenBack', accountId: 'sam', line: 'Tomorrow' });
        expect(personOnTask('nora', { ...declined, done: true }, [])).toBeNull();
        expect(personOnTask('nora', { ...declined, state: 'canceled', done: true }, [])).toBeNull();
    });

    it('shows a return from the asked person above a pending Ask, including on a completed Task', () => {
        const ref = buildMentionRefV1('artifact-edition', '4c0b9f1e-6d2a-4c57-9f3e-1f1d5a6b7c80/1');
        const returned = {
            ...post('sam', 12, 'Ready'),
            content: { v: 1, parts: [
                { t: 'text', text: 'Ready' },
                { t: 'reference', reference: { kind: 'happier.artifactEdition', ref, token: 'Result', label: 'Result' } },
            ] },
        } satisfies DiscussionOpenedMessageV1;
        const expected = { kind: 'returned', accountId: 'sam', words: 'Ready',
            edition: { artifactId: '4c0b9f1e-6d2a-4c57-9f3e-1f1d5a6b7c80', bodyVersion: 1, title: 'Result' } };
        expect(personOnTask('sam', { ...assignment, responsible: 'nora' }, [returned])).toEqual({ ...expected, done: false });
        expect(personOnTask('nora', { ...assignment, done: true }, [returned])).toEqual({ ...expected, done: true });
    });

    it('shows the newest current line after taking the Ask and hides it during an agent claim', () => {
        const started = { ...assignment, state: 'started' as const, ask: { ...assignment.ask, answer: 'taken' as const } };
        const posts = [post('sam', 9, 'Old remark'), post('nora', 14, 'Different author'), post('sam', 11, 'On it')];
        expect(personOnTask('nora', started, posts)).toMatchObject({ kind: 'onIt', accountId: 'sam', line: 'On it' });
        expect(personOnTask('sam', started, posts)).toMatchObject({ kind: 'mine', accountId: 'sam', line: 'On it' });
        expect(personOnTask('nora', { ...started, hasAgentClaim: true }, posts))
            .toEqual({ kind: 'working', accountId: 'sam', mine: false, line: 'On it' });
        expect(personOnTask('sam', { ...started, hasAgentClaim: true }, posts))
            .toEqual({ kind: 'working', accountId: 'sam', mine: true, line: 'On it' });
    });
});
