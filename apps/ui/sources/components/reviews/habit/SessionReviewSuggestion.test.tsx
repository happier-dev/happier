import * as React from 'react';
import { act } from 'react-test-renderer';
import { router } from 'expo-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildSessionTurnsProjectionV1, SessionTurnV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import '@/sync/ops/actions/defaultActionExecutor';
import { createSessionFixture, createSessionMessagesFixture, createToolCallMessageFixture, renderHook } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { useExecutionRunLauncherDraft } from '@/components/sessions/runs/launcher/useExecutionRunLauncherDraft';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import { sync } from '@/sync/sync';
import { Modal } from '@/modal';
import { SessionReviewSuggestion } from './SessionReviewSuggestion';
// The sheet is loaded at the first press; here it loads with the file, so no wait depends on how busy the computer is.
import '@/components/sessions/runs/launcher/reviewExecutionRunLaunchSelection';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
afterEach(async () => { await homes.reset(); });

function changedFileEvidence(sessionId: string, turnId = 'previous', paths: readonly string[] = ['src/app.ts'], seq = 1) {
    return createToolCallMessageFixture({ id: `diff-${turnId}`, seq, createdAt: 10, tool: {
        name: 'Diff', state: 'completed', createdAt: 10, startedAt: 10, completedAt: 11, description: null,
        result: { status: 'completed' }, input: {
            files: paths.map(path => ({ file_path: path, oldText: 'a\n', newText: 'b\n', unified_diff: `diff --git a/${path} b/${path}\n` })),
            _happier: { v: 2, protocol: 'codex', provider: 'codex', rawToolName: 'CodexDiff', canonicalToolName: 'Diff',
                sessionChangeScope: 'turn', turnId, sessionId, source: 'provider_native', confidence: 'exact',
                turnStatus: 'completed', seqRange: { startSeqInclusive: seq, endSeqInclusive: seq + 3 } },
        },
    } });
}

