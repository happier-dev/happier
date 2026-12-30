import { describe, expect, it, vi } from 'vitest';
import { createInvestigation, investigationPrompt, readFinding, readInvestigationSources, readInvestigationWords, type InvestigationSource } from './investigation';

const facts = { turnId: 'original', requestCreatedAt: 123 };
const questions: InvestigationSource[] = [1, 2, 3].map(n => ({
    kind: 'question', id: 'question-' + n, name: 'Asker ' + n, evidence: 'Why is job ' + n + ' stalled?',
    route: '/session/session-' + n, sessionId: 'session-' + n, requestId: 'request-' + n, facts,
}));
const later = 'investigation-finding\n{"cause":"Same expired token","proposals":[{"position":1,"text":"First proposal"},{"position":2,"text":"Second proposal"},{"position":3,"text":"Third proposal"}]}\nend-investigation-finding';

describe('Inbox investigation', () => {
    it('keeps finding markers and JSON out of streamed words', () => {
        expect(readInvestigationWords('The cause is likely shared.\r\ninvestigation-fi')).toBe('The cause is likely shared.');
        expect(readInvestigationWords('The cause is likely shared.\ninvestigation-finding\n{"cause":')).toBe('The cause is likely shared.');
        expect(readInvestigationWords(later)).toBe('');
        expect(readFinding(later, questions.length)?.proposals.get(1)).toBe('First proposal');
    });

    it('reads an optional short title and replaces it only with a complete finding', () => {
        expect(investigationPrompt('What do these three have in common?', questions)).toContain('"title"');
        const result = later.replace('"cause":', '"title":"  Shared credential expired  ","cause":');
        expect(readFinding(result, questions.length)?.title).toBe('Shared credential expired');
        expect(readFinding(later, questions.length)?.title).toBeUndefined();
        expect(readFinding(result.replace('Shared credential expired', 'This finding title uses seven different words'), questions.length))
            .toMatchObject({ cause: 'Same expired token' });
        expect(readFinding(result.replace('Shared credential expired', 'This finding title uses seven different words'), questions.length)?.title)
            .toBeUndefined();
        const state = createInvestigation(questions, async () => ({ status: 'sent' }));
        state.applyFinding(result);
        state.applyFinding('investigation-finding\n{"title":"Partial correction","cause":null,"proposals":[]}\nend-investigation-finding');
        expect(state.read().title).toBe('Shared credential expired');
        state.applyFinding(later.replace('"cause":', '"title":"Corrected common cause","cause":'));
        expect(state.read().title).toBe('Corrected common cause');
    });

    it('starts with words a person can read and finds its sources at the end', () => {
        const message = investigationPrompt('What do these three have in common?', questions);
        expect(message.split('\n')[0]).toBe('What do these three have in common?');
        expect(readInvestigationSources(message + '\n')).toEqual(questions);
        expect(readInvestigationSources('A quote of it:\n' + message + '\nand more words')).toBeNull();
    });

    it('reads a source whose picture names no version without its picture', () => {
        const [first, ...others] = questions;
        const picture = { artifactId: 'poster', bodyVersion: 2, description: 'The poster' };
        const read = (value: object) => readInvestigationSources(
            investigationPrompt('What do these three have in common?', questions).replace(JSON.stringify(questions), JSON.stringify([{ ...first, picture: value }, ...others])));
        expect(read(picture)).toEqual([{ ...first, picture }, ...others]);
        expect(read({ artifactId: 'poster', description: 'The poster' })).toEqual(questions);
    });

    it('asks why one thing happened, not what it has in common with others', () => {
        const notice = { kind: 'notice' as const, id: 'sales', name: 'Paid orders', evidence: 'Fewer paid orders than usual', route: '/inbox', noticeId: 'sales' };
        const message = investigationPrompt('Why did this happen?', [notice]);
        expect(readInvestigationSources(message)).toEqual([notice]);
        expect(message).not.toContain('in common');
        const review = createInvestigation([notice], async () => ({ status: 'sent' }));
        review.applyFinding(['The card form was broken from 09:10.', 'investigation-finding',
            '{"cause":"The card form was broken.","title":"Card form broken","proposals":[]}', 'end-investigation-finding'].join('\n'));
        expect(review.read()).toMatchObject({ title: 'Card form broken', rows: [{ status: 'notice', draft: null }] });
    });
    it('keeps the original source positions and prefills each source proposal', () => {
        const original = readInvestigationSources(investigationPrompt('What do these three have in common?', questions));
        expect(original).toEqual(questions);
        const state = createInvestigation(original ?? [], async () => ({ status: 'sent' }));
        state.applyFinding('investigation-finding\n{"cause":null,"proposals":[{"position":2,"text":"Two"},{"position":1,"text":7},{"position":3,"text":"Three"}]}\nend-investigation-finding');
        expect(state.read().rows.map(row => row.draft)).toEqual([null, 'Two', 'Three']);
        state.edit(2, 'My words');
        state.takeOut(3);
        const originalFinding = state.read();
        state.applyFinding('investigation-finding\n{"cause":"Corrected","proposals":[{"position":1,"text":"Only one corrected proposal"}]}\nend-investigation-finding');
        expect(state.read()).toBe(originalFinding);
        state.applyFinding(later);
        expect(state.read().cause).toBe('Same expired token');
        expect(state.read().rows.map(row => [row.status, row.draft])).toEqual([
            ['ready', 'First proposal'], ['ready', 'My words'], ['takenOut', 'Three'],
        ]);
    });

    it('preserves words when answered elsewhere and retries only the definite refusal', async () => {
        let refusal = true;
        const delivered: string[] = [];
        const send = vi.fn(async (source: InvestigationSource, text: string) => {
            if (source.id === 'question-2') return { status: 'alreadyAnswered' as const };
            if (source.id === 'question-3' && refusal) return { status: 'refused' as const, cause: 'Unavailable' };
            delivered.push(text);
            return { status: 'sent' as const };
        });
        const state = createInvestigation(questions, send);
        state.applyFinding(later);
        state.edit(2, 'Preserve this');
        await state.send();
        expect(state.read().rows.map(row => row.status)).toEqual(['sent', 'alreadyAnswered', 'refused']);
        expect(state.read().rows[1]?.draft).toBe('Preserve this');
        refusal = false;
        await state.retry(3);
        expect(send.mock.calls.map(([source]) => source.id)).toEqual(['question-1', 'question-2', 'question-3', 'question-3']);
        expect(delivered).toEqual(['First proposal', 'Third proposal']);
        const reopened = createInvestigation(readInvestigationSources(investigationPrompt('What do these three have in common?', questions)) ?? [], send);
        reopened.applyFinding(later);
        expect(send).toHaveBeenCalledTimes(4);
    });

    it('checks an unconfirmed return before another send', async () => {
        const send = vi.fn(async () => ({ status: 'unconfirmed' as const }));
        const check = vi.fn(async () => ({ status: 'sent' as const }));
        const state = createInvestigation(questions, send, check);
        state.applyFinding(later);
        await state.send([1]);
        await state.retry(1);
        expect(send).toHaveBeenCalledTimes(1);
        await state.checkAgain(1);
        expect(check).toHaveBeenCalledTimes(1);
        expect(state.read().rows[0]?.status).toBe('sent');
    });
});
