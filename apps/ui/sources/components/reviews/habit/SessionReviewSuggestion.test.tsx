import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildSessionTurnsProjectionV1, SessionTurnV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import '@/sync/ops/actions/defaultActionExecutor';
import { createSessionFixture, createSessionMessagesFixture, createToolCallMessageFixture } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { storage } from '@/sync/domains/state/storageStore';
import { sync } from '@/sync/sync';
import { SessionReviewSuggestion } from './SessionReviewSuggestion';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
afterEach(async () => { await homes.reset(); });

describe('SessionReviewSuggestion demand', () => {
    it('reads no Reviews or habits for older changes until the latest turn completes with changed files', async () => {
        const serverUrl = 'https://suggestion-demand.example';
        const serverId = await homes.addHome({ name: 'Suggestion demand', serverUrl, accountId: 'alice' });
        homes.answer(serverId, 'POST /v1/reviews/list', { body: { items: [], cursor: null } });
        const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', request: homes.request });
        await sync.awaitBootstrapForegroundAcquisition();
        const sessionId = 'suggestion-session';
        const evidence = createToolCallMessageFixture({ id: 'diff', seq: 1, createdAt: 10, tool: {
            name: 'Diff', state: 'completed', createdAt: 10, startedAt: 10, completedAt: 11, description: null,
            result: { status: 'completed' }, input: {
                files: [{ file_path: 'src/app.ts', oldText: 'a\n', newText: 'b\n', unified_diff: 'diff --git a/src/app.ts b/src/app.ts\n' }],
                _happier: { v: 2, protocol: 'codex', provider: 'codex', rawToolName: 'CodexDiff', canonicalToolName: 'Diff',
                    sessionChangeScope: 'turn', turnId: 'previous', sessionId, source: 'provider_native', confidence: 'exact',
                    turnStatus: 'completed', seqRange: { startSeqInclusive: 1, endSeqInclusive: 4 } },
            },
        } });
        const setTurn = (status: 'completed' | 'in_progress', changedFiles: boolean | null) => {
            const turn = SessionTurnV1Schema.parse({ turnId: 'latest', status, startedAt: 20, updatedAt: 21,
                automationLifecycleFacts: { changedFiles } });
            const session = createSessionFixture({ id: sessionId, serverId, latestTurnId: turn.turnId,
                sessionTurns: buildSessionTurnsProjectionV1({ sessionId, latestTurnId: turn.turnId, updatedAt: 21, turns: [turn] }) });
            storage.setState({ sessions: { ...storage.getState().sessions, [sessionId]: session } });
        };
        setTurn('completed', false);
        storage.setState({ sessionMessages: { ...storage.getState().sessionMessages,
            [sessionId]: createSessionMessagesFixture({ messageIdsOldestFirst: [evidence.id], messagesById: { [evidence.id]: evidence }, isLoaded: true }) } });
        const before = homes.requests.length;
        const newReads = () => homes.requests.slice(before)
            .filter(({ path }) => path === '/v1/reviews/list' || path === '/v3/automations/query')
            .map(({ method, path }) => ({ method, path }));
        const screen = await renderScreen(<SessionReviewSuggestion sessionId={sessionId} serverId={serverId} />);
        try {
            expect(newReads()).toEqual([]);
            await act(async () => { setTurn('in_progress', true); });
            expect(newReads()).toEqual([]);
            await act(async () => { setTurn('completed', null); });
            expect(newReads()).toEqual([]);
            await act(async () => { setTurn('completed', true); });
            await vi.waitFor(() => expect(homes.requests.filter(request => request.path === '/v1/reviews/list')).toHaveLength(1));
        } finally { await screen.unmount(); await connection.dispose(); }
    });
});
