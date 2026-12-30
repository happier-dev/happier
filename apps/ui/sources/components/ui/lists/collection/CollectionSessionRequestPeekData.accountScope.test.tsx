import React from 'react';
import { Text } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentStateSchema } from '@happier-dev/session-core/state';

import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { serveSessionActionHome } from '@/dev/testkit/harness/sessionActionHome';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { CollectionSessionRequestPeekData } from './CollectionSessionRequestPeekData';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

const SESSION_ID = 'collection-held-answer';
const request = { kind: 'question', serverId: '', sessionId: SESSION_ID, requestId: 'question', turnId: 'turn-1' } as const;
const question = { tool: 'AskUserQuestion', kind: 'user_action' as const, arguments: {
    questions: [{ header: 'Build', question: 'Which build?', multiSelect: false, options: [] }],
}, createdAt: 1, turnId: 'turn-1' };

let home: Awaited<ReturnType<typeof serveSessionActionHome>>;

describe('CollectionSessionRequestPeekData', () => {
    beforeEach(async () => {
        home = await serveSessionActionHome({
            homes: [{ key: 'a', serverUrl: 'https://collection-held-answer.test', accountId: 'account-a', currentAccount: true }],
            route: () => undefined,
        });
        const serverId = home.homes.a!.id;
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.getState().applySessions([createSessionFixture({
            id: SESSION_ID, serverId, active: true, encryptionMode: 'plain',
            agentState: AgentStateSchema.parse({ requests: { question }, completedRequests: {} }),
        })]);
        storage.getState().upsertPendingMessage(SESSION_ID, {
            id: 'other-account-answer', localId: 'other-account-answer', createdAt: 2, updatedAt: 2,
            source: 'server_pending', pendingOutboxScope: { serverId, accountId: 'account-b' },
            pendingRequestedAction: { v: 3, kind: 'respond_to_agent' }, text: '', rawRecord: null,
            pendingNativeAnswer: { id: 'question', turnId: 'turn-1', requestCreatedAt: 1,
                approved: true, answers: { 'Which build?': ['Other Account'] } },
        });
    });

    afterEach(async () => {
        await standardCleanup();
        await home.dispose();
    });

    it('does not show a held answer scoped to a different Account', async () => {
        function WaitingAnswer() {
            const source = useSessionTranscriptSource();
            const answer = source.useWaitingAnswer({ id: request.requestId, turnId: request.turnId, createdAt: 1 });
            return <Text testID="waiting-answer">{answer === null ? 'none' : 'held'}</Text>;
        }
        const serverId = home.homes.a!.id;
        const screen = await renderScreen(<AppPaneProvider><CollectionSessionRequestPeekData open
            request={{ ...request, serverId }}>
            {state => state.kind === 'current' ? <WaitingAnswer /> : <Text testID="request-state">{state.kind}</Text>}
        </CollectionSessionRequestPeekData></AppPaneProvider>);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('waiting-answer')).not.toBeNull());
            expect(screen.findByTestId('waiting-answer')!.props.children).toBe('none');
        } finally {
            await screen.unmount();
        }
    });

    it('shows a held answer scoped to the current Account', async () => {
        function WaitingAnswer() {
            const source = useSessionTranscriptSource();
            const answer = source.useWaitingAnswer({ id: request.requestId, turnId: request.turnId, createdAt: 1 });
            return <Text testID="waiting-answer">{answer === null ? 'none' : 'held'}</Text>;
        }
        const serverId = home.homes.a!.id;
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.getState().upsertPendingMessage(SESSION_ID, {
            id: 'same-account-answer', localId: 'same-account-answer', createdAt: 3, updatedAt: 3,
            source: 'server_pending', pendingOutboxScope: { serverId, accountId: 'account-a' },
            pendingRequestedAction: { v: 3, kind: 'respond_to_agent' }, text: '', rawRecord: null,
            pendingNativeAnswer: { id: 'question', turnId: 'turn-1', requestCreatedAt: 1,
                approved: true, answers: { 'Which build?': ['Current Account'] } },
        });
        const screen = await renderScreen(<AppPaneProvider><CollectionSessionRequestPeekData open
            request={{ ...request, serverId }}>
            {state => state.kind === 'current' ? <WaitingAnswer /> : <Text testID="request-state">{state.kind}</Text>}
        </CollectionSessionRequestPeekData></AppPaneProvider>);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('waiting-answer')).not.toBeNull());
            expect(screen.findByTestId('waiting-answer')!.props.children).toBe('held');
        } finally {
            await screen.unmount();
        }
    });
});
