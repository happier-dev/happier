/**
 * @vitest-environment jsdom
 */
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { AUTHORING_MEMORY_ROUTE_V1 } from '@happier-dev/protocol/account/authoringMemory';
import { resolveSessionFollowActionRequest } from '@happier-dev/protocol/sessions/follow/actionTransport';
import { ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID } from '@happier-dev/protocol/sessions/follow/changes';
import { finishLaunchCurtain, holdLaunchCurtain } from '@/boot/launchCurtain';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { useSessionGettingStartedGuidanceBaseModel } from '@/components/sessions/guidance/useSessionGettingStartedGuidanceBaseModel';
import { useVisibleSessionListSummaryState } from '@/hooks/session/useVisibleSessionListSummaryState';
import { InboxSummaryProvider, useSharedInboxSummary } from '@/hooks/inbox/useInboxSummary';
import { useInboxFriendRequests } from '@/hooks/inbox/useInboxFriendRequests';
import { InboxWorkSourcesBoundary } from '@/hooks/inbox/InboxWorkSourcesBoundary';
import { useMachineFleetModel } from '@/components/machines/widgets/MachineFleetWidget';
import { useYourHomeModel } from '@/components/hub/yourHome/useYourHomeModel';
import { createMachineFixture, createMachineMetadataFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { storage, useAuthoringMemoryField } from '@/sync/domains/state/storage';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

const accountId = 'launch-account-inventories';
let homes = 0;
let dispose: (() => Promise<void>) | null = null;

/** The Account inventories a cold boot reads: the Session list, the Machines roster and the Project rows. */
function readInventoryReads(counts: ReadonlyMap<string, number>) {
    const read = (path: string) => counts.get(path) ?? 0;
    return {
        sessions: read('/v2/sessions') + read('/v2/sessions/query') + read('/v2/sessions/active') + read('/v2/session-organization'),
        machines: read('/v1/machines'),
        projectRows: read(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`),
    };
}

/** The reads the rail Inbox badge's own sources start: Workflow and Automation attention, and friend requests. */
function readInboxBadgeReads(counts: ReadonlyMap<string, number>) {
    const read = (path: string) => counts.get(path) ?? 0;
    return {
        workflowAttention: read('/v3/automations/runs/workflow-storage'),
        automationAttention: read('/v3/automations/runs'),
        friendRequests: read('/v1/friends'),
    };
}

/** A cold web launch on a fresh Home, behind the launch curtain, with whatever `surface` the destination mounts. */
async function coldLaunch(surface?: React.ReactNode, sessionHttp?: (url: string, init?: RequestInit) => Promise<Response | undefined>,
    serverUrl = `https://launch-account-inventories-${++homes}.test`) {
    const counts = new Map<string, number>();
    const { profileDefaults } = await import('@/sync/domains/profiles/profile');
    storage.setState(storage.getInitialState(), true);
    const actEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const mount = (node: React.ReactNode) => act(async () => root.render(node));
    if (surface) await mount(surface);
    const restored = await restoreServerAccountForTest({
        serverUrl, accountId,
        configureSocket: configureConnectedServerSocketBoundary,
        request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            counts.set(path, (counts.get(path) ?? 0) + 1);
            const sessionResponse = await sessionHttp?.(String(input), init);
            if (sessionResponse) return sessionResponse;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    dispose = async () => {
        dispose = null;
        await act(async () => root.unmount());
        container.remove();
        actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
        await restored.dispose();
        storage.setState(storage.getInitialState(), true);
    };
    /** Let reads kicked off alongside core readiness reach the transport. */
    const bootReachedInventories = async () => {
        await vi.waitFor(() => {
            expect(storage.getState().isDataReady).toBe(true);
        });
        for (let turn = 0; turn < 20; turn++) await new Promise(resolve => setTimeout(resolve, 0));
    };
    /** The Session list a waiting list demands is read (each inventory is admitted on its own). */
    const sessionListRead = () => vi.waitFor(() => expect(readInventoryReads(counts).sessions).toBeGreaterThan(0));
    /** Only `inventory` is read: the others still wait for the destination to be usable. */
    const onlyRead = async (inventory: keyof ReturnType<typeof readInventoryReads>) => {
        await vi.waitFor(() => expect(readInventoryReads(counts)[inventory]).toBeGreaterThan(0));
        await bootReachedInventories();
        const reads = readInventoryReads(counts);
        expect(Object.entries(reads).filter(([, count]) => count > 0).map(([name]) => name)).toEqual([inventory]);
    };
    /** Workflow and Automation attention are read (friend requests also wait for a ready friends identity). */
    const attentionRead = () => vi.waitFor(() => {
        const reads = readInboxBadgeReads(counts);
        expect(reads.workflowAttention).toBeGreaterThan(0);
        expect(reads.automationAttention).toBeGreaterThan(0);
    });
    return { counts, mount, bootReachedInventories, sessionListRead, onlyRead, attentionRead };
}

/** A Session list with nothing on device yet: it is loading, so it is waiting for the Account's list. */
function LoadingSessionList() {
    const { summary } = useVisibleSessionListSummaryState();
    return React.createElement('LoadingSessionList', { ready: summary.sessionsReady });
}

function GettingStartedGuidance() {
    const { kind } = useSessionGettingStartedGuidanceBaseModel();
    return React.createElement('GettingStartedGuidance', { kind });
}

/** Settings Overview's Machines section (and the Machines widget): it draws this Home's Machines roster. */
function MachineFleet() {
    const { settled, machineCount } = useMachineFleetModel();
    return React.createElement('MachineFleet', { settled, machineCount });
}

/** The app rail's Inbox badge: a count no destination is waiting for at launch. */
function RailInboxBadge() {
    const { count } = useSharedInboxSummary();
    return React.createElement('RailInboxBadge', { count });
}

/** A surface that presents the Inbox summary, such as Home's attention section: it is waiting for it. */
function PresentedInboxSummary() {
    const { count } = useSharedInboxSummary(true, { exactArtifactCounts: true });
    return React.createElement('PresentedInboxSummary', { count });
}

describe('launch Account inventories', () => {
    beforeAll(async () => {
        vi.stubGlobal('__DEV__', true);
        vi.stubGlobal('self', globalThis);
        // The HTML shell starts the curtain, and a loading surface holds it until the last case lets it leave.
        document.documentElement.classList.add('launch-planet');
        holdLaunchCurtain();
        await initializeRealAppRuntimeForTests();
    });
    afterEach(async () => { await dispose?.(); });

    it('reads the Session list alone at boot for a destination whose Session list is waiting', async () => {
        const launch = await coldLaunch(<LoadingSessionList />);
        await launch.onlyRead('sessions');
    });

    it('reads the Session list alone when a waiting Session list mounts before the destination is usable', async () => {
        const launch = await coldLaunch();
        await launch.bootReachedInventories();
        expect(readInventoryReads(launch.counts)).toEqual({ sessions: 0, machines: 0, projectRows: 0 });
        await launch.mount(<LoadingSessionList />);
        await launch.onlyRead('sessions');
    });

    it('waits for the initial Session page before requesting Machines for empty-roster guidance', async () => {
        const roster = createDeferred<Response>();
        const launch = await coldLaunch(<GettingStartedGuidance />, async input => {
            if (new URL(input).pathname === '/v2/sessions') return roster.promise;
            return undefined;
        });
        try {
            await vi.waitFor(() => expect(launch.counts.get('/v2/sessions')).toBe(1));
            await launch.bootReachedInventories();
            expect(readInventoryReads(launch.counts).machines).toBe(0);
        } finally {
            roster.resolve(createEmptyAccountBootstrapHttpResponse('/v2/sessions')!);
        }
        await vi.waitFor(() => expect(readInventoryReads(launch.counts).machines).toBeGreaterThan(0));
    });

    it('starts Authoring Memory only when a consumer reads an authoring preference', async () => {
        function RecentProfile() {
            const profile = useAuthoringMemoryField('lastUsedProfile');
            return <span data-testid="recent-profile">{profile}</span>;
        }
        const launch = await coldLaunch(undefined, async input => {
            if (new URL(input).pathname !== AUTHORING_MEMORY_ROUTE_V1) return undefined;
            return Response.json({ rows: [{ key: 'lastUsedProfile', revision: 1, content: { t: 'plain', v: 'recent-profile' } }] });
        });
        await launch.bootReachedInventories();
        expect.soft(launch.counts.get(AUTHORING_MEMORY_ROUTE_V1) ?? 0).toBe(0);
        await launch.mount(<><RecentProfile /><RecentProfile /></>);
        await vi.waitFor(() => expect(document.querySelector('[data-testid="recent-profile"]')?.textContent).toBe('recent-profile'));
        expect(launch.counts.get(AUTHORING_MEMORY_ROUTE_V1)).toBe(1);
    });

    it('reads the Machines roster alone at boot for a destination that draws it', async () => {
        const launch = await coldLaunch(<MachineFleet />);
        await launch.onlyRead('machines');
    });

    it('opens the stopped Machine on a cold Home that has no other roster reader', async () => {
        function YourHome() {
            const { machines } = useYourHomeModel();
            return <div data-testid="your-home-machines">
                {machines.map(machine => <span key={machine.id}>{machine.name}{machine.online === false ? ' · offline' : ''}</span>)}
            </div>;
        }
        const machine = createMachineFixture({ id: 'studio', active: false, presenceProtocolVersion: 1,
            metadata: createMachineMetadataFixture({ displayName: 'Studio Mac' }) });
        const row = createPlainMachineRowFixture({ id: machine.id, accountId, machine });
        const launch = await coldLaunch(<YourHome />, async url => new URL(url).pathname === '/v1/machines'
            ? Response.json([row]) : undefined);
        await launch.bootReachedInventories();
        expect(readInventoryReads(launch.counts).machines).toBe(1);
        await vi.waitFor(() => expect(document.querySelector('[data-testid="your-home-machines"]')?.textContent)
            .toBe('Studio Mac · offline'));
    });

    it('reads the rail Inbox badge sources at once for a surface that presents the Inbox summary', async () => {
        const launch = await coldLaunch(<InboxSummaryProvider><RailInboxBadge /><PresentedInboxSummary /></InboxSummaryProvider>);
        await launch.attentionRead();
    });

    it('defers Run Follow pagination and pushes for a closed Inbox until the count is demanded', async () => {
        const request = resolveSessionFollowActionRequest('follow.list', {
            receiver: { kind: 'account' }, direction: 'following', sourceKinds: ['execution_run', 'workflow_run'],
        });
        const followList = new URL(request.path, 'https://launch.test');
        const pages: (string | null)[] = [];
        const route = (presentsCount: boolean) => <InboxWorkSourcesBoundary><InboxSummaryProvider>
            <RailInboxBadge />
            {presentsCount ? <PresentedInboxSummary /> : null}
        </InboxSummaryProvider></InboxWorkSourcesBoundary>;
        const launch = await coldLaunch(route(false), async input => {
            const url = new URL(input);
            if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') {
                return Response.json(createRootLayoutFeaturesResponse({ features: { sessions: { following: { enabled: true } } } }));
            }
            if (url.pathname !== followList.pathname || url.searchParams.get('sourceKinds') !== followList.searchParams.get('sourceKinds')) return;
            const cursor = url.searchParams.get('cursor');
            pages.push(cursor);
            return Response.json(cursor === null ? { follows: [], continuation: 'next-page' } : { follows: [] });
        });
        await launch.bootReachedInventories();
        const bootPages = pages.length;
        const scope = storage.getState().profileScope;
        if (!scope) throw new Error('Expected the booted Account scope');
        const publishFollowChange = () => act(async () => {
            publishHomeAccountChange(scope.serverId, [ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID], { changeKinds: ['account'] });
        });
        await publishFollowChange();
        await launch.bootReachedInventories();
        expect({ bootPages, pushPages: pages.length - bootPages }).toEqual({ bootPages: 0, pushPages: 0 });

        await launch.mount(route(true));
        await vi.waitFor(() => expect(pages).toEqual([null, 'next-page']));
        await publishFollowChange();
        await vi.waitFor(() => expect(pages).toEqual([null, 'next-page', null, 'next-page']));
    });

    it('defers metadata upgrades until usable and skips discovery on a certified-empty cold Account', async () => {
        // The app shell's rail badge is mounted on every destination and waits for none of them either.
        const legacyIds = ['legacy-layout-a', 'legacy-layout-b'];
        const sessionStore = createSessionMetadataHttpBoundary(() => ({}));
        for (const id of legacyIds) {
            const { ownerMetadata: _ownerMetadata, ...record } = createPlainSessionCurrentProjectionRecordFixture({ id });
            sessionStore.replaceSession(id, SessionCurrentProjectionRecordV1Schema.parse({
                ...record, metadataLayoutVersion: 0,
                metadata: JSON.stringify({ name: id, path: '/repository', host: 'host' }),
            }));
        }
        const discovered: string[][] = [];
        const sessionHttp = createSessionReadBatchFetchBoundary(async (url, init) => {
            const address = new URL(url instanceof Request ? url.url : url);
            const path = address.pathname;
            if (path === '/v2/sessions/metadata-upgrades') {
                const sessionIds: string[] = [];
                for (const id of legacyIds) {
                    const row = await sessionStore.handle(new URL(`/v2/sessions/${id}`, address))!.json();
                    if (row.session.metadataLayoutVersion === 0) sessionIds.push(id);
                }
                discovered.push(sessionIds);
                return Response.json({ sessionIds });
            }
            if (legacyIds.some(id => path === `/v2/sessions/${id}`)) {
                return sessionStore.handle(address, init) ?? undefined;
            }
            return createEmptyAccountBootstrapHttpResponse(path, init) ?? undefined;
        });
        let metadataKnownEmpty = false;
        let certifiedProfilesRead = 0;
        const handleSession = async (url: string, init?: RequestInit) => {
            const path = new URL(url).pathname;
            if (path === '/v1/account/profile' && metadataKnownEmpty && new URL(url).searchParams.has('includeRepairCandidates')) {
                certifiedProfilesRead++;
                return Response.json(AccountProfileSchema.parse({ id: accountId, name: null, repairCandidates: {
                    artifacts: false, tasks: false, savedSecrets: false, teamLabels: false,
                    machinePresets: false, sessionMetadataUpgrades: false,
                } }));
            }
            return path.startsWith('/v2/sessions') ? sessionHttp(url, init) : undefined;
        };
        const home = 'https://launch-legacy-session-metadata.test';
        const launch = await coldLaunch(<InboxSummaryProvider><RailInboxBadge /></InboxSummaryProvider>, handleSession, home);
        await launch.bootReachedInventories();
        expect(readInventoryReads(launch.counts)).toEqual({ sessions: 0, machines: 0, projectRows: 0 });
        expect(readInboxBadgeReads(launch.counts)).toEqual({ workflowAttention: 0, automationAttention: 0, friendRequests: 0 });
        // A foreground list can finish before the destination is usable. Its
        // repair writes must still wait for the real launch curtain.
        await launch.mount(<><LoadingSessionList /><InboxSummaryProvider><RailInboxBadge /></InboxSummaryProvider></>);
        await launch.sessionListRead();
        await launch.bootReachedInventories();
        const patchesBeforeUsable = [...sessionStore.writes];
        const discoveryBeforeUsable = discovered.length;

        finishLaunchCurtain();
        await launch.attentionRead();
        await vi.waitFor(() => expect([...sessionStore.writes].sort()).toEqual(legacyIds));
        expect(discovered[0]).toEqual(legacyIds);
        await dispose?.();

        // An independent cold Account receives its own certificate for the
        // fixture's now-empty owner set; it has no prior feed cursor to recover.
        metadataKnownEmpty = true;
        const returned = await coldLaunch(<LoadingSessionList />, handleSession);
        await returned.sessionListRead();
        finishLaunchCurtain();
        await returned.bootReachedInventories();
        expect(certifiedProfilesRead).toBe(1);
        expect(returned.counts.get('/v2/sessions/metadata-upgrades') ?? 0).toBe(0);
        expect(discovered).toEqual([legacyIds]);
        expect([...sessionStore.writes].sort()).toEqual(legacyIds);
        expect({ patchesBeforeUsable, discoveryBeforeUsable }).toEqual({ patchesBeforeUsable: [], discoveryBeforeUsable: 0 });
    });

    it.each(['rail badge', 'rail badge and open Inbox'])(
        'waits for the Friends identity before reading requests for the %s',
        async surface => {
            function OpenInboxRequests() {
                const { requests } = useInboxFriendRequests();
                return <span data-testid="visible-friend-requests">{requests.map(request => request.username).join(',')}</span>;
            }
            let username: string | null = null;
            const friendId = 'waiting-friend';
            const launch = await coldLaunch(
                <InboxSummaryProvider>
                    <RailInboxBadge />
                    {surface === 'rail badge and open Inbox' ? <OpenInboxRequests /> : null}
                </InboxSummaryProvider>,
                async input => {
                    const path = new URL(input).pathname;
                    if (path === '/v1/features' || path === '/v1/features/authenticated') {
                        return Response.json(createRootLayoutFeaturesResponse({
                            capabilities: { social: { friends: { allowUsername: true, requiredIdentityProviderId: null } } },
                        }));
                    }
                    if (path === '/v1/account/profile') return Response.json(AccountProfileSchema.parse({ id: accountId, username }));
                    if (path === '/v1/artifacts') return Response.json([]);
                    if (path === '/v1/friends') return Response.json({ friends: [{
                        id: friendId, firstName: 'Waiting', lastName: null, username: friendId,
                        bio: null, avatar: null, status: 'pending', publicKey: null,
                    }] });
                    return undefined;
                },
            );
            finishLaunchCurtain();
            await launch.bootReachedInventories();
            await launch.attentionRead();
            expect.soft(launch.counts.get('/v1/friends') ?? 0).toBe(0);
            const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
            username = 'ready-account';
            await act(async () => getSyncSingleton().refreshProfile());
            await vi.waitFor(() => expect(storage.getState().friends[friendId]?.status).toBe('pending'));
            expect(launch.counts.get('/v1/friends')).toBe(1);
            if (surface === 'rail badge and open Inbox') {
                expect(document.querySelector('[data-testid="visible-friend-requests"]')?.textContent).toBe(friendId);
            }
        },
    );

    it.each(['/', '/settings', '/settings/account/security'])('reads inventories only for a consumer on a usable %s destination', async pathname => {
        const previousPath = window.location.href;
        window.history.replaceState(null, '', pathname);
        try {
            const launch = await coldLaunch();
            finishLaunchCurtain();
            await launch.bootReachedInventories();
            expect.soft(readInventoryReads(launch.counts)).toEqual({ sessions: 0, machines: 0, projectRows: 0 });
            window.history.replaceState(null, '', '/');
            await launch.mount(<LoadingSessionList />);
            await launch.onlyRead('sessions');
        } finally { window.history.replaceState(null, '', previousPath); }
    });
});
