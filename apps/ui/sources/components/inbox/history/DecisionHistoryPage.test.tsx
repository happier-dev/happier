import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { pendingRequestOccurrenceKey } from '@happier-dev/session-core/pending';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';

import type { DecisionHistoryResult } from '@/activity/history/decisionHistoryTypes';
import { act, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import {
    createPlainSessionByIdResponseFixture, createSessionFixture, createSessionListRenderableSessionFixture,
} from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storage';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { t } from '@/text';
import { useEarlierDecisions } from './useEarlierDecisions';

const route = vi.hoisted(() => ({ params: {} as Record<string, string> }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: '/inbox/history', params: () => route.params }).module;
});
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true });
});

afterEach(() => {
    standardCleanup();
    route.params = {};
});

it('keeps loading pages with no decisions and stops when the cursor ends', async () => {
    let pages = 0;
    const hook = await renderHook(() => {
        const [hasMore, setHasMore] = React.useState(true);
        const loadMore = React.useCallback(async () => {
            pages += 1;
            if (pages === 2) setHasMore(false);
        }, []);
        const history = { rows: [], status: 'ready', hasMore, loadMore, refreshing: false } satisfies Partial<DecisionHistoryResult>;
        return useEarlierDecisions(history);
    });
    await expect.poll(() => hook.getCurrent().looking).toBe(false);
    expect(pages).toBe(2);
    await act(async () => hook.getCurrent().lookEarlier());
    expect(pages).toBe(2);
});

const homeAccount = 'history-person';
const requestedAt = 50;
const completedAt = 60;
const own = {
    tool: 'AskUserQuestion', kind: 'user_action', status: 'approved' as const, createdAt: requestedAt, completedAt,
    arguments: { questions: [{ question: 'Where should it go?', options: [{ label: 'Here' }] }] },
    answers: { 'Where should it go?': ['Here'] }, answeredBy: { kind: 'person' as const, accountId: homeAccount },
};
const recorded = {
    own,
    lead: { ...own, arguments: { questions: [{ question: 'Which approach?' }] }, answers: { 'Which approach?': ['Simple'] },
        answeredBy: { kind: 'session' as const, sessionId: 'lead-session' } },
    approval: { tool: 'Bash', status: 'approved' as const, createdAt: requestedAt, completedAt, arguments: { command: 'pwd' } },
};

async function withRenderedHistory(
    params: (key: (id: string) => string, serverId: string) => Record<string, string>,
    check: (screen: Awaited<ReturnType<typeof renderScreen>>, key: (id: string) => string) => Promise<void>,
    isAway: () => boolean = () => false,
) {
    const original = storage.getState();
    const home = await serveAccountHomes({
        homes: [{ key: 'main', serverUrl: 'https://history-page.test', accountId: homeAccount }],
        route(request) {
            if (request.path !== '/v2/sessions/read-batch') return undefined;
            if (isAway()) return new Response('', { status: 502 });
            const { sessionIds } = SessionReadBatchRequestV1Schema.parse(request.body);
            return Response.json({ results: sessionIds.map(sessionId => ({
                sessionId, detail: sessionId === 'inaccessible' ? { status: 403, body: { error: 'forbidden' } }
                    : { status: 200, body: { session: createPlainSessionByIdResponseFixture(createSessionFixture({
                        id: sessionId, agentState: { requests: {}, completedRequests: { [sessionId]: recorded[sessionId as keyof typeof recorded] } },
                    })).session, observationCursor: 1 } },
            })) });
        },
    });
    try {
        const target = home.homes.main!;
        const scope = { serverId: target.id, accountId: homeAccount };
        const key = (id: string) => pendingRequestOccurrenceKey({ ...scope, sessionId: id, requestId: id, requestCreatedAt: requestedAt });
        route.params = params(key, target.id);
        publishAppliedActiveServerSnapshot({ serverId: target.id, serverUrl: target.serverUrl, generation: 0 });
        const ids = [...Object.keys(recorded), 'inaccessible'];
        storage.setState({
            profileScope: scope, sessions: {}, socketStatus: isAway() ? 'disconnected' : 'connected', ordinarySessionListMembershipByServerId: { [target.id]: ids },
            sessionListRowsByServerId: { [target.id]: Object.fromEntries(ids.map(id => [id, createSessionListRenderableSessionFixture({ id })])) },
        });
        const { DecisionHistoryPage } = await import('./DecisionHistoryPage');
        const screen = await renderScreen(<DecisionHistoryPage />);
        await check(screen, key);
        expect(home.requests.some(request => request.path === '/v2/sessions/read-batch')).toBe(true);
    } finally {
        standardCleanup();
        await home.dispose();
        storage.setState({
            profileScope: original.profileScope, sessions: original.sessions, socketStatus: original.socketStatus,
            ordinarySessionListMembershipByServerId: original.ordinarySessionListMembershipByServerId,
            sessionListRowsByServerId: original.sessionListRowsByServerId,
        });
    }
}

