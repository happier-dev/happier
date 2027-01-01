import * as React from 'react';
import { afterEach, expect, it } from 'vitest';

import { AuthProvider } from '@/auth/context/AuthContext';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';

import { AskedRequestForm } from './AskedRequestForm';

afterEach(standardCleanup);

const day = 'Which day?';
const printer = 'Which printer?';
const open = (title: string) => t('askSomebody.you.openChat', { title });

it.each([
    { name: 'puts each chat with its own question', places: [[1], [0]],
        order: ['Prices', day, open('Prices'), 'Letters', printer, open('Letters')] },
    { name: 'keeps the chats of an older App together below the last question', places: [undefined, undefined],
        order: [day, printer, open('Letters'), open('Prices')] },
])('$name', async ({ places, order }) => {
    const screen = await renderScreen(<AuthProvider initialCredentials={null}><AskedRequestForm serverId="home" accountId="sam" discussionId="discussion" messageId="asked" name="Nora" request={{
        questions: [{ question: day, options: [] }, { question: printer, options: [] }], line: '', picked: [],
        sources: ['Letters', 'Prices'].map((title, index) => ({ sessionId: title.toLowerCase(), title, ...(places[index] ? { questions: places[index] } : {}) })),
    }} /></AuthProvider>);
    try {
        const shown = new RegExp(order.map(words => words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^]*'));
        expect(screen.getTextContent()).toMatch(shown);
        expect(screen.getTextContent().split(open('Prices'))).toHaveLength(2);
    } finally { await screen.unmount(); }
});
