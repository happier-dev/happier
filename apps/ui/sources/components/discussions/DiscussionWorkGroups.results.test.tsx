import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { buildReturnedTaskEditionPart, DiscussionProducerV1Schema, DiscussionTextMessageContentV1Schema } from '@happier-dev/protocol/discussions/content';
import { TEAM_DIRECTORY_PAGE_LIMIT_DEFAULT_V1, teamDirectoryQueryKeyV1, type TeamsListInputV1 } from '@happier-dev/protocol/teams';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { WorkflowDefinitionListResultV1Schema, WorkflowRunSourceSummariesResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';

import { createDeferred, renderScreen } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createWorkflowRunRecentSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import { createTeamAddress } from '@/sync/domains/teams/teamAddress';
import { loadMoreTeamsDirectory, observeTeamsDirectory, refreshTeam, refreshTeamsDirectory } from '@/sync/engine/teams/teamsDirectoryEngine';
import { getTeamsDirectorySnapshot } from '@/sync/store/teams/teamsSnapshots';
import { sync } from '@/sync/sync';

import { DiscussionSavedMethodRow } from './DiscussionSavedMethodRow';
import { DiscussionWorkGroups } from './DiscussionWorkGroups';
import { useDiscussionWork } from './useDiscussionWork';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

/** The browser's knowledge of what is on screen. */
const screenOf = new Map<Element, (visible: boolean) => void>();
class ScreenObserver {
    constructor(private readonly notify: (entries: readonly { isIntersecting: boolean }[]) => void) {}
    observe(node: Element) { screenOf.set(node, visible => this.notify([{ isIntersecting: visible }])); }
    disconnect() {}
}

const initialState = getStorage().getState();
const platform = Platform.OS;
let disposeHome: (() => Promise<void>) | undefined;
beforeEach(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
    vi.stubGlobal('IntersectionObserver', ScreenObserver);
});
afterEach(async () => {
    await act(async () => {
        sync?.disconnectServer();
        await disposeHome?.();
        disposeHome = undefined;
        retireActiveServerAccountScopeLifetime();
        getStorage().setState(initialState, true);
    });
    vi.unstubAllGlobals();
    screenOf.clear();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
});

const OPENED = '11111111-1111-4111-8111-111111112941';
const CLOSED = '11111111-1111-4111-8111-111111112942';
const EDITION_WORDS = 'February 412, March 331';
const SENTENCE = 'Fewer people went on to pay.';

/** The parts of an opened message these groups read. */
function returned(id: string, seq: number, editions: readonly string[]): DiscussionOpenedMessageV1 {
    return { id, discussionId: 'sales', seq, localId: null, authorAccountId: 'bob', replyTarget: null, createdAt: seq, updatedAt: seq,
        producerV1: DiscussionProducerV1Schema.parse({ v: 1, kind: 'agent', sessionId: 'report-agent' }),
        content: DiscussionTextMessageContentV1Schema.parse({ v: 1, parts: [
            { t: 'triage_entry', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(id, 'bob') } },
            { t: 'text', text: `Task ${id}` }, { t: 'text', text: `\n\n${SENTENCE}` },
            ...editions.map(edition => buildReturnedTaskEditionPart(edition, 'Sales')),
        ] }) } as unknown as DiscussionOpenedMessageV1;
}

