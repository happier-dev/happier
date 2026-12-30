import * as React from 'react';
import { expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { GivenRequestForm } from './GivenRequestForm';

it('keeps the quoted question visible without a words field while its Session form is unknown', async () => {
    const screen = await renderScreen(<GivenRequestForm
        target={{ serverId: 'home', accountId: 'sam', discussionId: 'discussion', messageId: 'giving' }}
        request={{ questions: [{ question: 'Where should we go?', options: [{ label: 'Paris' }] }], line: '', picked: [], sources: [] }}
        route={{ serverId: 'home', sessionId: 'session', requestId: 'question', requestCreatedAt: 1, handoverLocalId: 'giving' }}
        name="Alex" lifetime={null} repository={null}
    />);
    try {
        expect(screen.findByTestId('asked-request.giving.0')).not.toBeNull();
        expect(screen.findByTestId('asked-request.giving.0.words')).toBeNull();
    } finally { await screen.unmount(); }
});
