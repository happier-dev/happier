import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { workflowRunRowFromSummary } from '@/sync/store/domains/workflowRuns';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { storage } from '@/sync/domains/state/storage';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { t } from '@/text';
import {
    resolveCompactAppDestinations,
    resolveDestinationRefFromHref,
    useDestinationInstanceTitles,
    useDestinationInstanceTitleSnapshots,
    useDestinationInstanceTitleSources,
    type DestinationInstanceTitleEntry,
} from './compactAppDestinationCatalog';

vi.mock('@/sync/sync', async () => ({
    sync: (await import('@/dev/testkit/mocks/sync')).createSessionListHydrationSyncBoundary(),
}));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/sync/api/session/sessionDataKeyEnvelopesApi', () => {
    const unused = () => { throw new Error('Unexpected Session-envelope HTTP request in catalog scope cost test'); };
    return {
        createSessionDataKeyEnvelopeClient: unused,
        readSessionDataKeyEnvelopeCollectionPage: unused,
        prepareSessionDataKeyEnvelopesForScope: unused,
        prepareSessionDataKeyEnvelopesDetached: unused,
    };
});

const scopeA = { serverId: 'home-a', accountId: 'account-a' };
const scopeB = { serverId: 'home-b', accountId: 'account-b' };
const catalog = resolveCompactAppDestinations({
    pages: [],
    builtins: {
        externalSessions: false,
        inbox: true,
        workflows: true,
        friends: false,
    },
});

function destination(href: string) {
    const ref = resolveDestinationRefFromHref(catalog, href);
    if (!ref) throw new Error(`Unregistered fixture destination: ${href}`);
    return ref;
}

function makeArtifact(id: string, title: string): DecryptedArtifact {
    return {
        id,
        title,
        header: { title },
        isDecrypted: true,
        headerVersion: 1,
        bodyVersion: 1,
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
    } as unknown as DecryptedArtifact;
}