describe('SessionReviewSuggestion demand', () => {
    it('offers nothing to a person who may only read the Session', async () => {
        const serverUrl = 'https://suggestion-viewer.example';
        const serverId = await homes.addHome({ name: 'Suggestion viewer', serverUrl, accountId: 'alice' });
        homes.answer(serverId, 'POST /v1/reviews/list', { body: { items: [], cursor: null } });
        const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', request: homes.request });
        await sync.awaitBootstrapForegroundAcquisition();
        const sessionId = 'viewed-session';
        const evidence = changedFileEvidence(sessionId);
        const turn = SessionTurnV1Schema.parse({ turnId: 'latest', status: 'completed', startedAt: 20, updatedAt: 21,
            automationLifecycleFacts: { changedFiles: true } });
        const setAccess = (accessLevel: 'view' | 'edit') => storage.setState({ sessions: { ...storage.getState().sessions,
            [sessionId]: createSessionFixture({ id: sessionId, serverId, accessLevel, latestTurnId: turn.turnId,
                sessionTurns: buildSessionTurnsProjectionV1({ sessionId, latestTurnId: turn.turnId, updatedAt: 21, turns: [turn] }) }) } });
        setAccess('view');
        storage.setState({ sessionMessages: { ...storage.getState().sessionMessages,
            [sessionId]: createSessionMessagesFixture({ messageIdsOldestFirst: [evidence.id], messagesById: { [evidence.id]: evidence }, isLoaded: true }) } });
        const reads = () => homes.requests.filter(request => request.path === '/v1/reviews/list').length;
        const before = reads();
        const screen = await renderScreen(<SessionReviewSuggestion sessionId={sessionId} serverId={serverId} />);
        try {
            expect(reads()).toBe(before);
            await act(async () => { setAccess('edit'); });
            await vi.waitFor(() => expect(reads()).toBe(before + 1));
        } finally { await screen.unmount(); await connection.dispose(); }
    });

    it('reads no Reviews or habits for older changes until the latest turn completes with changed files', async () => {
        const serverUrl = 'https://suggestion-demand.example';
        const serverId = await homes.addHome({ name: 'Suggestion demand', serverUrl, accountId: 'alice' });
        homes.answer(serverId, 'POST /v1/reviews/list', { body: { items: [], cursor: null } });
        const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', request: homes.request });
        await sync.awaitBootstrapForegroundAcquisition();
        const sessionId = 'suggestion-session';
        const evidence = changedFileEvidence(sessionId);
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

describe('SessionReviewSuggestion after a turn that changed the interface', () => {
    type ChangedTurn = Readonly<{ turnId: string; paths: readonly string[] }>;

    /** A Session whose finished turns changed these files, none of them reviewed, with no review habit. */
    async function openSession(sessionId: string, changed: readonly ChangedTurn[]) {
        const serverUrl = `https://${sessionId}.example`;
        const serverId = await homes.addHome({ name: 'Suggestion', serverUrl, accountId: 'alice' });
        homes.answer(serverId, 'POST /v1/reviews/list', { body: { items: [], cursor: null } });
        homes.answer(serverId, 'POST /v3/automations/query', { body: { automations: [], nextCursor: null } });
        const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', request: homes.request });
        await sync.awaitBootstrapForegroundAcquisition();
        const latestTurnId = changed.at(-1)!.turnId;
        const setLatest = (status: 'completed' | 'in_progress') => {
            const turns = changed.map(({ turnId }, index) => SessionTurnV1Schema.parse({ turnId,
                status: turnId === latestTurnId ? status : 'completed', startedAt: 20 + index, updatedAt: 21 + index,
                automationLifecycleFacts: { changedFiles: true } }));
            storage.setState({ sessions: { ...storage.getState().sessions, [sessionId]: createSessionFixture({ id: sessionId, serverId,
                latestTurnId, sessionTurns: buildSessionTurnsProjectionV1({ sessionId, latestTurnId, updatedAt: 30, turns }) }) } });
        };
        const evidence = changed.map(({ turnId, paths }, index) => changedFileEvidence(sessionId, turnId, paths, 1 + index * 4));
        setLatest('completed');
        storage.setState({ sessionMessages: { ...storage.getState().sessionMessages, [sessionId]: createSessionMessagesFixture({
            messageIdsOldestFirst: evidence.map(message => message.id),
            messagesById: Object.fromEntries(evidence.map(message => [message.id, message])), isLoaded: true }) } });
        const screen = await renderScreen(<SessionReviewSuggestion sessionId={sessionId} serverId={serverId} />);
        await vi.waitFor(() => expect(screen.findHostByTestId('session-review-suggestion')).not.toBeNull());
        const offers = () => ['try', 'review-and-try', 'try-habit', 'review', 'habit']
            .filter(offer => screen.findHostByTestId(`session-review-suggestion:${offer}`) !== null);
        /** The steps the start form opens with, read through the form's own draft. */
        const openedSteps = async (draftKey: string) => {
            const lifetime = captureActiveServerAccountScopeLifetime()!;
            const form = await renderHook(() => useExecutionRunLauncherDraft({ lifetime, sessionId, draftKey, createDefaultInput: () => ({}) }));
            const steps = form.getCurrent().actionInput.steps as readonly { kind: string }[] | undefined;
            await form.unmount();
            return steps?.map(step => step.kind);
        };
        return { screen, setLatest, offers, openedSteps,
            dispose: async () => { await screen.unmount(); await connection.dispose(); } };
    }

    it('offers to try a mixed turn, counting its unreviewed interface files only', async () => {
        const view = await openSession('mixed-turn', [{ turnId: 'latest', paths: ['src/Page.tsx', 'src/page.css', 'src/server.ts'] }]);
        try {
            expect(view.offers()).toEqual(['try', 'review-and-try', 'try-habit']);
            expect(view.screen.getTextContent()).toContain('UI changed in 2 files.');
        } finally { await view.dispose(); }
    });

    it('keeps the plain review offer when a later turn changed no interface file', async () => {
        const view = await openSession('server-turn', [
            { turnId: 'interface', paths: ['src/Page.tsx'] }, { turnId: 'latest', paths: ['src/server.ts'] },
        ]);
        try {
            expect(view.offers()).toEqual(['review', 'habit']);
            expect(view.screen.getTextContent()).toContain('2 changed files haven');
        } finally { await view.dispose(); }
    });

    it.each([['try', 'run-qa', ['try'], 1], ['review-and-try', 'review', ['review', 'try'], 0]] as const)('opens the start form from %s with its steps, Run QA as the sheet', async (offer, draftKey, steps, sheets) => {
        const view = await openSession(`opens-${offer}`, [{ turnId: 'latest', paths: ['src/Page.tsx'] }]);
        vi.mocked(Modal.show).mockClear();
        try {
            await view.screen.pressByTestIdAsync(`session-review-suggestion:${offer}`);
            expect(await view.openedSteps(draftKey)).toEqual(steps);
            await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledTimes(sheets));
        } finally { await view.dispose(); }
    });

    it('opens the same habit as the plain line, and switches nothing on', async () => {
        const view = await openSession('opens-habit', [{ turnId: 'latest', paths: ['src/Page.tsx'] }]);
        try {
            const before = homes.requests.length;
            await view.screen.pressByTestIdAsync('session-review-suggestion:try-habit');
            expect(router.push).toHaveBeenLastCalledWith({ pathname: '/session/[id]/triggers',
                params: { id: 'opens-habit', serverId: expect.any(String) } });
            expect(homes.requests.slice(before).filter(({ method }) => method === 'PUT')).toEqual([]);
        } finally { await view.dispose(); }
    });

    it('goes away when the agent works on', async () => {
        const view = await openSession('works-on', [{ turnId: 'latest', paths: ['src/Page.tsx'] }]);
        try {
            await act(async () => { view.setLatest('in_progress'); });
            expect(view.screen.findHostByTestId('session-review-suggestion')).toBeNull();
        } finally { await view.dispose(); }
    });
});
