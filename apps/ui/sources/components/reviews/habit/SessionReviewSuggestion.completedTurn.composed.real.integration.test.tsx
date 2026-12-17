import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { SessionTurnMutationV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { buildSessionTurnsProjectionV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import type { SessionMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import '@/sync/ops/actions/defaultActionExecutor';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { storage } from '@/sync/domains/state/storageStore';
import { sync } from '@/sync/sync';
import { decideSessionTurnMutation, resolveSessionTurnTerminalStatus } from '../../../../../server/sources/app/session/turns/decideSessionTurnMutation';
import { parseStoredSessionTurns, type SessionTurnStoredRow } from '../../../../../server/sources/app/session/turns/parseSessionTurnState';
import { publishRuntimeTurnChangeSet, type RuntimeTranscriptProjectionSession } from '../../../../../cli/src/agent/runtime/session/transcripts/projectRuntimeTranscriptEvent';
import { buildAcpAgentMessageEnvelope } from '../../../../../cli/src/api/session/acpMessageEnvelope';
import { SessionReviewSuggestion } from './SessionReviewSuggestion';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();

it('reads the retained Session suggestion only when a newly changed completed turn becomes presented', async () => {
    const baseUrl = 'https://retained-suggestion.example';
    const accountId = 'retained-suggestion-account';
    const sessionId = 'retained-suggestion-session';
    const serverId = await homes.addHome({ name: 'Retained Suggestion', serverUrl: baseUrl, accountId });
    homes.answer(serverId, 'POST /v1/reviews/list', { body: { items: [], cursor: null } });
    const messages: SessionMessageV1[] = [];
    const turns = new Map<string, SessionTurnStoredRow>();
    const startedAt = Date.now();
    let observedAt = startedAt;
    let latestTurnId: string | undefined;

    // Persistence is the fixture. The CLI produces the transcript and facts, the Server admits
    // the transition and projects stored turns, and UI reads both through its real Sync intake.
    const transcript: RuntimeTranscriptProjectionSession = {
        sessionId,
        enqueueAgentMessageCommitted: async (provider, body, options) => {
            messages.push({ id: options.localId, seq: messages.length + 1, localId: options.localId,
                sidechainId: null, messageRole: 'agent', createdAt: options.createdAt ?? observedAt,
                updatedAt: options.updatedAt ?? observedAt, transcriptObservationProvenance: options.provenance,
                content: { t: 'plain', v: buildAcpAgentMessageEnvelope({ provider, body, meta: options.meta }) },
            });
            return { persisted: true, delivered: true };
        },
    };
    const mutate = async (turnId: string, change: { action: 'begin' } | { action: 'complete'; changedFiles: boolean | null }) => {
        const mutation = SessionTurnMutationV1Schema.parse({ v: 1, sessionId, turnId,
            action: change.action, mutationId: `${turnId}-${change.action}`, observedAt: ++observedAt,
            ...(change.action === 'complete' ? { automationLifecycleFacts: { changedFiles: change.changedFiles } } : {}),
        });
        const current = turns.get(turnId);
        const terminalStatus = resolveSessionTurnTerminalStatus(mutation);
        const decision = await decideSessionTurnMutation({ mutation,
            currentTurn: current ? { status: current.status, startedAt: Number(current.startedAt), updatedAt: Number(current.updatedAt) } : null,
            targetTurnId: turnId, requestedTurnId: turnId, latestTurnId: latestTurnId ?? null, terminalStatus,
            loadLatestTurnStatus: async id => turns.get(id)?.status ?? null,
        });
        expect(decision.ok).toBe(true);
        latestTurnId = turnId;
        turns.set(turnId, { turnId, status: terminalStatus ?? 'in_progress', startedAt: current?.startedAt ?? observedAt,
            updatedAt: observedAt, ...(terminalStatus ? { terminalAt: observedAt } : {}),
            ...(mutation.action === 'complete' ? { automationLifecycleFactsJson: JSON.stringify(mutation.automationLifecycleFacts) } : {}),
        });
    };
    const complete = async (turnId: string, filePath?: string) => {
        let facts: { turnId: string; changedFiles: boolean | null } | undefined;
        const firstSeq = messages.length + 1;
        await publishRuntimeTurnChangeSet({ session: transcript, provider: 'codex',
            source: { protocol: 'native', agent: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            eventKind: 'turn-complete', hasToolActivity: Boolean(filePath),
            turnChangeSet: { sessionId, turnId, seqRange: { startSeqInclusive: firstSeq, endSeqInclusive: firstSeq + 1 },
                status: 'completed', provider: 'codex', derivedAt: observedAt,
                files: filePath ? [{ filePath, changeKind: 'modified', oldText: 'old\n', newText: 'new\n',
                    source: 'provider_tool', confidence: 'exact', provider: 'codex' }] : [],
            },
            onTurnChangeFacts: producerFacts => { facts = producerFacts; },
        });
        if (!facts) throw new Error('Runtime did not publish completion evidence');
        await mutate(facts.turnId, { action: 'complete', changedFiles: facts.changedFiles });
    };
    const request = createSessionReadBatchFetchBoundary(async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === `/v2/sessions/${sessionId}`) {
            const session = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, seq: messages.length,
                active: true, createdAt: startedAt, updatedAt: observedAt, activeAt: observedAt });
            const latest = latestTurnId ? turns.get(latestTurnId) : undefined;
            return Response.json({ session: { ...session, latestTurnId, latestTurnStatus: latest?.status,
                latestTurnStatusObservedAt: latest?.updatedAt } });
        }
        if (path === `/v1/sessions/${sessionId}/turns`) return Response.json(buildSessionTurnsProjectionV1({
            sessionId, latestTurnId, updatedAt: observedAt, turns: parseStoredSessionTurns([...turns.values()]),
        }));
        if (path === `/v1/sessions/${sessionId}/messages`) return Response.json({
            messages: [...messages].reverse(), hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
        });
        return homes.request(url, init);
    });
    const hydrate = async (turnId: string, status: 'in_progress' | 'completed', changedFiles?: boolean) => {
        const result = await sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId, forceRefresh: true,
            includeTurnsProjection: true, hydrateMessages: true, awaitMessageHydration: true });
        expect(result).toMatchObject({ kind: 'available', sessionId });
        expect(storage.getState().sessions[sessionId]?.sessionTurns?.turns.find(turn => turn.turnId === turnId)).toMatchObject({
            turnId, status, ...(changedFiles === undefined ? {} : { automationLifecycleFacts: { changedFiles } }),
        });
    };
    const page = (presented: boolean) => (
        <PluginSurfaceFocusEligibilityProvider active presentationActive={presented}>
            <SessionReviewSuggestion sessionId={sessionId} serverId={serverId} />
        </PluginSurfaceFocusEligibilityProvider>
    );
    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
        await mutate('earlier-change', { action: 'begin' });
        await complete('earlier-change', 'src/earlier.ts');
        await mutate('latest-clean', { action: 'begin' });
        await complete('latest-clean');
        connection = await restoreServerAccountForTest({ serverUrl: baseUrl, accountId, request });
        await sync.awaitBootstrapForegroundAcquisition();
        await hydrate('latest-clean', 'completed', false);
        const start = homes.requests.length;
        const count = () => ({
            reviews: homes.requests.slice(start).filter(request => request.path === '/v1/reviews/list').length,
            habits: homes.requests.slice(start).filter(request => request.path === '/v3/automations/query').length,
        });
        screen = await renderScreen(page(true));
        expect(count()).toEqual({ reviews: 0, habits: 0 });
        await mutate('latest-change', { action: 'begin' });
        await act(async () => { await hydrate('latest-change', 'in_progress'); });
        expect(count()).toEqual({ reviews: 0, habits: 0 });
        await act(async () => { screen!.update(page(false)); });
        await complete('latest-change', 'src/latest.ts');
        await act(async () => { await hydrate('latest-change', 'completed', true); });
        await flushHookEffects();
        const hidden = count();
        await act(async () => { screen!.update(page(true)); });
        await waitForHomeGovernance(() => expect(screen!.findHostByTestId('session-review-suggestion')).not.toBeNull());
        const total = count();
        const revealed = { reviews: total.reviews - hidden.reviews, habits: total.habits - hidden.habits };
        console.info('retained_session_review_suggestion_completed_turn_cost', { hidden, revealed });
        expect({ hidden, total }).toEqual({ hidden: { reviews: 0, habits: 0 }, total: { reviews: 1, habits: 2 } });
    } finally {
        await screen?.unmount();
        await connection?.dispose();
        await homes.reset();
    }
});