describe('compactAppDestinationCatalog subscription scope cost contract', () => {
    const baselineState = storage.getState();

    beforeEach(() => {
        storage.setState(baselineState, true);
        storage.getState().activateProfileScope(scopeA);
        const checkoutA: WorkspaceRefV1 = {
            id: 'checkout-a',
            serverId: scopeA.serverId,
            machineId: 'machine-a',
            rootPath: '/work/lumen',
            label: 'Lumen',
            createdAtMs: 1,
        };
        applyProjectAccountRowsFixture(storage, { workspaceRefs: [checkoutA] });
    });

    afterEach(async () => {
        await standardCleanup();
        storage.setState(baselineState, true);
        vi.restoreAllMocks();
    });

    it('keeps 0 store wakes on empty strips and unrelated collection churn, tracks exact target updates, switches targets/Homes cleanly, and recovers on remove/re-seed', async () => {
        const targetSession = createSessionFixture({
            id: 'sess-target',
            serverId: scopeA.serverId,
            metadata: { path: '/work/target', host: 'box-a', summary: { text: 'Target Session', updatedAt: 1 } },
        });
        const secondSession = createSessionFixture({
            id: 'sess-second',
            serverId: scopeB.serverId,
            metadata: { path: '/work/second', host: 'box-b', summary: { text: 'Second Session', updatedAt: 1 } },
        });
        const siblingSession = createSessionFixture({
            id: 'sess-sibling',
            serverId: scopeA.serverId,
            metadata: { path: '/work/sibling', host: 'box-a', summary: { text: 'Sibling Session', updatedAt: 1 } },
        });

        storage.getState().applySessions([targetSession, secondSession, siblingSession]);
        storage.getState().applyArtifacts([
            makeArtifact('art-target', 'Target Note'),
            makeArtifact('art-sibling', 'Sibling Note'),
        ], storage.getState().artifacts);
        storage.getState().upsertWorkflowRuns([
            workflowRunRowFromSummary(
                createWorkflowRunSummaryFixture({ id: 'run-target', ownerAccountId: scopeA.accountId }),
                { kind: 'available', value: { title: 'Target Run A' } },
            ),
            workflowRunRowFromSummary(
                createWorkflowRunSummaryFixture({ id: 'run-sibling', ownerAccountId: scopeA.accountId }),
                { kind: 'available', value: { title: 'Sibling Run A' } },
            ),
        ], scopeA);

        const realSubscribe = storage.subscribe.bind(storage);
        let storeDeliveries = 0;
        vi.spyOn(storage, 'subscribe').mockImplementation((listener, scope) => {
            return realSubscribe((state, previous) => {
                storeDeliveries += 1;
                listener(state, previous);
            }, scope);
        });

        // Control 1a: empty entry list (e.g. closed overflow strip) subscribes to 0 collections and receives 0 wakes/commits.
        let emptyCommits = 0;
        const emptyStrip: { titles: ReadonlyMap<string, string> | null } = { titles: null };
        function EmptyStripProbe() {
            emptyStrip.titles = useDestinationInstanceTitles(catalog, []);
            return null;
        }
        const emptyScreen = await renderScreen(
            <React.Profiler id="empty-destination-strip" onRender={() => { emptyCommits += 1; }}>
                <EmptyStripProbe />
            </React.Profiler>,
        );
        expect(emptyStrip.titles?.size).toBe(0);

        storeDeliveries = 0;
        emptyCommits = 0;
        await act(async () => {
            storage.getState().applySessions([{
                ...siblingSession,
                updatedAt: 201,
                metadata: { ...siblingSession.metadata!, summary: { text: 'Sibling Empty 1', updatedAt: 2 } },
            }]);
            storage.getState().updateArtifact(makeArtifact('art-sibling', 'Sibling Artifact Empty 1'));
            storage.getState().upsertWorkflowRuns([
                workflowRunRowFromSummary(
                    createWorkflowRunSummaryFixture({ id: 'run-sibling', ownerAccountId: scopeA.accountId, revision: 2 }),
                    { kind: 'available', value: { title: 'Sibling Run Empty 1' } },
                ),
            ], scopeA);
        });
        expect(storeDeliveries).toBe(0);
        expect(emptyCommits).toBe(0);
        await emptyScreen.unmount();

        // Control 1b: per-tab leaf sources AND merged snapshot strip receive 0 wakes on unrelated collection & sibling churn.
        const initialEntries: DestinationInstanceTitleEntry[] = [
            { key: 'static', ref: destination('/settings/appearance') },
            { key: 'session', ref: destination(`/session/${targetSession.id}?serverId=${scopeA.serverId}`) },
            { key: 'artifact', ref: destination('/artifacts/art-target') },
            { key: 'run', ref: destination('/workflows/runs/run-target') },
        ];

        let stripCommits = 0;
        let latestTitles: ReadonlyMap<string, string> = new Map();
        let latestSources: ReturnType<typeof useDestinationInstanceTitleSources> = new Map();

        function StripProbe({ entries }: { entries: readonly DestinationInstanceTitleEntry[] }) {
            latestSources = useDestinationInstanceTitleSources(catalog, entries);
            latestTitles = useDestinationInstanceTitleSnapshots(latestSources, entries);
            return null;
        }

        const screen = await renderScreen(
            <React.Profiler id="destination-strip" onRender={() => { stripCommits += 1; }}>
                <StripProbe entries={initialEntries} />
            </React.Profiler>,
        );
        expect(latestTitles.get('session')).toBe('Target Session');
        expect(latestTitles.get('artifact')).toBe('Target Note');
        expect(latestTitles.get('run')).toContain('Target Run A');

        const staticLeafWakes = vi.fn();
        const sessionLeafWakes = vi.fn();
        const artifactLeafWakes = vi.fn();
        const runLeafWakes = vi.fn();
        const stopStatic = latestSources.get('static')!.subscribe(staticLeafWakes);
        const stopSession = latestSources.get('session')!.subscribe(sessionLeafWakes);
        const stopArtifact = latestSources.get('artifact')!.subscribe(artifactLeafWakes);
        const stopRun = latestSources.get('run')!.subscribe(runLeafWakes);

        try {
            storeDeliveries = 0;
            stripCommits = 0;
            staticLeafWakes.mockClear();
            sessionLeafWakes.mockClear();
            artifactLeafWakes.mockClear();
            runLeafWakes.mockClear();

            for (let tick = 1; tick <= 4; tick += 1) {
                await act(async () => {
                    // Same-Home sibling live-carrier tick (streaming/heartbeat on sessions[sess-sibling]).
                    const prevSessions = storage.getState().sessions;
                    storage.setState({
                        sessions: {
                            ...prevSessions,
                            [siblingSession.id]: { ...prevSessions[siblingSession.id]!, updatedAt: 300 + tick, seq: tick },
                        },
                    });
                    // Foreign-Home full session publication (updates sessions[sess-second] + sessionListRowsByServerId[home-b]).
                    storage.getState().applySessions([{
                        ...secondSession,
                        updatedAt: 300 + tick,
                        metadata: { ...secondSession.metadata!, summary: { text: `Foreign ${tick}`, updatedAt: 10 + tick } },
                    }]);
                    // Unrelated sibling artifact write.
                    storage.getState().updateArtifact(makeArtifact('art-sibling', `Sibling Note ${tick}`));
                    // Unrelated sibling workflow run write.
                    storage.getState().upsertWorkflowRuns([
                        workflowRunRowFromSummary(
                            createWorkflowRunSummaryFixture({ id: 'run-sibling', ownerAccountId: scopeA.accountId, revision: 2 + tick }),
                            { kind: 'available', value: { title: `Sibling Run ${tick}` } },
                        ),
                    ], scopeA);
                    // Unrelated Project rows write (no project tab open).
                    applyProjectAccountRowsFixture(storage, {
                        workspaceRefs: [{
                            id: 'checkout-a',
                            serverId: scopeA.serverId,
                            machineId: 'machine-a',
                            rootPath: '/work/lumen',
                            label: `Lumen ${tick}`,
                            createdAtMs: 1,
                        }],
                    });
                });
            }

            expect(staticLeafWakes).toHaveBeenCalledTimes(0);
            expect(sessionLeafWakes).toHaveBeenCalledTimes(0);
            expect(artifactLeafWakes).toHaveBeenCalledTimes(0);
            expect(runLeafWakes).toHaveBeenCalledTimes(0);
            expect(storeDeliveries).toBe(0);
            expect(stripCommits).toBe(0);

            // Same-Home sibling list-row publication still wakes 0 non-session tabs and triggers 0 strip commits.
            await act(async () => {
                storage.getState().applySessions([{
                    ...siblingSession,
                    updatedAt: 400,
                    metadata: { ...siblingSession.metadata!, summary: { text: 'Sibling List Row Rename', updatedAt: 40 } },
                }]);
            });
            expect(staticLeafWakes).toHaveBeenCalledTimes(0);
            expect(artifactLeafWakes).toHaveBeenCalledTimes(0);
            expect(runLeafWakes).toHaveBeenCalledTimes(0);
            expect(stripCommits).toBe(0);

            // Control 2: positive controls — updating each targeted record wakes ONLY its own leaf and updates rendered title.
            staticLeafWakes.mockClear();
            sessionLeafWakes.mockClear();
            artifactLeafWakes.mockClear();
            runLeafWakes.mockClear();
            stripCommits = 0;

            await act(async () => {
                storage.getState().applySessions([{
                    ...targetSession,
                    updatedAt: 500,
                    metadata: { ...targetSession.metadata!, summary: { text: 'Target Session Renamed', updatedAt: 50 } },
                }]);
            });
            expect(sessionLeafWakes).toHaveBeenCalledTimes(1);
            expect(staticLeafWakes).toHaveBeenCalledTimes(0);
            expect(artifactLeafWakes).toHaveBeenCalledTimes(0);
            expect(runLeafWakes).toHaveBeenCalledTimes(0);
            expect(stripCommits).toBe(1);
            expect(latestTitles.get('session')).toBe('Target Session Renamed');

            sessionLeafWakes.mockClear();
            artifactLeafWakes.mockClear();
            runLeafWakes.mockClear();
            stripCommits = 0;

            await act(async () => {
                storage.getState().updateArtifact(makeArtifact('art-target', 'Target Note Renamed'));
            });
            expect(artifactLeafWakes).toHaveBeenCalledTimes(1);
            expect(staticLeafWakes).toHaveBeenCalledTimes(0);
            expect(sessionLeafWakes).toHaveBeenCalledTimes(0);
            expect(runLeafWakes).toHaveBeenCalledTimes(0);
            expect(stripCommits).toBe(1);
            expect(latestTitles.get('artifact')).toBe('Target Note Renamed');

            artifactLeafWakes.mockClear();
            runLeafWakes.mockClear();
            stripCommits = 0;

            await act(async () => {
                storage.getState().upsertWorkflowRuns([
                    workflowRunRowFromSummary(
                        createWorkflowRunSummaryFixture({ id: 'run-target', ownerAccountId: scopeA.accountId, revision: 2 }),
                        { kind: 'available', value: { title: 'Target Run A Renamed' } },
                    ),
                ], scopeA);
            });
            expect(runLeafWakes).toHaveBeenCalledTimes(1);
            expect(staticLeafWakes).toHaveBeenCalledTimes(0);
            expect(sessionLeafWakes).toHaveBeenCalledTimes(0);
            expect(artifactLeafWakes).toHaveBeenCalledTimes(0);
            expect(stripCommits).toBe(1);
            expect(latestTitles.get('run')).toContain('Target Run A Renamed');
        } finally {
            stopStatic();
            stopSession();
            stopArtifact();
            stopRun();
        }

        // Control 3: target & Home switch — switching strip to sess-second + Home B detaches from sess-target and Home A run key.
        const switchedEntries: DestinationInstanceTitleEntry[] = [
            { key: 'session', ref: destination(`/session/${secondSession.id}?serverId=${scopeB.serverId}`) },
            { key: 'run', ref: destination('/workflows/runs/run-target') },
        ];
        await act(async () => {
            storage.getState().activateProfileScope(scopeB);
            storage.getState().applySessions([{
                ...secondSession,
                updatedAt: 600,
                metadata: { ...secondSession.metadata!, summary: { text: 'Second Session', updatedAt: 60 } },
            }]);
            storage.getState().upsertWorkflowRuns([
                workflowRunRowFromSummary(
                    createWorkflowRunSummaryFixture({ id: 'run-target', ownerAccountId: scopeB.accountId }),
                    { kind: 'available', value: { title: 'Target Run B' } },
                ),
            ], scopeB);
        });
        await screen.update(
            <React.Profiler id="destination-strip" onRender={() => { stripCommits += 1; }}>
                <StripProbe entries={switchedEntries} />
            </React.Profiler>,
        );
        expect(latestTitles.get('session')).toBe('Second Session');
        expect(latestTitles.get('run')).toContain('Target Run B');

        storeDeliveries = 0;
        stripCommits = 0;
        await act(async () => {
            // Mutate old Home-A session and old Home-A run key; strip must stay completely detached.
            storage.getState().applySessions([{
                ...targetSession,
                updatedAt: 700,
                metadata: { ...targetSession.metadata!, summary: { text: 'Old Target After Switch', updatedAt: 70 } },
            }]);
            storage.getState().upsertWorkflowRuns([
                workflowRunRowFromSummary(
                    createWorkflowRunSummaryFixture({ id: 'run-target', ownerAccountId: scopeA.accountId, revision: 3 }),
                    { kind: 'available', value: { title: 'Old Home A Run' } },
                ),
            ], scopeA);
        });
        expect(storeDeliveries).toBe(0);
        expect(stripCommits).toBe(0);

        // Mutate new Home-B run key: updates cleanly.
        await act(async () => {
            storage.getState().upsertWorkflowRuns([
                workflowRunRowFromSummary(
                    createWorkflowRunSummaryFixture({ id: 'run-target', ownerAccountId: scopeB.accountId, revision: 2 }),
                    { kind: 'available', value: { title: 'Target Run B Updated' } },
                ),
            ], scopeB);
        });
        expect(stripCommits).toBe(1);
        expect(latestTitles.get('run')).toContain('Target Run B Updated');

        // Control 4: removal & re-seed recovery for the active Session tab.
        stripCommits = 0;
        await act(async () => {
            storage.getState().deleteSession(secondSession.id, scopeB.serverId);
        });
        expect(stripCommits).toBe(1);
        expect(latestTitles.get('session')).toBe(t('errors.sessionDeleted'));

        stripCommits = 0;
        await act(async () => {
            storage.getState().applySessions([{
                ...secondSession,
                updatedAt: 900,
                metadata: { ...secondSession.metadata!, summary: { text: 'Second Session Restored', updatedAt: 90 } },
            }]);
        });
        expect(stripCommits).toBe(1);
        expect(latestTitles.get('session')).toBe('Second Session Restored');

        await screen.unmount();
    });
});
