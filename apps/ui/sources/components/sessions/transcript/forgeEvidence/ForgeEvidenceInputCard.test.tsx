import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { SessionInputForgeEvidenceV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { ForgeEvidenceInputCard } from './ForgeEvidenceInputCard';
import { act } from 'react-test-renderer';
import { createTranscriptFindModel } from '../find/useTranscriptFind';
import { TranscriptFindProvider } from '../find/TranscriptFindContext';
import { StructuredMessageBlock } from '../structured/StructuredMessageBlock';
import type { Message } from '@happier-dev/session-core/messages';
import { projectTranscriptFindText } from '../find/transcriptFindText';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

afterEach(standardCleanup);

it('highlights evidence on the card and excludes the prompt it replaces', async () => {
    const evidence = SessionInputForgeEvidenceV1Schema.parse({ v: 1, items: [{
        source: { kind: 'hostedCi', label: 'Pipeline 42' },
        author: { kind: 'bot', label: 'Build watcher' },
        text: 'Compilation failed\nSee stderr for details.',
    }, {
        source: { kind: 'databaseFinding', label: 'Database' },
        author: { kind: 'process' },
        text: JSON.stringify({ outcome: 'missing column' }),
    }] });
    const message = {
        kind: 'user-text', id: 'outside-evidence', localId: null, seq: 1, createdAt: 1,
        text: 'Hidden prompt for the agent', meta: { forgeEvidence: evidence },
    } satisfies Message;
    const model = createTranscriptFindModel({
        readCorpus: () => ({ messages: [message], history: { isLoaded: true, hasOlder: false, isLoadingOlder: false } }),
        loadPage: null,
        jumpToTarget: async () => ({ status: 'not-found', reason: 'unsupported' }),
        reveal: async () => {},
    });
    model.setQuery('Hidden prompt');
    await model.settled();
    expect(model.getOverview().messageIds).toEqual([]);

    const screen = await renderScreen(<TranscriptFindProvider store={model.rowStore}>
        <StructuredMessageBlock message={message} sessionId="session" onJumpToAnchor={() => {}} />
    </TranscriptFindProvider>);
    const find = async (query: string) => {
        await act(async () => { model.setQuery(query); await model.settled(); });
        expect(model.getOverview().currentMessageId).toBe(message.id);
        expect(screen.findHostByTestId('find-match-current')).not.toBeNull();
    };

    for (const text of ['Pipeline 42', 'Build watcher', 'Compilation failed', 'stderr']) await find(text);
    expect(screen.getTextContent()).not.toContain('missing column');
    await find('missing column');
    expect(screen.getTextContent()).toContain('missing column');
    model.dispose();

    expect(projectTranscriptFindText({ ...message, meta: { forgeEvidence: { v: 1, items: [] } } })).toMatchObject([
        { id: 'text', sourceText: message.text },
    ]);
});

it('identifies database evidence and discloses its structured data on request', async () => {
    const evidence = SessionInputForgeEvidenceV1Schema.parse({ v: 1, items: [{
        source: { kind: 'databaseFinding', label: 'Selected database connection' },
        author: { kind: 'process' }, text: JSON.stringify({ task: 'inspect_database_schema' }),
    }] });
    const screen = await renderScreen(<ForgeEvidenceInputCard evidence={evidence} testID="database-evidence" />);
    expect(screen.getTextContent()).toContain(t('message.forgeEvidence.kind.databaseFinding'));
    expect(screen.getTextContent()).toContain('Selected database connection');
    expect(screen.getTextContent()).not.toContain('inspect_database_schema');
    expect(screen.findByProps({ name: 'database' })).toBeTruthy();
    await screen.pressByTestIdAsync('database-evidence.item.0.evidence');
    expect(screen.getTextContent()).toContain('inspect_database_schema');
    await screen.pressByTestIdAsync('database-evidence.item.0.evidence');
    expect(screen.getTextContent()).not.toContain('inspect_database_schema');
});
