import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { t } from '@/text';
import type { InboxItem } from '../inboxItems';

import { groupInvestigatedRows } from './groupInvestigatedRows';
import { createInvestigation, investigationPrompt, type InvestigationReturn, type InvestigationSource } from './investigation';
import { describeInvestigationEnd, InvestigationReplies } from './InvestigationReplies';
import { readInvestigationText } from './investigationText';

const question = (name: string): InvestigationSource => ({ kind: 'question', id: name, name, evidence: `What should I say to ${name}?`, route: '/inbox', sessionId: name, requestId: name, facts: {} });
const finding = (words = '') => `${words}\ninvestigation-finding\n${JSON.stringify({ cause: 'The same delivery.', proposals: [{ position: 1, text: 'Hello Mia' }, { position: 2, text: 'Hello Ole' }] })}\nend-investigation-finding`;

function Replies({ review }: { review: ReturnType<typeof createInvestigation> }) {
    const { rows } = React.useSyncExternalStore(review.subscribe, review.read, review.read);
    return <InvestigationReplies rows={rows} onSendAll={positions => { void review.send([...positions]); }}
        actions={{ open: () => {}, edit: review.edit, takeOut: review.takeOut, putBack: review.putBack, send: position => { void review.send([position]); } }} />;
}

describe('InvestigationReplies', () => {
    it('sends each person the words of their own card, and nothing for one taken out', async () => {
        const sent: [string, string][] = [];
        const review = createInvestigation([question('Mia'), question('Ole')], async (source: InvestigationReturn, text) => { sent.push([source.name, text]); return { status: 'sent' }; });
        review.applyFinding(finding());
        const screen = await renderScreen(<Replies review={review} />);
        expect(sent).toEqual([]);
        await act(async () => { review.edit(1, 'Dear Mia'); });
        await screen.pressByTestIdAsync('investigation.reply.2.take-out');
        await screen.pressByTestIdAsync('investigation.send-all');
        expect(sent).toEqual([['Mia', 'Dear Mia']]);
        expect(screen.findByTestId('investigation.end')).not.toBeNull();
        expect(screen.findByTestId('investigation.reply.1.send')).toBeNull();
        await screen.pressByTestIdAsync('investigation.reply.2.put-back');
        await screen.pressByTestIdAsync('investigation.reply.2.send');
        expect(sent).toEqual([['Mia', 'Dear Mia'], ['Ole', 'Hello Ole']]);
    });

    it('ends a reply whose question was withdrawn: nothing to send, and it can be taken out', async () => {
        const review = createInvestigation([question('Mia'), question('Ole')], async () => ({ status: 'sent' }), undefined, undefined,
            async source => ({ source, outcome: source.id === 'Mia' ? { status: 'gone', cause: 'withdrawn' } : { status: 'ready' } }));
        review.applyFinding(finding());
        const screen = await renderScreen(<Replies review={review} />);
        expect(screen.findByTestId('investigation.reply.1.gone')).not.toBeNull();
        for (const control of ['send', 'retry', 'check', 'change']) expect(screen.findByTestId(`investigation.reply.1.${control}`)).toBeNull();
        await screen.pressByTestIdAsync('investigation.send-all');
        expect(review.read().rows.map(row => row.status)).toEqual(['gone', 'sent']);
        expect(screen.findByTestId('investigation.end')).not.toBeNull();
        await screen.pressByTestIdAsync('investigation.reply.1.take-out');
        expect(review.read().rows.map(row => row.status)).toEqual(['takenOut', 'sent']);
        // Nobody asks it any more, so it is not the person's own to answer now.
        expect(screen.findByTestId('investigation.reply.1.gone')).not.toBeNull();
        expect(describeInvestigationEnd(review.read().rows)).not.toContain('Mia');
    });

    it('claims nothing about who answered when it is opened again', async () => {
        const answered = (name: string) => ({ source: question(name) as InvestigationReturn, outcome: { status: 'alreadyAnswered' as const, answer: 'Tuesday' } });
        const review = createInvestigation([question('Mia'), question('Ole')], async () => ({ status: 'alreadyAnswered', answer: 'Tuesday' }), undefined, undefined,
            async source => source.id === 'Mia' ? answered('Mia') : { source, outcome: { status: 'ready' } });
        review.applyFinding(finding());
        const screen = await renderScreen(<Replies review={review} />);
        await screen.pressByTestIdAsync('investigation.reply.2.send');
        // Mia's answer may be the reply that went out from here before; Ole's came first, just now.
        const card = (position: number) => screen.getTextContent(screen.findByTestId(`investigation.reply.${position}`)!);
        expect(card(1)).not.toContain(t('investigation.notSent'));
        expect(card(2)).toContain(t('investigation.notSent'));
        expect(describeInvestigationEnd(review.read().rows)).toBe([t('investigation.outBefore', { names: 'Ole', count: 1 }),
            t('investigation.outAnswered', { names: 'Mia', count: 1 })].join(' '));
    });

    it('says that changed words are kept when somebody else answered first', async () => {
        let answered = false;
        const review = createInvestigation([question('Mia'), question('Ole')], async () => ({ status: 'sent' }), undefined, undefined,
            async source => ({ source, outcome: answered ? { status: 'alreadyAnswered', answer: 'Tuesday' } : { status: 'ready' } }));
        review.applyFinding(finding());
        const screen = await renderScreen(<Replies review={review} />);
        await act(async () => { review.edit(1, 'Dear Mia'); });
        answered = true;
        await act(async () => { await review.readSettled(1); await review.readSettled(2); });
        const card = (position: number) => screen.getTextContent(screen.findByTestId(`investigation.reply.${position}`)!);
        expect(card(1)).toMatch(new RegExp(`Tuesday.*${t('investigation.wordsKept')}.*Dear Mia`, 'su'));
        expect(card(1)).not.toContain(t('investigation.notSent'));
        expect(card(2)).toContain('Tuesday');
        expect(card(2)).not.toContain(t('investigation.wordsKept'));
    });

    it('claims nothing about a reply that may have arrived after all', async () => {
        const review = createInvestigation([question('Mia'), question('Ole')], async () => ({ status: 'unconfirmed' }),
            async () => ({ status: 'alreadyAnswered', answer: 'Hello Mia' }));
        review.applyFinding(finding());
        const screen = await renderScreen(<Replies review={review} />);
        await screen.pressByTestIdAsync('investigation.reply.1.send');
        await act(async () => { await review.checkAgain(1); });
        const words = screen.getTextContent(screen.findByTestId('investigation.reply.1')!);
        expect(words).toContain('“Hello Mia”');
        expect(words).not.toContain(t('investigation.notSent'));
    });

    it('offers nothing to send where the person may only read', async () => {
        const review = createInvestigation([question('Mia'), question('Ole')], vi.fn());
        const screen = await renderScreen(<InvestigationReplies rows={review.read().rows} onSendAll={vi.fn()} actions={{ open: () => {} }} />);
        expect(screen.findByTestId('investigation.send-all')).toBeNull();
        expect(screen.findByTestId('investigation.reply.1.change')).toBeNull();
    });
});

