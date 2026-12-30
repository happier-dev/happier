import { describe, expect, it, vi } from 'vitest';
import { DiscussionMessageContentV1Schema, type DiscussionMessageContentV1 } from '@happier-dev/protocol/discussions/content';

import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';

import { changeAskedAnswer, putAwaySentAskedAnswers, readAskedAnswerEntry, readSentAskedAnswers, sendAskedAnswer, sendGivenAnswer } from './askedAnswers';
import { readAskedAnswer, type AskedRequest } from './askedRequest';
import { readAdviceForQuestion } from './readAdviceForQuestion';

const options = [{ label: 'Paris' }, { label: 'Rome' }];
const one: AskedRequest = { questions: [{ question: 'Where?', options }], line: '', picked: [], sources: [] };
const two: AskedRequest = { ...one, questions: [...one.questions, { question: 'When?', options: [] }] };
const where = normalizeAskUserQuestionInput({ questions: [{ question: 'Where?', header: 'Place', options, multiSelect: false }] })!.questions[0]!;
const ref = (messageId: string, index = 0) => ({ serverId: 'home', accountId: 'sam', discussionId: 'd1', messageId, index });
const words = (content: DiscussionMessageContentV1) => 'parts' in content ? content.parts.map(part => part.t === 'text' ? part.text : '').join('') : '';

/** The Home, as the repository reports it. */
function home(...outcomes: unknown[]) {
    const reply = vi.fn(async (post: { localId: string; content: DiscussionMessageContentV1; replyTarget?: unknown }) => !DiscussionMessageContentV1Schema.safeParse(post.content).success
        ? { kind: 'failed', errorCode: 'invalid_parameters' } : outcomes.shift() ?? { kind: 'succeeded', value: {} });
    return { reply, repository: { reply } as never, post: (at = 0) => reply.mock.calls[at]![0] };
}

describe('answering what somebody asked', () => {
    it('sends a choice with its reason as a reply to that request, and the asker can use it', async () => {
        const { repository, post } = home();
        changeAskedAnswer(ref('m1'), { choice: 1 });
        changeAskedAnswer(ref('m1'), { text: 'Not Paris, it rains there' });
        await sendAskedAnswer({ ref: ref('m1'), request: one, to: 'Nora', repository });
        expect(post().replyTarget).toEqual({ kind: 'message', messageId: 'm1' });
        expect(words(post().content)).toBe('Rome.\nNot Paris, it rains there');
        expect(readAdviceForQuestion(words(post().content), 1, where)).toEqual({ kind: 'choice', optionIndex: 1 });
        expect(readSentAskedAnswers()).toMatchObject([{ phase: 'sent', sent: { said: 'Rome', question: 'Where?', to: 'Nora' } }]);
        putAwaySentAskedAnswers();
        expect(readSentAskedAnswers()).toEqual([]);
    });

    it('answers several questions one by one, each under its number', async () => {
        const { repository, post } = home();
        changeAskedAnswer(ref('m2', 1), { text: '3. May is best' });
        await sendAskedAnswer({ ref: ref('m2', 1), request: two, to: 'Nora', repository });
        expect(readAskedAnswer(post().content)).toEqual({ index: 1, cannotSay: false });
        expect(readAdviceForQuestion(words(post().content), 2, { ...where, selection: 'text', options: [] }, 2)).toEqual({ kind: 'text', text: '– 3. May is best' });
        expect(readAskedAnswerEntry(ref('m2', 0))).toBeUndefined();
    });

    it("says that the person can't say, which is no answer", async () => {
        const { repository, post } = home();
        await sendAskedAnswer({ ref: ref('m3'), request: one, to: 'Nora', repository, cannotSay: 'I can’t say.' });
        expect(words(post().content)).toBe('I can’t say.');
        expect(readAskedAnswer(post().content).cannotSay).toBe(true);
        expect(readSentAskedAnswers().at(-1)?.sent?.said).toBeNull();
    });

    it("checks on an uncertain \"I can't say\" with what went out", async () => {
        const { repository, reply } = home({ kind: 'checking' });
        const send = (cannotSay?: string) => sendAskedAnswer({ ref: ref('m7'), request: one, to: 'Nora', repository, cannotSay });
        await send('I can’t say.');
        await send();
        expect(reply.mock.calls[1]).toEqual(reply.mock.calls[0]);
    });

    it('starts empty when the same question is asked again', () => {
        changeAskedAnswer(ref('m4'), { choice: 0, text: 'half' });
        expect(readAskedAnswerEntry(ref('m5'))).toBeUndefined();
        expect(readAskedAnswerEntry(ref('m4'))).toMatchObject({ choice: 0, text: 'half' });
    });

    it('looks for an uncertain answer instead of sending a second one, and sends a refused one anew', async () => {
        const { repository, reply, post } = home({ kind: 'checking' }, { kind: 'failed', errorCode: 'discussion_archived' });
        changeAskedAnswer(ref('m6'), { choice: 0 });
        const send = () => sendAskedAnswer({ ref: ref('m6'), request: one, to: 'Nora', repository });
        await send();
        expect(readAskedAnswerEntry(ref('m6'))?.phase).toBe('unsure');
        changeAskedAnswer(ref('m6'), { choice: 1 });
        await send();
        expect(post(1)).toEqual(post(0));
        expect(readAskedAnswerEntry(ref('m6'))).toMatchObject({ phase: 'failed', errorCode: 'discussion_archived', choice: 0 });
        changeAskedAnswer(ref('m6'), { choice: 1 });
        await send();
        expect(reply).toHaveBeenCalledTimes(3);
        expect(words(post(2).content)).toBe('Rome');
        expect(post(2).localId).not.toBe(post(0).localId);
    });

    it('says to who gave it what was answered, only once the question took it', async () => {
        const { repository, reply, post } = home();
        const answer = vi.fn().mockResolvedValueOnce({ failure: 'Away' }).mockResolvedValueOnce('sent');
        const send = () => sendGivenAnswer({ ref: ref('g1'), request: two, to: 'Nora', words: ['Rome', 'May'], answer, repository });
        await send();
        expect(readAskedAnswerEntry(ref('g1'))).toMatchObject({ phase: 'failed', failure: 'Away' });
        expect(reply).not.toHaveBeenCalled();
        await send();
        await send();
        expect(answer).toHaveBeenCalledTimes(2);
        expect(readAskedAnswerEntry(ref('g1'))).toMatchObject({ phase: 'sent', sent: { said: 'Rome, May', counts: 'now' } });
        // One reply settles the whole request on the person's other devices.
        expect(readAskedAnswer(post().content)).toEqual({ index: null, cannotSay: false });
        expect(post().replyTarget).toEqual({ kind: 'message', messageId: 'g1' });
    });

    it('sends nothing more for a question that was taken back', async () => {
        const { repository, reply } = home();
        const answer = vi.fn(async () => 'replaced' as const);
        const send = () => sendGivenAnswer({ ref: ref('g2'), request: one, to: 'Nora', words: ['Rome'], answer, repository });
        await send();
        await send();
        expect(readAskedAnswerEntry(ref('g2'))?.phase).toBe('gone');
        expect(answer).toHaveBeenCalledTimes(1);
        expect(reply).not.toHaveBeenCalled();
    });
});