it('draws what came back among the Results, only for somebody who may open it, and reads it once it is on screen', async () => {
    const reads: string[] = [];
    const header = { title: 'Sales', mime: 'text/markdown' };
    const served = await serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://discussion-results.test', accountId: 'alice', currentAccount: true }],
        route: request => {
            const id = /^\/v1\/artifacts\/([0-9a-f-]{36})$/u.exec(request.path)?.[1];
            if (id) {
                reads.push(id);
                return id === OPENED ? Response.json(createPlainArtifactHttpFixture({ id, title: header.title, header, rawHeader: header, body: EDITION_WORDS,
                    access: 'view', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, isDecrypted: true }, 'bob'))
                    : Response.json({ error: 'Artifact not found' }, { status: 404 });
            }
            const init = { method: request.method, ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) };
            return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search, init) ?? undefined;
        } });
    disposeHome = served.dispose;
    expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
    const serverId = served.homes.home!.id;
    const accountLifetime = captureActiveServerAccountScopeLifetime()!;
    const messages = [returned('opened', 1, [OPENED]), returned('closed', 2, [CLOSED]), returned('words', 3, [])];
    const opened: string[] = [];
    function Groups() {
        const work = useDiscussionWork({ discussion: null, accountLifetime, enabled: false, detailsPresented: false });
        return <DiscussionWorkGroups serverId={serverId} discussionId="sales" accountLifetime={accountLifetime} open={false} work={work} messages={messages}
            resolveTaskSource={() => null} onOpenTaskSource={() => undefined} onOpenMessage={id => opened.push(id)} />;
    }
    const screen = await renderScreen(<Groups />, { createNodeMock: () => ({}) });
    const wordsOf = (id: string) => screen.getTextContent(screen.findHostByTestId(`discussion-details-result-${id}`)!);
    expect(wordsOf('opened')).toContain('Task opened');
    expect(reads).toEqual([]);

    await act(async () => { [...screenOf.values()].forEach(notify => notify(true)); });
    await waitForHomeGovernance(() => {
        expect(wordsOf('opened')).toContain(EDITION_WORDS);
        expect(wordsOf('closed')).toContain('sessionWork.cameBack.copyWithheld');
    });
    expect(reads.sort()).toEqual([OPENED, CLOSED]);
    expect(wordsOf('closed')).toContain(SENTENCE);
    expect(wordsOf('words')).toContain(SENTENCE);
    expect(wordsOf('words')).not.toContain('sessionWork.cameBack.copyWithheld');
    await screen.pressByTestIdAsync('discussion-details-result-opened');
    expect(opened).toEqual(['opened']);
    await screen.unmount();
});