it('opens a cold ?decision link with no pending question', async () => {
    await withRenderedHistory(key => ({ decision: key('own') }), async screen => {
        await expect.poll(() => screen.findByTestId('decision-history.detail') !== null).toBe(true);
        expect(screen.getTextContent(screen.findByTestId('decision-history.detail')!)).toContain('Where should it go?');
    });
});

it('shows unavailable sources alongside readable decisions', async () => {
    await withRenderedHistory(() => ({}), async (screen, key) => {
        await expect.poll(() => screen.findByTestId(`decision-history.row:${key('own')}`) !== null).toBe(true);
        expect(screen.findByTestId(`decision-history.row:${key('approval')}`)).not.toBeNull();
        expect(screen.findByTestId('decision-history.partial')).not.toBeNull();
        expect(screen.findByTestId('decision-history.empty')).toBeNull();
    });
});

it('renders an approval without a change line when the change was unrecorded', async () => {
    await withRenderedHistory(key => ({ decision: key('approval') }), async screen => {
        await expect.poll(() => screen.findByTestId('decision-history.answer') !== null).toBe(true);
        expect(screen.getTextContent(screen.findByTestId('decision-history.answer')!)).toBe(t('inbox.work.history.approved'));
        const changeLabel = t('inbox.work.history.alsoAllowed', { items: 'example' }).replace('example', '');
        expect(screen.getTextContent(screen.findByTestId('decision-history.detail')!)).not.toContain(changeLabel);
    });
});

it('lists only answers given for the person when ?show=forYou is set', async () => {
    await withRenderedHistory(() => ({ show: 'forYou' }), async (screen, key) => {
        await expect.poll(() => screen.findByTestId(`decision-history.row:${key('lead')}`) !== null).toBe(true);
        expect(screen.findByTestId(`decision-history.row:${key('own')}`)).toBeNull();
        expect(screen.findByTestId(`decision-history.row:${key('approval')}`)).toBeNull();
    });
});

it('shows only the decisions of the Session it was opened for', async () => {
    await withRenderedHistory((_key, serverId) => ({ sessionId: 'approval', serverId }), async (screen, key) => {
        await expect.poll(() => screen.findByTestId(`decision-history.row:${key('approval')}`) !== null).toBe(true);
        expect(screen.findByTestId(`decision-history.row:${key('own')}`)).toBeNull();
    });
});

it('says only what is missing while its Home is away, and shows the decisions when the Home is back', async () => {
    let away = true;
    await withRenderedHistory(() => ({}), async (screen, key) => {
        await expect.poll(() => screen.findByTestId('decision-history.missing') !== null).toBe(true);
        expect(screen.getTextContent(screen.findByTestId('decision-history.missing')!)).toContain(t('inbox.work.history.sessionsMissing', { count: 4 }));
        expect(screen.findByTestId('decision-history.retry')).not.toBeNull();
        expect(screen.findByTestId('decision-history.partial')).toBeNull();
        expect(screen.findByTestId('decision-history.empty')).toBeNull();
        away = false;
        await act(async () => { storage.setState({ socketStatus: 'connected' }); });
        await expect.poll(() => screen.findByTestId(`decision-history.row:${key('own')}`) !== null).toBe(true);
        expect(screen.findByTestId('decision-history.missing')).toBeNull();
    }, () => away);
});