it('reads a start and a finding in words wherever a message is only text', () => {
    expect(readInvestigationText(investigationPrompt('What do these two have in common?', [question('Mia'), question('Ole')]))).not.toMatch(/investigation-v1|requestId/u);
    expect(readInvestigationText(finding('Yes.'))).toBe('Yes.\n\nHello Mia\n\nHello Ole');
    expect(readInvestigationText(finding())).toBe('The same delivery.\n\nHello Mia\n\nHello Ole');
    expect(readInvestigationText('Yes.\n```json\ninvestigation-finding\n{"cause":"The')).toBe('Yes.');
    expect(readInvestigationText('An investigation-finding is a marker.')).toBeNull();
});

it('keeps the rows of one investigation together in the section of its first one', () => {
    const item = (key: string) => ({ key }) as InboxItem;
    const parts = groupInvestigatedRows([{ name: 'decisions', items: [item('a'), item('b'), item('c')] }, { name: 'alerts', items: [item('n')] }], [{ itemKeys: ['c', 'a', 'n'] }]);
    expect(parts.map(part => [part.section.name, part.leads, part.investigation !== null, part.items.map(({ key }) => key), part.all.length])).toEqual([
        ['decisions', true, true, ['a', 'c', 'n'], 4], ['decisions', false, false, ['b'], 4],
    ]);
});