it.each([
    { accountId: 'alice', access: 'admin', state: 'waiting_for_review' },
    { accountId: 'bob', access: 'view', state: 'waiting_for_review' },
    { accountId: 'bob', access: 'view', state: 'running' },
] as const)(
    'names the Team and shows the last Run with $access access when the Run is $state', async ({ accountId, access, state }) => {
        const definitionId = '11111111-1111-4111-8111-111111112943';
        const title = 'Team arrival summary';
        const { definitions } = WorkflowDefinitionListResultV1Schema.parse({ definitions: [{
            kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
            metadata: { title }, owner: { kind: 'team', teamId: 'arrivals' }, access, sharedTeamIds: [],
            contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null,
        }] });
        const recent = createWorkflowRunRecentSummaryFixture({
            state, workflowCustodyState: 'pending', invocationAttentionRequired: true, attentionRequired: access === 'admin',
        });
        const at = '2026-12-31T12:00:00.000Z';
        const summaries = WorkflowRunSourceSummariesResultV1Schema.parse({
            summaries: [{ sourceArtifactId: definitionId, lastRun: { ...recent, canEdit: access === 'admin', createdAt: at, startedAt: at, finishedAt: null },
                recent: [recent], needsYouCount: Number(access === 'admin'), needsYouRunId: access === 'admin' ? recent.runId : null }],
            remainingSourceArtifactIds: [],
        });
        const otherTeams = Array.from({ length: TEAM_DIRECTORY_PAGE_LIMIT_DEFAULT_V1 }, (_, index) =>
            teamSummaryFixture({ id: `other-${index}` }));
        const team = teamSummaryFixture({ id: 'arrivals' });
        let allowTeamRead = true;
        let directoryRefresh: ReturnType<typeof createDeferred<Response>> | undefined;
        let readTriggers = false;
        const served = await serveActionHomes({
            homes: [{ key: 'home', serverUrl: `https://method-audience-${access}.test`, accountId, currentAccount: true }],
            route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                    return Response.json(createRootLayoutFeaturesResponse({
                        features: { automations: { enabled: true }, workflows: { enabled: true }, teams: { enabled: true } },
                    }));
                }
                if (request.path === '/v1/teams/list') {
                    const cursor = (request.body as { cursor?: string } | undefined)?.cursor;
                    if (!cursor && directoryRefresh) return directoryRefresh.promise;
                    return Response.json(cursor ? { items: [team], nextCursor: null }
                        : { items: otherTeams, nextCursor: 'next-page' });
                }
                if (request.path === '/v1/teams/get') return allowTeamRead ? Response.json(team)
                    : Response.json({ error: 'team_not_found' }, { status: 404 });
                if (request.path === '/v3/automations/query' && (request.body as { workflowDefinitionId?: string } | undefined)?.workflowDefinitionId === definitionId) {
                    readTriggers = true;
                    return Response.json({ automations: [], nextCursor: null });
                }
                if (request.path === '/v3/automations/runs/workflow-storage'
                    && (request.body as { operation?: string } | undefined)?.operation === 'summaries') return Response.json(summaries);
                const init = { method: request.method, ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) };
                return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search, init) ?? undefined;
            },
        });
        disposeHome = served.dispose;
        expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
        const accountLifetime = captureActiveServerAccountScopeLifetime()!;
        const screen = await renderScreen(<DiscussionSavedMethodRow saved={{ definitionId, definition: definitions[0]!, title }}
            accountLifetime={accountLifetime} icon={<></>} retryListing={() => {}} />);
        const row = `discussion-details-method-${definitionId}`;
        await waitForHomeGovernance(() => {
            expect(readTriggers, JSON.stringify(served.httpRequests.filter(request => request.path.startsWith('/v3/automations'))
                .map(request => ({ path: request.path, query: request.url.search, body: request.body })))).toBe(true);
            const lastRun = screen.findHostByTestId(`${row}-last-run`);
            expect(lastRun).not.toBeNull();
            expect(lastRun?.props.accessibilityLabel).toContain(access === 'admin'
                ? 'workflows.review.waitTitle' : 'workStatus.words.waiting');
            expect(screen.getTextContent()).toContain('workflows.start.visibility.visibleTo');
        });
        expect(served.httpRequests.filter(request => request.path === '/v1/teams/list')).toHaveLength(0);
        expect(served.httpRequests.filter(request => request.path === '/v1/teams/get').map(request => request.body))
            .toEqual([{ v: 1, teamId: team.id }]);
        expect(screen.findHostByTestId(`${row}-triggers-unavailable`)).toBeNull();
        expect(screen.getTextContent()).not.toContain('repeatResult.onlyYou');

        if (access === 'admin') {
            const scope = accountLifetime.scope;
            const input: TeamsListInputV1 = { v: 1, scope: 'member', archived: 'active', limit: TEAM_DIRECTORY_PAGE_LIMIT_DEFAULT_V1 };
            const key = teamDirectoryQueryKeyV1(input);
            const releaseDirectory = observeTeamsDirectory(scope, input);
            try {
                await waitForHomeGovernance(() => expect(getTeamsDirectorySnapshot(scope, key)?.nextCursor).toBe('next-page'));
                await loadMoreTeamsDirectory(scope, input);
                const loadedIds = () => getTeamsDirectorySnapshot(scope, key)?.data?.map(item => item.id);
                const expectedIds = [...otherTeams, team].map(item => item.id);
                expect(loadedIds()).toEqual(expectedIds);
                const pending = createDeferred<Response>();
                directoryRefresh = pending;
                const refreshing = refreshTeamsDirectory(scope, input);
                try {
                    await waitForHomeGovernance(() => expect(getTeamsDirectorySnapshot(scope, key)?.status).toBe('refreshing'));
                    expect(loadedIds()).toEqual(expectedIds);
                } finally {
                    pending.resolve(Response.json({ items: otherTeams, nextCursor: 'next-page' }));
                    await refreshing;
                    directoryRefresh = undefined;
                }
                expect(loadedIds()).toEqual(expectedIds);
            } finally {
                releaseDirectory();
            }
        } else {
            allowTeamRead = false;
            await act(async () => { await refreshTeam(accountLifetime.scope, createTeamAddress(accountLifetime.scope.serverId, team.id)!); });
            expect(screen.getTextContent()).not.toContain('workflows.start.visibility.visibleTo');
        }
        await screen.unmount();
    },
);
