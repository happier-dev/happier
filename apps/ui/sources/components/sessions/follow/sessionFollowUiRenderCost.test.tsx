import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';

import { standardCleanup } from '@/dev/testkit';
import { activateStorageAccountScope } from '@/dev/testkit/mocks/storage';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { renderSettingsView } from '@/dev/testkit/harness/settingsViewHarness';
import { storage } from '@/sync/domains/state/storageStore';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import type { SessionFollowingController } from './useSessionFollowing';
import type { SessionFollowRulesReadResult } from '@/sync/api/session/sessionFollowRulesApi';

const followAction = vi.hoisted(() => ({ execute: vi.fn() }));
const router = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock('@/hooks/server/useFeatureEnabled', () => ({ useFeatureEnabled: () => true }));
vi.mock('@/components/ui/popover', async (importOriginal) => (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));
vi.mock('@/components/appShell/workspace/destinationRoute', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    useRouter: () => router,
}));
vi.mock('@/sync/api/session/sessionFollowApi', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    executeSessionFollowAction: followAction.execute,
}));
vi.mock('@/sync/runtime/connectivity/serverReachabilitySupervisorPool', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    isServerReachabilityNetworkAllowed: () => true,
    subscribeServerReachabilityNetworkAllowed: () => () => undefined,
}));
vi.mock('@/text', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    t: (key: string, params?: { title?: string; count?: number }) =>
        params?.title ? `${key}:${params.title}` : params?.count !== undefined ? `${key}:${params.count}` : key,
}));

import { SessionFollowSourcesEditor } from './SessionFollowSourcesEditor';
import { projectSessionFollowerCensus, SessionPeopleFollowSheet } from '@/components/sessions/collaboration/SessionPeopleFollowSections';
import { useFollowRuleMatchCounts } from './followRuleMatchCounts';

const SERVER_ID = 'srv-follow-cost';
const ACCOUNT_ID = 'acct-follow-cost';

function seedServerRows(rows: Record<string, SessionListRenderableSession>) {
    storage.setState((state) => ({
        ...state,
        sessionListRowsByServerId: {
            ...state.sessionListRowsByServerId,
            [SERVER_ID]: rows,
        },
    }));
}

function mutateUnrelatedRow(sessionId: string, name: string) {
    storage.setState((state) => {
        const currentBucket = state.sessionListRowsByServerId[SERVER_ID] ?? {};
        const prev = currentBucket[sessionId];
        const nextRow = createSessionListRenderableSessionFixture({
            ...(prev ?? {}),
            id: sessionId,
            updatedAt: (prev?.updatedAt ?? 1000) + 1,
            metadata: { name, path: `/repo/${sessionId}` },
        });
        return {
            ...state,
            sessionListRowsByServerId: {
                ...state.sessionListRowsByServerId,
                [SERVER_ID]: {
                    ...currentBucket,
                    [sessionId]: nextRow,
                },
            },
        };
    });
}

