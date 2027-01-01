import { describe, expect, it } from 'vitest';
import { DiscussionMessageContentV1Schema, type DiscussionMessagePartV1 } from '@happier-dev/protocol/discussions/content';

import { buildDiscussionContent, prepareDiscussionContentForRecipients } from '@/components/discussions/discussionComposerDocument';

import { buildSessionQuestionHandoverHref } from '@/hooks/session/sessionRouteServerScope';

import { readAskedRequest, writeAskedRequest, writeGivenLink, type AskedRequest } from './askedRequest';

const plain: AskedRequest = { questions: [{ question: 'Which day?', options: [] }], line: '', picked: [], sources: [] };
const mention = (accountId = 'sam'): DiscussionMessagePartV1 => ({ t: 'mention', participant: { kind: 'account', accountId } });
const send = (request: AskedRequest) => DiscussionMessageContentV1Schema.parse({ v: 1, parts: [mention(), ...writeAskedRequest(request, 'The chat:')] });
const read = (content: unknown, accountId = 'sam') => readAskedRequest(DiscussionMessageContentV1Schema.parse(content), accountId);
const words = (content: ReturnType<typeof send>) => 'kind' in content ? '' : content.parts.map(part => part.t === 'text' ? part.text : `[${part.t}]`).join('');

describe('a question asked in a message', () => {
    it('reads as text for older Apps and comes back whole', () => {
        const request: AskedRequest = {
            questions: [
                { question: 'Which day?', description: 'For the letter', options: [{ label: 'Monday', description: 'Easter' }, { label: 'Tuesday' }] },
                { question: 'Which printer?', options: [] },
            ],
            line: 'You pack the parcels', picked: ['Lena takes\ntwo days'], sources: [{ sessionId: 'letters', title: 'Spring letters' }],
        };
        const content = send(request);
        expect(words(content)).toBe('[mention]\n1. Which day?\nFor the letter\n   1. Monday — Easter\n   2. Tuesday\n\n2. Which printer?'
            + '\n\nYou pack the parcels\n\n> Lena takes\n> two days\n\nThe chat: [reference]');
        expect(read(content)).toEqual(request);
        expect(read(send(plain))).toEqual(plain);
        expect(read(send({ ...plain, picked: ['Only this'] }))).toEqual({ ...plain, picked: ['Only this'] });
    });

    it.each(['2. Not a question', '> not a passage', '1. ', '   1. Monday', '— or later', 'The chat:'])('keeps words that look like a part of it: %s', (tricky) => {
        const build = (word: string): AskedRequest => ({
            questions: [
                { question: word, description: word, options: [{ label: word, description: word }, { label: 'B — C' }] },
                { question: 'Which printer?', options: [{ label: word }] },
            ],
            line: word, picked: [word, `one\n\n${tricky} two`], sources: [{ sessionId: 'letters', title: word }],
        });
        const request = build(tricky);
        const trimmed = tricky.trim();
        expect(read(send(request))).toEqual(build(trimmed));
        const single: AskedRequest = { ...request, questions: [request.questions[1]!] };
        expect(read(send(single))?.questions).toEqual([{ question: 'Which printer?', options: [{ label: trimmed }] }]);
    });

    it('says which of several chats asked which question, in words an older App still reads', () => {
        const sources = [{ sessionId: 'letters', title: 'Spring letters', questions: [0, 2] }, { sessionId: 'prices', title: 'Prices', questions: [1] }];
        const request: AskedRequest = { questions: ['Which day?', 'How much?', 'Which printer?'].map(question => ({ question, options: [] })),
            line: '1, 3. is not a chat', picked: [], sources };
        const content = send(request);
        expect(words(content)).toContain('\n\n1, 3. The chat: [reference]\n\n2. The chat: [reference]');
        expect(read(content)).toEqual(request);
        // An older App doesn't say it.
        const older = { ...request, sources: sources.map(({ sessionId, title }) => ({ sessionId, title })) };
        expect(read(send(older))).toEqual(older);
    });

    it('leaves every other message ordinary', () => {
        const content = send({ ...plain, questions: [{ question: 'Which day?', options: [{ label: 'Monday' }] }] });
        expect(read(content, 'nora')).toBeNull();
        // The person's own words, addressed by the composer.
        for (const typed of ['Which day?', '\n1. Which day?\n   1. Monday']) {
            expect(read(prepareDiscussionContentForRecipients({ content: buildDiscussionContent(typed, []), recipients: [{ kind: 'account', accountId: 'sam' }] }))).toBeNull();
        }
        // Written by an App that put everything into one text.
        expect(read({ v: 1, parts: [mention(), { t: 'text', text: ' Which day?\n   1. Monday' }] })).toBeNull();
        if ('kind' in content) throw new Error('expected text');
        expect(read({ v: 1, parts: content.parts.slice(0, -1) })).toBeNull();
        expect(read({ v: 1, parts: [...content.parts, mention('nora')] })).toBeNull();
    });

    it('carries the giving of a question that was given away, and takes no other link for one', () => {
        const route = { serverId: 'home', sessionId: 'letters', requestId: 'day (1)', turnId: 'turn', requestCreatedAt: 7, handoverLocalId: 'giving' };
        const asked: AskedRequest = { questions: [{ question: 'Which day?', options: [{ label: 'Monday' }] }], line: 'You pack', picked: ['Lena takes two days'], sources: [] };
        const give = (request: AskedRequest, link: string) => read({ v: 1, parts: [mention(), ...writeAskedRequest(request, ''), writeGivenLink('Spring [letters]', link)] });
        const link = `happier://${buildSessionQuestionHandoverHref(route)}`;
        expect(give(asked, link)).toEqual({ ...asked, sources: [{ sessionId: 'letters', title: 'Spring  letters' }], given: route });
        expect(give({ ...asked, line: '', picked: [] }, link)).toMatchObject({ line: '', given: route });
        expect(give({ ...asked, line: '', picked: [] }, 'https://example.com/session/letters?tab=1')?.given).toBeUndefined();
    });
});
