import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { buildProtectedSessionInputTextRecordV1, buildTrustedHostSessionInputAdmissionV1, projectSettledSessionInputMeta, settleSessionInputRequest } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { buildSessionInputForgeEvidenceAttachmentValuesV1, SESSION_INPUT_FORGE_EVIDENCE_ATTACHMENT_IDENTITY_V1 } from '@happier-dev/protocol/sessions/messages/sessionInputForgeEvidenceAttachmentV1';
import { SessionInputForgeEvidenceV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { ForgeEvidenceInputCard } from './ForgeEvidenceInputCard';
import { act } from 'react-test-renderer';
import { createTranscriptFindModel } from '../find/useTranscriptFind';
import { TranscriptFindProvider } from '../find/TranscriptFindContext';
import { StructuredMessageBlock } from '../structured/StructuredMessageBlock';
import { projectTranscriptFindText } from '../find/transcriptFindText';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

afterEach(standardCleanup);

it('shows and finds evidence from a stored composer attachment while hiding the agent prompt', async () => {
    const evidence = SessionInputForgeEvidenceV1Schema.parse({ v: 1, items: [{
        source: { kind: 'hostedCi', label: 'Pipeline 42' },
        author: { kind: 'bot', label: 'Build watcher' },
        text: 'Compilation failed\nSee stderr for details.',
    }, {
        source: { kind: 'databaseFinding', label: 'Database' },
        author: { kind: 'process' },
        text: JSON.stringify({ outcome: 'missing column' }),
    }] });
    const admission = buildTrustedHostSessionInputAdmissionV1('ui');
    const record = buildProtectedSessionInputTextRecordV1({
        text: 'Hidden prompt for the agent',
        admission,
        meta: {
            happierStructuredInputV1: {
                v: 1,
                composerAttachments: buildSessionInputForgeEvidenceAttachmentValuesV1(evidence).map((value, index) => ({
                    v: 1, instanceId: `evidence-${index}`, attachment: SESSION_INPUT_FORGE_EVIDENCE_ATTACHMENT_IDENTITY_V1,
                    ...value, presentation: { ...value.presentation, typeLabel: 'Evidence' },
                })),
            },
        },
    });
    const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedMachine' };
    const authority = settleSessionInputRequest({
        request: admission.request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt,
    });
    const normalized = normalizeRawMessage('stored-evidence', 'first-input', 1, {
        ...record,
        meta: projectSettledSessionInputMeta({ meta: record.meta, request: admission.request, authority, inputAdmissionReceipt }),
    }, { seq: 1 });
    if (!normalized) throw new Error('Expected the stored user record to normalize');
    const [message] = reducer(createReducer(), [normalized]).messages;
    if (message?.kind !== 'user-text') throw new Error('Expected a user text message');
    expect(message.text).toBe('Hidden prompt for the agent');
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
    expect(screen.getTextContent()).toContain('Pipeline 42');
    expect(screen.getTextContent()).not.toContain('Hidden prompt for the agent');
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