describe('Session follow UI render-cost contracts (real Zustand store)', () => {
    let accountScope: Awaited<ReturnType<typeof activateStorageAccountScope>> | undefined;

    beforeEach(async () => {
        followAction.execute.mockReset();
        router.push.mockReset();
        accountScope = await activateStorageAccountScope({ serverId: SERVER_ID, accountId: ACCOUNT_ID });
        const rows: Record<string, SessionListRenderableSession> = {
            'src-1': createSessionListRenderableSessionFixture({ id: 'src-1', encryptionMode: 'plain', metadata: { name: 'Followed Worker', path: '/repo/src-1' } }),
            'lead-1': createSessionListRenderableSessionFixture({ id: 'lead-1', encryptionMode: 'plain', metadata: { name: 'Lead Coordinator', path: '/repo/lead-1' } }),
        };
        for (let i = 0; i < 40; i++) {
            rows[`other-${i}`] = createSessionListRenderableSessionFixture({
                id: `other-${i}`,
                encryptionMode: 'plain',
                metadata: { name: `Other ${i}`, path: `/repo/other-${i}` },
            });
        }
        seedServerRows(rows);
    });

    afterEach(() => {
        standardCleanup();
        accountScope?.dispose();
        accountScope = undefined;
    });

    it('4A: SessionFollowSourcesEditor performs 0 re-renders on 20 unrelated session updates and updates when its followed source changes', async () => {
        const following: SessionFollowingController = {
            projection: {
                sources: [
                    {
                        sourceSessionId: 'src-1',
                        destinationSessionId: 'dest-1',
                        relation: 'follower',
                        policy: { preset: 'important' },
                        deliveryState: 'eligible',
                        hasPendingUpdates: false,
                    },
                ],
                rules: [],
                coverage: 'complete',
            },
            loading: false,
            error: null,
            refresh: async () => {},
            ruleInputs: {
                snapshot: null,
                lifetime: null,
                accountId: ACCOUNT_ID,
                refresh: async () => null,
                loading: false,
            },
        };

        let commits = 0;
        const onRender: React.ProfilerOnRenderCallback = () => { commits++; };

        const screen = await renderSettingsView(
            <React.Profiler id="sources-editor" onRender={onRender}>
                <SessionFollowSourcesEditor
                    destination={{ id: 'dest-1' }}
                    serverId={SERVER_ID}
                    destinationMachineId={null}
                    following={following}
                />
            </React.Profiler>,
            {
                wrapper: ({ children }) => <ListPresentationProvider value="page">{children}</ListPresentationProvider>,
            },
        );

        expect(screen.findAllByTestId('session-follow-source-src-1').length).toBeGreaterThan(0);
        const commitsAfterMount = commits;

        for (let i = 0; i < 20; i++) {
            await act(async () => {
                mutateUnrelatedRow(`other-${i}`, `Other ${i} updated`);
            });
        }

        const unrelatedCommits = commits - commitsAfterMount;
        console.info('UI_COST_4A_SOURCES_EDITOR_UNRELATED_COMMITS', unrelatedCommits);
        expect(unrelatedCommits).toBe(0);

        // Positive control: updating the followed source itself MUST re-render and show the new title.
        await act(async () => {
            mutateUnrelatedRow('src-1', 'Followed Worker Renamed');
        });
        expect(commits - commitsAfterMount).toBeGreaterThanOrEqual(1);
        expect(screen.findAllByTestId('session-follow-source-src-1').some(node =>
            String(node.props.title ?? '').includes('Followed Worker Renamed'),
        )).toBe(true);
    });

    it('4B: SessionPeopleFollowSheet followers list performs 0 re-renders on 20 unrelated session updates and updates when a follower changes', async () => {
        const anchorRef = React.createRef<never>();
        const focusReturnRef = React.createRef<never>();
        const people = {
            enabled: true,
            census: projectSessionFollowerCensus({
                sources: [
                    {
                        sourceSessionId: 'dest-1',
                        destinationSessionId: 'lead-1',
                        relation: 'follower',
                        policy: { preset: 'important' },
                        deliveryState: 'eligible',
                        hasPendingUpdates: false,
                    },
                ],
                follows: [],
                peopleCount: 1,
            }),
            followersLoading: false,
            followersError: null,
            refreshFollowers: () => {},
            following: {
                projection: null,
                loading: false,
                error: null,
                refresh: async () => {},
                ruleInputs: { snapshot: null, lifetime: null, accountId: ACCOUNT_ID, refresh: async () => null, loading: false },
            },
            youLevel: 'quiet' as const,
            youLoading: false,
        };

        let commits = 0;
        const onRender: React.ProfilerOnRenderCallback = () => { commits++; };

        const screen = await renderSettingsView(
            <React.Profiler id="followers-sheet" onRender={onRender}>
                <SessionPeopleFollowSheet
                    target={{ serverId: SERVER_ID, sessionId: 'dest-1' }}
                    machineId={null}
                    direction="followers"
                    people={people}
                    host={{ kind: 'panel', anchorRef, focusReturnRef, onClose: () => {} }}
                />
            </React.Profiler>,
        );

        expect(screen.findAllByTestId('session-people-follower-session-lead-1').length).toBeGreaterThan(0);
        const commitsAfterMount = commits;

        for (let i = 0; i < 20; i++) {
            await act(async () => {
                mutateUnrelatedRow(`other-${i}`, `Other ${i} updated`);
            });
        }

        const unrelatedCommits = commits - commitsAfterMount;
        console.info('UI_COST_4B_FOLLOWERS_SHEET_UNRELATED_COMMITS', unrelatedCommits);
        expect(unrelatedCommits).toBe(0);

        await act(async () => {
            mutateUnrelatedRow('lead-1', 'Lead Coordinator Renamed');
        });
        expect(commits - commitsAfterMount).toBeGreaterThanOrEqual(1);
    });

    it('4C: useFollowRuleMatchCounts batches state updates and deduplicates identical filters across 6 rules', async () => {
        followAction.execute.mockImplementation(async () => ({
            kind: 'ok',
            value: { coverage: 'complete', matchCount: 3, sampleSessionIds: [], competingRuleIds: [] },
        }));

        const snapshot: SessionFollowRulesReadResult = {
            status: 'ready',
            serverId: SERVER_ID,
            accountId: ACCOUNT_ID,
            mode: 'plain',
            credentialScopeKey: 'cred-1',
            rules: [],
        };
        const lifetime = {
            scope: { serverId: SERVER_ID, accountId: ACCOUNT_ID },
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => {} }),
        };
        const acquired = {
            snapshot,
            lifetime,
            accountId: ACCOUNT_ID,
            refresh: async () => snapshot,
            loading: false,
        };
        const filterA = normalizeSessionListFilterV1({ scope: 'all_accessible', show: 'sessions' });
        const filterB = normalizeSessionListFilterV1({ scope: 'my_work', show: 'sessions' });
        const filterC = normalizeSessionListFilterV1({ scope: 'all_accessible', show: 'both' });
        const filterD = normalizeSessionListFilterV1({ scope: 'my_work', show: 'both' });
        const rules = [
            { key: 'r1', filter: filterA },
            { key: 'r2', filter: filterA }, // duplicate of r1
            { key: 'r3', filter: filterB },
            { key: 'r4', filter: filterB }, // duplicate of r3
            { key: 'r5', filter: filterC },
            { key: 'r6', filter: filterD },
        ] as const;

        let renders = 0;
        let latestCounts: Record<string, unknown> = {};
        function Harness() {
            renders++;
            latestCounts = useFollowRuleMatchCounts(SERVER_ID, 'dest-1', rules, acquired as never);
            return null;
        }

        await renderSettingsView(<Harness />);
        await vi.waitFor(() => {
            expect(Object.keys(latestCounts)).toHaveLength(6);
            expect((latestCounts.r6 as { status?: string })?.status).toBe('ready');
        });

        console.info('UI_COST_4C_RULE_COUNTS', { renders, actionCalls: followAction.execute.mock.calls.length });
        // 1 initial render + 1 loading batch + 1 settled batch (not 1 + 12 = 13 renders!)
        expect(renders).toBeLessThanOrEqual(4);
        // 4 unique filters, not 6!
        expect(followAction.execute).toHaveBeenCalledTimes(4);
    });
});
