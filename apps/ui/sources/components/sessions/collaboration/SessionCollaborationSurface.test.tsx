import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { SessionAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { createCollaborationSessionRecord, createSessionCollaborationHttpBoundary } from '@/dev/testkit/harness/sessionCollaborationNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { ModalChromeHost } from '@/dev/testkit/harness/modalChromeHost';
import { SessionSharingCompatibilityRoute } from '@/app/(app)/session/[id]/sharing';
import { resolveTeamSignInDestination } from '@/components/teams/entry/teamSignInHome';

import { createDeferred, createSessionListRenderableSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { getServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { getServerProfileById, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { buildSessionListRenderableFromSession, type SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { Session } from '@/sync/domains/state/storageTypes';
import { storage } from '@/sync/domains/state/storage';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { SessionCollaborationSurface } from './SessionCollaborationSurface';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { DestinationInstanceContext } from '@/components/appShell/workspace/destinationInstanceContext';
import { publishSessionCollaborationIntent, resetSessionCollaborationIntentsForTests } from './sessionCollaborationIntent';
import type { CustomModalInjectedProps } from '@/modal/types';
import { applyTeamProjection } from '@/sync/store/teams/teamsSnapshots';
import { t } from '@/text';

const publicationModal = vi.hoisted(() => ({
    confirm: vi.fn(async () => true),
    show: vi.fn(), update: vi.fn(), hide: vi.fn(),
}));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ confirmResult: true, spies: publicationModal }).module;
});

const credentials = vi.hoisted(() => ({ serverId: '', accountId: 'collaboration-account', unreadable: false }));
/** Every request this surface issues, captured at the one runtime transport boundary. */
const transport = vi.hoisted(() => ({
    requests: [] as Array<Readonly<{ origin: string; path: string; method: string; authorization: string | null }>>,
    publicationReachable: true,
    featureReadGate: null as Promise<void> | null,
}));
const nativeFocus = vi.hoisted(() => ({
    findNodeHandle: vi.fn<(target: unknown) => number | null>(() => null),
    setAccessibilityFocus: vi.fn(),
}));
/** The live URL this surface is mounted under, so a consumed query key is observable. */
const route = vi.hoisted(() => ({
    pathname: '/session/same-id',
    params: {} as Record<string, string | string[] | undefined>,
    setParams: vi.fn(),
    replace: vi.fn(),
    push: vi.fn(),
    readParams: (() => ({})) as () => Record<string, string | string[] | undefined>,
    applyParams: ((_params: Record<string, string | string[] | undefined>) => undefined) as (params: Record<string, string | string[] | undefined>) => void,
    resetParams: (() => undefined) as () => void,
}));

// The canonical router factory over the repository's own expo-router stub: the
// surface reads route state through it and writes back through the navigation owner.
vi.mock('expo-router', async (importOriginal) => {
    const original = await importOriginal<Record<string, unknown>>();
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const mock = createExpoRouterMock({
        params: () => route.params,
        router: { setParams: route.setParams, replace: route.replace, push: route.push },
    });
    route.readParams = () => mock.state.params;
    route.applyParams = (params) => { mock.state.router.setParams(params); };
    route.resetParams = mock.resetParams;
    return { ...original, ...mock.module };
});

// Window geometry is the platform boundary that selects the responsive host, and
// the shared native runtime reports an 800x600 window whose 600pt minimum edge is
// exactly the canonical tablet breakpoint. This file is the compact iOS phone
// host, so it supplies real phone geometry through the same canonical factory and
// lets the real `useIsTablet`/`determineDeviceType` owner choose the pushed
// Responsibility step rather than the anchored popover.
const phoneWindow = vi.hoisted(() => ({ width: 390, height: 844, scale: 3, fontScale: 1 }));

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    const { createCapturingFlatListMock } = await import('@/dev/testkit/mocks/virtualizedList');
    return createReactNativeNativeMock({ platformOS: 'ios' }, {
        ...createCapturingFlatListMock({ renderItems: true }).module,
        findNodeHandle: nativeFocus.findNodeHandle,
        AccessibilityInfo: { setAccessibilityFocus: nativeFocus.setAccessibilityFocus },
        Dimensions: { get: () => ({ ...phoneWindow }) },
        useWindowDimensions: () => ({ ...phoneWindow }),
    });
});

// The recycler is a platform boundary: its real implementation schedules on
// `requestAnimationFrame`, which this native runner does not provide, so the
// canonical testkit recycler stands in while every list, selection and
// pagination decision above it stays real.
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const original = await importOriginal<Record<string, unknown>>();
    const { createCapturingLegendListMock } = await import('@/dev/testkit');
    return createCapturingLegendListMock({ original, renderItems: true, renderItemLimit: 20 }).module;
});

/**
 * Render counters for the pane's sections outside the access search field and its result
 * list. Each wrapper renders the real component unchanged; it only counts how often the
 * pane re-renders that section, which is the broadcast a keystroke must not reach.
 */
const sectionRenders = vi.hoisted(() => ({ counts: new Map<string, number>() }));
function countSectionRender(name: string): void {
    sectionRenders.counts.set(name, (sectionRenders.counts.get(name) ?? 0) + 1);
}
vi.mock('./SessionPresenceSection', async (importOriginal) => {
    const original = await importOriginal<typeof import('./SessionPresenceSection')>();
    const React = await import('react');
    return { ...original, SessionPresenceSection: (props: Parameters<typeof original.SessionPresenceSection>[0]) => {
        countSectionRender('presence');
        return React.createElement(original.SessionPresenceSection, props);
    } };
});
vi.mock('./SessionExternalSharingAvailabilitySection', async (importOriginal) => {
    const original = await importOriginal<typeof import('./SessionExternalSharingAvailabilitySection')>();
    const React = await import('react');
    return { ...original, SessionExternalSharingAvailabilitySection: (props: Parameters<typeof original.SessionExternalSharingAvailabilitySection>[0]) => {
        countSectionRender('sharingAvailability');
        return React.createElement(original.SessionExternalSharingAvailabilitySection, props);
    } };
});
vi.mock('@/components/sessions/conversations/SessionConversationsBody', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/components/sessions/conversations/SessionConversationsBody')>();
    const React = await import('react');
    return { ...original, SessionConversationsBody: (props: Parameters<typeof original.SessionConversationsBody>[0]) => {
        countSectionRender('conversations');
        return React.createElement(original.SessionConversationsBody, props);
    } };
});

/** The persisted credential this Home would hand to the transport, Account subject included. */
function credentialTokenFor(accountId: string): string {
    return `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64')}.signature`;
}

// Device credential storage is the boundary; scope resolution and Session projections remain real.
vi.mock('@/auth/storage/tokenStorage', async (importOriginal) => {
    const { createTokenStorageModuleMock } = await import('@/dev/testkit/mocks/tokenStorage');
    return createTokenStorageModuleMock({
        importOriginal,
        tokenStorage: {
            getCredentialsForServerUrl: async (_url, options) => {
                // An unreadable device store surfaces only to readers that asked to see it,
                // exactly as the real owner does (serverCredentialAccountScope.test.ts).
                if (credentials.unreadable && options?.serverId === credentials.serverId) {
                    if (options.storageReadFailure === 'surface') throw new Error('secure_storage_unavailable');
                    return null;
                }
                return options?.serverId === credentials.serverId ? {
                    token: `header.${Buffer.from(JSON.stringify({ sub: credentials.accountId })).toString('base64')}.signature`,
                } : null;
            },
        },
    });
});

afterEach(() => {
    standardCleanup();
    storage.setState(storage.getInitialState(), true);
    resetServerFeaturesClientForTests();
    resetSessionCollaborationIntentsForTests();
    resetRuntimeFetch();
    vi.clearAllMocks();
    nativeFocus.findNodeHandle.mockReset();
    nativeFocus.setAccessibilityFocus.mockReset();
});

let network = createSessionCollaborationHttpBoundary();
const homes = new Map<string, ReturnType<typeof network.addHome>>();

function homeFor(serverId: string) {
    const existing = homes.get(serverId);
    if (existing) return existing;
    const profile = getServerProfileById(serverId);
    if (!profile) throw new Error(`Unknown Collaboration fixture Home: ${serverId}`);
    const home = network.addHome(profile.serverUrl, credentials.accountId);
    homes.set(serverId, home);
    return home;
}

function serveSession(serverId: string, capabilities: Parameters<typeof createSessionAccessFixture>[1] = {}) {
    const record = createCollaborationSessionRecord('same-id', {
        effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
            capabilities: createSessionAccessFixture('owner', capabilities).capabilities },
    });
    homeFor(serverId).sessions.set(record.id, record);
    return record;
}

function snapshotRequests(serverId: string) {
    const origin = new URL(getServerProfileById(serverId)!.serverUrl).origin;
    return network.requests.filter((request) => request.url.origin === origin && request.path === '/v2/sessions/same-id');
}

beforeEach(async () => {
    network = createSessionCollaborationHttpBoundary();
    homes.clear();
    publicationModal.show.mockReset().mockReturnValue('public-link-dialog');
    publicationModal.confirm.mockReset().mockResolvedValue(true);
    publicationModal.update.mockReset();
    publicationModal.hide.mockReset();
    transport.requests.length = 0;
    transport.publicationReachable = true;
    transport.featureReadGate = null;
    credentials.unreadable = false;
    route.pathname = '/session/same-id';
    route.params = {};
    // This module-level router mock outlives the whole file, and the consumed
    // `collaborationFocus` key each test writes back is an override that would
    // otherwise mask the same key the next test supplies through `params`.
    route.resetParams();
    route.setParams.mockClear();
    route.replace.mockClear();
    route.push.mockClear();
    // HTTP is the one replaced boundary: the mounted surface, its controllers,
    // scope resolution and the released publication projection stay real, so a
    // request can only reach the Home this surface actually bound itself to.
    setRuntimeFetch(createSessionReadBatchFetchBoundary(async (url, init) => {
        const parsed = new URL(String(url));
        transport.requests.push({
            origin: parsed.origin,
            path: parsed.pathname,
            method: init?.method ?? 'GET',
            authorization: new Headers(init?.headers).get('Authorization'),
        });
        if (parsed.pathname === '/v1/auth/ping') return new Response('{}');
        if (parsed.pathname.startsWith('/v1/features') && transport.featureReadGate) await transport.featureReadGate;
        if (parsed.pathname.endsWith('/public-share') && !transport.publicationReachable) return new Response('{}', { status: 503 });
        const authorization = new Headers(init?.headers).get('Authorization');
        const tokenPayload = authorization?.startsWith('Bearer ') ? authorization.slice(7).split('.')[1] : undefined;
        let accountId: string | null = null;
        if (tokenPayload) {
            const payload: unknown = JSON.parse(Buffer.from(tokenPayload, 'base64url').toString('utf8'));
            if (payload && typeof payload === 'object' && 'sub' in payload && typeof payload.sub === 'string') accountId = payload.sub;
        }
        const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
        return await network.route({ url: parsed, path: parsed.pathname, method: init?.method ?? 'GET', body, accountId })
            ?? Response.json({ error: 'not_found' }, { status: 404 });
    }));
    // The app entry installs this real facade; the discussion owner reaches it
    // to resolve its Session runtime before issuing the actual HTTP read.
    await loadSyncSingletonForTests();
});

type CollaborationFeatureId = 'sharing.session' | 'sharing.public' | 'sessions.conversations' | 'sessions.following';

async function publishFeatures(
    serverId: string,
    enabled: readonly CollaborationFeatureId[],
    disabled: readonly CollaborationFeatureId[] = [],
): Promise<void> {
    const features = homeFor(serverId).features;
    for (const feature of enabled) {
        if (!tryWriteServerEnabledBitInPlace(features, feature, true)) throw new Error(`Unable to enable ${feature}`);
    }
    for (const feature of disabled) {
        if (!tryWriteServerEnabledBitInPlace(features, feature, false)) throw new Error(`Unable to disable ${feature}`);
    }
    const snapshot = await getServerFeaturesSnapshot({ serverId, force: true });
    expect(snapshot.status).toBe('ready');
}

async function publishCollaboration(serverId: string): Promise<void> {
    await publishFeatures(serverId, ['sharing.session', 'sharing.public', 'sessions.conversations']);
}

// The presentation boundary records the request; mount its real body under the canonical chrome host.
function readPresentedSessionShare() {
    type ShareModal = Readonly<{
        component: React.ComponentType<CustomModalInjectedProps>;
        props: Record<string, unknown>;
        chrome?: { testID?: string; title?: string; subtitle?: React.ReactNode; phonePresentation?: string; anchor?: unknown };
    }>;
    return publicationModal.show.mock.calls.map(([config]) => config as ShareModal)
        .filter(config => config.chrome?.testID === 'session-share-modal').at(-1);
}

async function renderPresentedSessionShare(options?: Parameters<typeof renderScreen>[1], onChrome?: React.ComponentProps<typeof ModalChromeHost>['onChrome']) {
    await vi.waitFor(() => expect(readPresentedSessionShare()).toBeDefined());
    const { component: Share, props } = readPresentedSessionShare()!;
    return renderScreen(<AppPaneProvider><ModalChromeHost onChrome={onChrome}>
        {setChrome => <Share {...props} onClose={() => {}} setChrome={setChrome} />}
    </ModalChromeHost></AppPaneProvider>, options);
}

describe('SessionCollaborationSurface', () => {
    it('presents loading then refusal for a retained deep link whose exact Home denies collaboration', async () => {
        const active = await upsertServerProfile({ name: 'Pending feature Home', serverUrl: 'https://pending-collaboration.example.test' });
        credentials.serverId = active.id;
        const features = homeFor(active.id).features;
        if (!tryWriteServerEnabledBitInPlace(features, 'sharing.session', false)) throw new Error('Unable to disable sharing.session');
        if (!tryWriteServerEnabledBitInPlace(features, 'sharing.public', false)) throw new Error('Unable to disable sharing.public');
        const featureRead = createDeferred<void>();
        transport.featureReadGate = featureRead.promise;
        storage.setState({ profileScope: { serverId: active.id, accountId: credentials.accountId } });
        serveSession(active.id);

        const pane = await renderScreen(
            <AppPaneProvider>
                <SessionCollaborationSurface target={{ serverId: active.id, sessionId: 'same-id' }} />
            </AppPaneProvider>,
        );
        await vi.waitFor(() => expect(pane.findByTestId('session-collaboration-admission-loading')).not.toBeNull());
        await act(async () => featureRead.resolve());
        await vi.waitFor(() => expect(pane.findByTestId('session-collaboration-access-card')).not.toBeNull());
        await pane.pressByTestIdAsync('session-collaboration-access-card');
        const screen = await renderPresentedSessionShare();
        await vi.waitFor(() => expect(screen.findByTestId('session-collaboration-sharing-off')).not.toBeNull());
        await screen.unmount();
    });

    it('retains an issued public link across transient snapshot failure without allowing stale mutations', async () => {
        const profile = await upsertServerProfile({ name: 'Snapshot recovery Home', serverUrl: 'https://snapshot-recovery.example.test' });
        credentials.serverId = profile.id;
        await publishFeatures(profile.id, ['sharing.public'], ['sharing.session', 'sessions.conversations']);
        serveSession(profile.id);
        const home = homeFor(profile.id);
        let publicShare: Record<string, unknown> | null = null;
        const writes: string[] = [];
        home.publicationResponse = (request) => {
            if (request.path === '/v1/public-shares' && request.method === 'POST') {
                writes.push('create');
                publicShare = { id: 'publication', expiresAt: null, maxUses: null, useCount: 0,
                    isConsentRequired: true, networkOff: true, updatedAt: 1, addressRevision: 'address', keyDerivation: 'fragment_v1' };
                return new Response(JSON.stringify({ publicShare, viewerOrigin: 'https://public-viewer.example.test' }));
            }
            if (request.path.endsWith('/public-share')) {
                if (request.method === 'DELETE') writes.push('delete');
                return new Response(JSON.stringify({ publicShare, viewerOrigin: 'https://public-viewer.example.test' }));
            }
            return undefined;
        };
        const invalidate = async (seq: number) => act(async () => {
            storage.setState((state) => ({ sessionListRowsByServerId: {
                ...state.sessionListRowsByServerId,
                [profile.id]: { 'same-id': createSessionListRenderableSessionFixture({ id: 'same-id', seq, updatedAt: seq, metadataVersion: seq }) },
            } }));
        });
        publishSessionCollaborationIntent({ serverId: profile.id, sessionId: 'same-id' }, 'publicLink');
        const pane = await renderScreen(<AppPaneProvider>
            <SessionCollaborationSurface target={{ serverId: profile.id, sessionId: 'same-id' }} />
        </AppPaneProvider>);
        const screen = await renderPresentedSessionShare();
        await vi.waitFor(() => expect(snapshotRequests(profile.id).length).toBeGreaterThan(0));
        // The link itself lives in the Share panel; there is no separate publication dialog.
        await vi.waitFor(() => expect(screen.findByTestId('session-public-link-create')).not.toBeNull());
        await screen.pressByTestIdAsync('session-public-link-create');
        await vi.waitFor(() => expect(screen.findByTestId('session-public-link-options')).not.toBeNull());
        // This retention fixture has no published transcript to review. Explicitly
        // disable visual network access before issuing its link through the real owner.
        await act(async () => { screen.findByTestId('session-public-link-network-off')!.props.onValueChange(true); });
        await vi.waitFor(() => expect(screen.findHostByTestId('session-public-link-options-create')?.props.accessibilityState).toMatchObject({ disabled: false }));
        await screen.pressByTestIdAsync('session-public-link-options-create');
        await vi.waitFor(() => expect(screen.findByTestId('session-public-link-url')).not.toBeNull());
        const shownUrl = () => String(screen.findByTestId('session-public-link-url')?.props.children);
        const issuedUrl = shownUrl();
        expect(issuedUrl).toMatch(/^public-viewer\.example\.test\/s\/[^#]+#k=•+$/);
        expect(writes).toEqual(['create']);
        expect(readPresentedSessionShare()).toBeDefined();

        home.snapshotResponse = () => { throw new Error('offline'); };
        await invalidate(2);
        await vi.waitFor(() => expect(screen.findByTestId('session-external-sharing-retry')).not.toBeNull());
        // Continuity: the issued link stays readable, but nothing can change it on stale authority.
        expect(shownUrl()).toBe(issuedUrl);
        expect(screen.findHostByTestId('session-public-link-turn-off')?.props.accessibilityState).toMatchObject({ disabled: true });
        expect(screen.findHostByTestId('session-public-link-new')?.props.accessibilityState).toMatchObject({ disabled: true });
        await screen.pressByTestIdAsync('session-public-link-turn-off');
        expect(writes).toEqual(['create']);

        home.snapshotResponse = undefined;
        await screen.pressByTestIdAsync('session-external-sharing-retry');
        await vi.waitFor(() => expect(screen.findByTestId('session-external-sharing-retry')).toBeNull());
        await vi.waitFor(() => expect(screen.findHostByTestId('session-public-link-turn-off')?.props.accessibilityState).toMatchObject({ disabled: false }));
        expect(shownUrl()).toBe(issuedUrl);

        home.snapshotResponse = () => Response.json({ error: 'forbidden' }, { status: 403 });
        await invalidate(3);
        await vi.waitFor(() => expect(screen.findByTestId('session-public-link-url')).toBeNull());
        expect(writes).toEqual(['create']);
    });

    it.each([['common.on', null], ['approvals.status.expired', 1]] as const)('says %s on the Link tab of an issued link (openings %s)', async (word, maxUses) => {
        const profile = await upsertServerProfile({ name: 'Link state Home', serverUrl: 'https://collaboration-link-state.example.test' });
        credentials.serverId = profile.id;
        await publishFeatures(profile.id, ['sharing.session', 'sharing.public'], ['sessions.conversations']);
        serveSession(profile.id);
        homeFor(profile.id).publicationResponse = request => request.path.endsWith('/public-share')
            ? Response.json({ publicShare: { id: 'publication', expiresAt: null, maxUses, useCount: 1, isConsentRequired: false, updatedAt: 1 } })
            : undefined;
        publishSessionCollaborationIntent({ serverId: profile.id, sessionId: 'same-id' }, 'access');
        await renderScreen(<AppPaneProvider>
            <SessionCollaborationSurface target={{ serverId: profile.id, sessionId: 'same-id' }} />
        </AppPaneProvider>);
        const screen = await renderPresentedSessionShare();
        await vi.waitFor(() => expect(String(screen.findByTestId('session-access-editor:collaboration:session-access-public-link')
            ?.props.accessibilityLabel)).toContain(t(word)));
    });

    it('asks before turning the public link off and removes it through the publication owner', async () => {
        const profile = await upsertServerProfile({ name: 'Turn off Home', serverUrl: 'https://collaboration-turn-off.example.test' });
        credentials.serverId = profile.id;
        await publishFeatures(profile.id, ['sharing.public'], ['sharing.session', 'sessions.conversations']);
        serveSession(profile.id);
        let publicShare: Record<string, unknown> | null = { id: 'publication', expiresAt: null, maxUses: 10, useCount: 3, isConsentRequired: true, updatedAt: 1 };
        const writes: string[] = [];
        homeFor(profile.id).publicationResponse = (request) => {
            if (request.path.endsWith('/public-share')) {
                if (request.method === 'DELETE') { writes.push('delete'); publicShare = null; }
                return new Response(JSON.stringify({ publicShare }));
            }
            return undefined;
        };
        publishSessionCollaborationIntent({ serverId: profile.id, sessionId: 'same-id' }, 'publicLink');
        const pane = await renderScreen(<AppPaneProvider>
            <SessionCollaborationSurface target={{ serverId: profile.id, sessionId: 'same-id' }} />
        </AppPaneProvider>);
        const screen = await renderPresentedSessionShare();
        // A link made earlier cannot be shown again; the card says so and still offers its controls.
        await vi.waitFor(() => expect(screen.findByTestId('session-public-link-hidden')).not.toBeNull());
        expect(screen.getTextContent()).toContain(t('session.collaboration.pane.linkGrants'));

        await screen.pressByTestIdAsync('session-public-link-turn-off');
        // Removal asks in the native Action review; nothing is removed before the person approves it there.
        type Review = Readonly<{
            component: React.ComponentType<CustomModalInjectedProps>; props: Record<string, unknown>; chrome?: { testID?: string };
        }>;
        const readReview = () => publicationModal.show.mock.calls.map(([config]) => config as Review)
            .find(config => config.chrome?.testID === 'actions.confirmation-review.modal');
        await vi.waitFor(() => expect(readReview()).toBeDefined());
        const { component: Review, props } = readReview()!;
        const review = await renderScreen(<ModalChromeHost>
            {setChrome => <Review {...props} onClose={() => {}} setChrome={setChrome} />}
        </ModalChromeHost>);
        expect(writes).toEqual([]);
        await review.pressByTestIdAsync('actions.confirmation-review.decision-approve');
        await vi.waitFor(() => expect(writes).toEqual(['delete']));
        await vi.waitFor(() => expect(screen.findByTestId('session-public-link-create')).not.toBeNull());
    });

    it('presents an unreadable device credential store as unavailable, never as signed out', async () => {
        const profile = await upsertServerProfile({ name: 'Unreadable Home', serverUrl: 'https://collaboration-unreadable.example.test' });
        await publishCollaboration(profile.id);
        credentials.serverId = profile.id;
        credentials.unreadable = true;

        const screen = await renderScreen(
            <AppPaneProvider>
                <SessionCollaborationSurface target={{ serverId: profile.id, sessionId: 'unreadable-session' }} />
            </AppPaneProvider>,
        );
        await vi.waitFor(() => expect(screen.findByTestId('session-collaboration-home-unavailable')).not.toBeNull());
        expect(screen.findByTestId('session-collaboration-signed-out')).toBeNull();
        expect(network.requests.some((request) => request.path.startsWith('/v2/sessions/'))).toBe(false);
    });

    it('hydrates publication from the exact inactive Home when the active Home has the same raw Session id', async () => {
        const active = await upsertServerProfile({ name: 'Active Home', serverUrl: 'https://collaboration-active-other.example.test' });
        const profile = await upsertServerProfile({ name: 'Collaboration test Home', serverUrl: 'https://collaboration-inactive.example.test' });
        // Access/publication use the detached exact-Home reader. Conversations
        // independently hydrate the canonical Session cache for System Records.
        await publishFeatures(profile.id, ['sharing.session', 'sharing.public'], ['sessions.conversations']);
        credentials.serverId = profile.id;
        serveSession(profile.id);
        const rows = {};
        const index: SessionListIndexItem[] = [];
        storage.setState((state) => ({
            profileScope: { serverId: active.id, accountId: 'active-account' },
            sessions: {
                ...state.sessions,
                'same-id': {
                    id: 'same-id', serverId: active.id, metadata: null,
                    currentStorageState: 'hosted', transcriptShareable: true,
                    access: { capabilities: { managePublicLink: false } },
                } as unknown as Session,
            },
            sessionListRowsByServerId: { ...state.sessionListRowsByServerId, [profile.id]: rows },
            sessionListIndexByServerId: { ...state.sessionListIndexByServerId, [profile.id]: index },
        }));
        const activeSession = storage.getState().sessions['same-id'];
        publishSessionCollaborationIntent({ serverId: profile.id, sessionId: 'same-id' }, 'access');

        const pane = await renderScreen(
            <AppPaneProvider>
                <SessionCollaborationSurface target={{ serverId: profile.id, sessionId: 'same-id' }} />
            </AppPaneProvider>,
        );
        const screen = await renderPresentedSessionShare();
        await vi.waitFor(() => expect(screen.findByTestId('session-access-editor:collaboration')).not.toBeNull());
        expect(storage.getState().sessionListRowsByServerId[profile.id]).toBe(rows);
        expect(storage.getState().sessionListIndexByServerId[profile.id]).toBe(index);
        await vi.waitFor(() => expect(snapshotRequests(profile.id).length).toBeGreaterThan(0));
        await vi.waitFor(() => expect(screen.findByTestId('session-access-editor:collaboration:session-access-public-link')).not.toBeNull());
        // OWNER-RULINGS 2026-12-14: Sessions use the document sheet's People / Link composition.
        const peopleTab = 'session-access-editor:collaboration:session-access-tab:people';
        expect(screen.findByTestId(peopleTab)).not.toBeNull();
        expect(screen.findByTestId('session-access-editor:collaboration:session-access-pane:link')).toBeNull();
        expect(screen.findByTestId('session-public-link-card')).toBeNull();
        await screen.pressByTestIdAsync('session-access-editor:collaboration:session-access-public-link');
        await vi.waitFor(() => expect(screen.findByTestId('session-public-link-card')).not.toBeNull());
        await vi.waitFor(() => expect(screen.findByTestId('session-public-link-options')).not.toBeNull());
        await act(async () => { screen.findByTestId('session-public-link-network-off')!.props.onValueChange(true); });
        await screen.pressByTestIdAsync(peopleTab);
        await screen.pressByTestIdAsync('session-access-editor:collaboration:session-access-public-link');
        expect(screen.findByTestId('session-public-link-options')).not.toBeNull();
        expect(screen.findByTestId('session-public-link-network-off')?.props.value).toBe(true);
        expect(snapshotRequests(profile.id).every((request) => request.accountId === credentials.accountId)).toBe(true);
        // Publication is read from the bound inactive Home with that Home's own
        // credential, never from whichever Home happens to be active.
        const publicationRequests = transport.requests.filter((request) => request.path.endsWith('/public-share'));
        expect(publicationRequests).not.toHaveLength(0);
        for (const request of publicationRequests) {
            expect(request.path).toBe('/v1/sessions/same-id/public-share');
            expect(request.origin).toBe('https://collaboration-inactive.example.test');
            expect(request.authorization).toContain(credentialTokenFor(credentials.accountId));
        }
        expect(transport.requests.some((request) => request.origin === 'https://collaboration-active-other.example.test')).toBe(false);
        expect(storage.getState().sessions['same-id']).toBe(activeSession);
        expect(storage.getState().sessionListRowsByServerId[profile.id]).toBe(rows);
        expect(storage.getState().sessionListIndexByServerId[profile.id]).toBe(index);
        expect(active.id).not.toBe(profile.id);
    });

    it('composes publication as an independently failing sibling of the one flexing access body', async () => {
        const active = await upsertServerProfile({ name: 'Collaboration active Home', serverUrl: 'https://collaboration-active.example.test' });
        credentials.serverId = active.id;
        // Named access plus publication with Conversations off: Public link is
        // still its own sibling inside the Share panel.
        await publishFeatures(active.id, ['sharing.session', 'sharing.public'], ['sessions.conversations']);
        storage.setState((state) => ({
            profileScope: { serverId: active.id, accountId: credentials.accountId },
            sessions: {
                ...state.sessions,
                'same-id': {
                    id: 'same-id', metadata: null, currentStorageState: 'hosted', transcriptShareable: true,
                    access: { capabilities: { managePublicLink: true } },
                } as unknown as Session,
            },
        }));
        serveSession(active.id);
        transport.publicationReachable = false;

        const pane = await renderScreen(
            <AppPaneProvider>
                <SessionCollaborationSurface target={{ serverId: active.id, sessionId: 'same-id' }} />
            </AppPaneProvider>,
        );
        await vi.waitFor(() => expect(pane.findByTestId('session-collaboration-access-card')).not.toBeNull());
        await pane.pressByTestIdAsync('session-collaboration-access-card');
        const screen = await renderPresentedSessionShare();
        // One access editor, mounted as the panel's only vertical scroll owner.
        await vi.waitFor(() => expect(screen.findByTestId('session-access-editor:collaboration')).not.toBeNull());
        // Publication is a sibling section with its own failure boundary: an
        // unreachable publication read shows a section-local retry and leaves the
        // access body rendered.
        await vi.waitFor(() => expect(screen.findByTestId('session-access-editor:collaboration:session-access-public-link')).not.toBeNull());
        await screen.pressByTestIdAsync('session-access-editor:collaboration:session-access-public-link');
        await vi.waitFor(() => expect(screen.findByTestId('session-public-link-retry')).not.toBeNull());
        expect(screen.findByTestId('session-access-editor:collaboration')).not.toBeNull();
        expect(pane.findByTestId('session-access-editor:collaboration')).toBeNull();
    });

    it.each(['Retry', 'reconnect'] as const)('says one outage once in Share and recovers the whole sheet on %s', async (recovery) => {
        const profile = await upsertServerProfile({ name: 'Share outage Home', serverUrl: `https://share-outage-${recovery.toLowerCase()}.example.test` });
        credentials.serverId = profile.id;
        await publishFeatures(profile.id, ['sharing.session'], ['sharing.public', 'sessions.conversations']);
        serveSession(profile.id);
        const home = homeFor(profile.id);
        home.snapshotResponse = home.accessResponse = () => { throw new Error('offline'); };
        publishSessionCollaborationIntent({ serverId: profile.id, sessionId: 'same-id' }, 'access');
        await renderScreen(<AppPaneProvider>
            <SessionCollaborationSurface target={{ serverId: profile.id, sessionId: 'same-id' }} />
        </AppPaneProvider>);
        const screen = await renderPresentedSessionShare();
        const accessRetry = 'session-access-editor:collaboration:list:session-access:option:issue';
        await vi.waitFor(() => expect(screen.findByTestId(accessRetry)).not.toBeNull());
        await vi.waitFor(() => expect(screen.findByTestId('session-external-sharing-loading')).toBeNull());
        expect(screen.findByTestId('session-external-sharing-retry')).toBeNull();

        home.snapshotResponse = home.accessResponse = undefined;
        const before = snapshotRequests(profile.id).length;
        if (recovery === 'Retry') await screen.pressByTestIdAsync(accessRetry);
        else await act(async () => { publishHomeAccountChange(profile.id, undefined, { source: 'connected', changesCatchUp: true }); });
        await vi.waitFor(() => expect(screen.findByTestId(accessRetry)).toBeNull());
        expect(snapshotRequests(profile.id).length).toBeGreaterThan(before);
        await vi.waitFor(() => expect(screen.findByTestId('session-external-sharing-loading')).toBeNull());
        expect(screen.findByTestId('session-external-sharing-retry')).toBeNull();
    });

    it('names Share from the exact Home snapshot while another Home has the same Session id', async () => {
        const active = await upsertServerProfile({ name: 'Active Home', serverUrl: 'https://share-title-active.example.test' });
        const home = await upsertServerProfile({ name: 'Session Home', serverUrl: 'https://share-title-exact.example.test' });
        credentials.serverId = home.id;
        await publishFeatures(home.id, ['sharing.session', 'sharing.public'], ['sessions.conversations']);
        storage.setState({ profileScope: { serverId: active.id, accountId: credentials.accountId },
            sessions: { 'same-id': createSessionFixture({ id: 'same-id', serverId: active.id,
                metadata: { name: 'Wrong active title', path: '/wrong', host: 'active' } }) } });
        homeFor(home.id).sessions.set('same-id', createCollaborationSessionRecord('same-id', {
            metadata: JSON.stringify({ v: 1, summary: { text: 'Release notes', updatedAt: 2 } }),
        }));
        publishSessionCollaborationIntent({ serverId: home.id, sessionId: 'same-id' }, 'access');
        const pane = await renderScreen(<AppPaneProvider>
            <SessionCollaborationSurface target={{ serverId: home.id, sessionId: 'same-id' }} />
        </AppPaneProvider>);
        let title: React.ReactNode;
        const sheet = await renderPresentedSessionShare(undefined, (chrome) => {
            title = chrome?.kind === 'card' ? chrome.title : undefined;
        });
        await vi.waitFor(() => expect(title).toBe(t('shareSheet.documents.shareTitle', { name: 'Release notes' })));
        expect(readPresentedSessionShare()?.chrome?.subtitle).toBe(t('session.sharing.session'));
        await sheet.unmount();
        await pane.unmount();
    });

    it('names Share from the Session list row while the Session is still being read', async () => {
        const home = await upsertServerProfile({ name: 'Slow Home', serverUrl: 'https://share-title-loading.example.test' });
        credentials.serverId = home.id;
        await publishFeatures(home.id, ['sharing.session'], ['sharing.public', 'sessions.conversations']);
        const row = createSessionFixture({ id: 'same-id', serverId: home.id, metadata: { name: 'Release notes', path: '/work', host: 'home' } });
        storage.setState((state) => ({
            sessionListRowsByServerId: { ...state.sessionListRowsByServerId,
                [home.id]: { 'same-id': row } as unknown as Record<string, SessionListRenderableSession> },
        }));
        homeFor(home.id).snapshotResponse = () => new Promise<never>(() => {});
        publishSessionCollaborationIntent({ serverId: home.id, sessionId: 'same-id' }, 'access');
        const pane = await renderScreen(<AppPaneProvider>
            <SessionCollaborationSurface target={{ serverId: home.id, sessionId: 'same-id' }} />
        </AppPaneProvider>);
        const titles: React.ReactNode[] = [];
        const sheet = await renderPresentedSessionShare(undefined, (chrome) => {
            if (chrome?.kind === 'card' && chrome.title !== undefined) titles.push(chrome.title);
        });
        const expected = t('shareSheet.documents.shareTitle', { name: 'Release notes' });
        await vi.waitFor(() => expect(titles.length).toBeGreaterThan(0));
        expect(new Set([readPresentedSessionShare()?.chrome?.title, ...titles])).toEqual(new Set([expected]));
        await sheet.unmount();
        await pane.unmount();
    });

    it('keeps the transcript title in Share when the exact Home snapshot has no stored title', async () => {
        const home = await upsertServerProfile({ name: 'Named Session Home', serverUrl: 'https://share-title-transcript.example.test' });
        credentials.serverId = home.id;
        await publishCollaboration(home.id);
        const directory = { v: 1, kind: 'managed' } as const;
        const metadata = { v: 1, path: '/managed', host: 'home', sessionDirectoryV1: directory };
        const row = buildSessionListRenderableFromSession(
            createSessionFixture({ id: 'same-id', serverId: home.id, metadata }),
            undefined,
            [{ kind: 'user-text', id: 'first', localId: null, createdAt: 1, text: 'Release notes' }],
        );
        storage.setState((state) => ({
            sessionListRowsByServerId: { ...state.sessionListRowsByServerId, [home.id]: { 'same-id': row } },
        }));
        const record = serveSession(home.id, { managePublicLink: false });
        const hydration = createDeferred<void>();
        homeFor(home.id).snapshotResponse = async () => {
            await hydration.promise;
            return Response.json({ session: { ...record, metadata: JSON.stringify(metadata), ownerMetadata: { t: 'plain', v: metadata } } });
        };
        publishSessionCollaborationIntent({ serverId: home.id, sessionId: 'same-id' }, 'publicLink');
        const pane = await renderScreen(<AppPaneProvider>
            <SessionCollaborationSurface target={{ serverId: home.id, sessionId: 'same-id' }} />
        </AppPaneProvider>);
        let title: React.ReactNode;
        const sheet = await renderPresentedSessionShare(undefined, (chrome) => {
            title = chrome?.kind === 'card' ? chrome.title : undefined;
        });
        const expected = t('shareSheet.documents.shareTitle', { name: 'Release notes' });
        try {
            await vi.waitFor(() => expect(snapshotRequests(home.id).length).toBeGreaterThan(0));
            expect(title).toBe(expected);
            expect(sheet.findByTestId('session-collaboration-public-link-anchor')).toBeNull();
            await act(async () => { hydration.resolve(); });
            await vi.waitFor(() => expect(sheet.findByTestId('session-collaboration-public-link-anchor')).not.toBeNull());
            expect(title).toBe(expected);
        } finally {
            hydration.resolve();
            await sheet.unmount();
            await pane.unmount();
        }
    });

    it('opens conversations-first: the present line, one Responsible row, the conversations, and the access card at the foot', async () => {
        const active = await upsertServerProfile({ name: 'Conversations first Home', serverUrl: 'https://collaboration-conversations-first.example.test' });
        credentials.serverId = active.id;
        await publishCollaboration(active.id);
        const session = createSessionFixture({
            id: 'same-id', serverId: active.id, currentStorageState: 'hosted', transcriptShareable: true,
            responsibleAccountId: null, responsibleAccount: null,
            access: { ...createSessionAccessFixture('owner', { managePublicLink: false, assignResponsibility: true }),
                audienceContext: { kind: 'team', teamId: 'team-payments' } },
        });
        storage.setState((state) => ({
            profileScope: { serverId: active.id, accountId: credentials.accountId },
            sessions: { ...state.sessions, 'same-id': session },
            sessionListRowsByServerId: {
                ...state.sessionListRowsByServerId,
                [active.id]: { 'same-id': session } as unknown as Record<string, SessionListRenderableSession>,
            },
        }));
        const record = serveSession(active.id, { managePublicLink: false });
        homeFor(active.id).sessions.set(record.id, { ...record,
            effectiveAccess: { ...record.effectiveAccess, audienceContext: { kind: 'team', teamId: 'team-payments' } } });

        const screen = await renderScreen(
            <AppPaneProvider>
                <SessionCollaborationSurface target={{ serverId: active.id, sessionId: 'same-id' }} />
            </AppPaneProvider>,
        );
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-activity-list')).not.toBeNull());
        await vi.waitFor(() => expect(screen.findByTestId('session-conversations-empty'), JSON.stringify({
            text: screen.getTextContent(), requests: network.requests.map(({ path, accountId }) => ({ path, accountId })),
        })).not.toBeNull());
        expect(screen.findByTestId('session-presence-section')).not.toBeNull();
        // One message per state (UI-15): the foot card says it isn't shared and opens Share; no second
        // sharing pitch in the conversations or under the presence line.
        expect(screen.findByTestId('session-collaboration-invite')).toBeNull();
        await vi.waitFor(() => expect(screen.findByTestId('session-responsibility-row')).not.toBeNull());
        // User ruling 2026-09-29: who has access and Responsible are ONE block at the pane's foot;
        // the top holds only the present line and the conversations.
        const foot = screen.findByTestId('session-collaboration-foot');
        expect(foot?.findAll((node) => node.props.testID === 'session-collaboration-access-card').length).toBeGreaterThan(0);
        expect(foot?.findAll((node) => node.props.testID === 'session-responsibility-row').length).toBeGreaterThan(0);
        // Share says who it is shared with, from what the Session list already knows.
        const teamScope = { serverId: active.id, accountId: credentials.accountId };
        await act(async () => applyTeamProjection({ scope: teamScope, address: { serverId: active.id, teamId: 'team-payments' },
            team: teamSummaryFixture({ id: 'team-payments', name: 'Payments' }), observedAt: 1 }));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Shared with Payments'));
        const column = screen.findByTestId('session-collaboration-main-column');
        const order = column?.findAll((node) => typeof node.props.testID === 'string'
            && ['session-presence-section', 'session-discussion-activity-list', 'session-collaboration-foot'].includes(node.props.testID as string)
            && typeof node.type === 'string').map((node) => node.props.testID);
        expect([...new Set(order)]).toEqual(['session-presence-section', 'session-discussion-activity-list', 'session-collaboration-foot']);
        // Access is set up once and conversations are used all day: no mode switch between them.
        expect(screen.findByTestId('session-collaboration-modes')).toBeNull();
        expect(screen.findByTestId('session-collaboration-mode:access')).toBeNull();
        // The access editor is not built until the card is pressed.
        expect(screen.findByTestId('session-access-editor:collaboration')).toBeNull();
        // A Team names the audience, so People reads no list of people; details are read only after Share opens.
        expect(transport.requests.filter(request => request.path === '/v2/sessions/access-grants/list')).toHaveLength(0);
        expect(transport.requests.filter(request => request.path.endsWith('/data-key/envelopes')
            || request.path === '/v1/teams/list'
            || request.path === '/v2/sessions/access-candidates/inspect')).toHaveLength(0);
    });

    it.each([
        { people: ['Sam'], says: 'Shared with Sam' },
        { people: ['Sam', 'Kim', 'Lou'], says: 'Shared with Sam +2' },
        { people: [], says: null },
    ])('says on Share which people a Session without a Team is shared with, from one read ($people)', async ({ people, says }) => {
        const active = await upsertServerProfile({ name: 'Shared people Home', serverUrl: `https://shared-people-${people.length}.example.test` });
        credentials.serverId = active.id;
        await publishFeatures(active.id, ['sharing.session'], ['sharing.public', 'sessions.conversations']);
        storage.setState({ profileScope: { serverId: active.id, accountId: credentials.accountId } });
        const record = serveSession(active.id);
        homeFor(active.id).sessions.set(record.id, { ...record, seq: 500 });
        homeFor(active.id).accessResponse = () => Response.json(SessionAccessGrantsListResponseV1Schema.parse({ visibility: 'complete',
            owner: { kind: 'account', accountId: credentials.accountId, firstName: 'Alex', lastName: null, username: 'alex', avatarUrl: null },
            effectiveAccess: record.effectiveAccess, primaryTeamId: null,
            grants: people.map((name) => ({
                grant: { subject: { kind: 'account', accountId: `account-${name}` }, accessLevel: 'edit', canApprovePermissions: false },
                principal: { kind: 'account', accountId: `account-${name}`, firstName: name, lastName: null, username: name.toLowerCase(), avatarUrl: null },
                allowedTransitions: { accessLevels: ['view', 'edit'], canChangePermissionDelegation: true, canRemove: true },
            })) }));
        const listReads = () => transport.requests.filter(request => request.path === '/v2/sessions/access-grants/list');

        const screen = await renderScreen(<AppPaneProvider>
            <SessionCollaborationSurface target={{ serverId: active.id, sessionId: 'same-id' }} />
        </AppPaneProvider>);
        await vi.waitFor(() => expect(listReads()).toHaveLength(1));
        if (says) await vi.waitFor(() => expect(screen.getTextContent()).toContain(says));
        else expect(screen.getTextContent()).not.toContain('Shared with');
        expect(listReads()).toHaveLength(1);
        expect(transport.requests.filter(request => request.path === '/v1/sessions/same-id/turns')).toEqual([]);
        await screen.unmount();
    });

    it('lands a Responsible focus request on the Responsible row in the foot block', async () => {
        const active = await upsertServerProfile({ name: 'Responsible focus Home', serverUrl: 'https://collaboration-responsible-focus.example.test' });
        credentials.serverId = active.id;
        await publishCollaboration(active.id);
        const session = {
            id: 'same-id', metadata: null, currentStorageState: 'hosted', transcriptShareable: true,
            responsibleAccountId: null, responsibleAccount: null,
            access: { capabilities: { managePublicLink: false, assignResponsibility: true } },
        } as unknown as Session;
        storage.setState((state) => ({
            profileScope: { serverId: active.id, accountId: credentials.accountId },
            sessions: { ...state.sessions, 'same-id': session },
            sessionListRowsByServerId: {
                ...state.sessionListRowsByServerId,
                [active.id]: { 'same-id': session } as unknown as Record<string, SessionListRenderableSession>,
            },
        }));
        serveSession(active.id, { managePublicLink: false });
        const focused = vi.fn();
        const screen = await renderScreen(
            <AppPaneProvider>
                <SessionCollaborationSurface target={{ serverId: active.id, sessionId: 'same-id' }} />
            </AppPaneProvider>,
            {
                createNodeMock: (element) => {
                    const testID = (element as { props?: { testID?: string } }).props?.testID;
                    return { focus: () => focused(testID) };
                },
            },
        );
        await vi.waitFor(() => expect(screen.findByTestId('session-responsibility-row')).not.toBeNull());
        await act(async () => {
            publishSessionCollaborationIntent({ serverId: active.id, sessionId: 'same-id' }, 'responsible');
        });
        await vi.waitFor(() => expect(focused).toHaveBeenCalledWith('session-collaboration-responsible-anchor'));
        const foot = screen.findByTestId('session-collaboration-foot');
        expect(foot?.findAll((node) => node.props.testID === 'session-collaboration-responsible-anchor').length).toBeGreaterThan(0);
    });

    it('pushes the compact Responsibility step in place of the retained Collaboration body', async () => {
        const active = await upsertServerProfile({ name: 'Responsibility step Home', serverUrl: 'https://collaboration-responsibility-step.example.test' });
        credentials.serverId = active.id;
        await publishCollaboration(active.id);
        const responsibilitySession = {
            id: 'same-id', metadata: null, currentStorageState: 'hosted', transcriptShareable: true,
            // `null` is an authoritative "nobody", so responsibility is
            // projected and this viewer may change it.
            responsibleAccountId: null,
            responsibleAccount: null,
            access: { capabilities: { managePublicLink: true, assignResponsibility: true } },
        } as unknown as Session;
        storage.setState((state) => ({
            profileScope: { serverId: active.id, accountId: credentials.accountId },
            sessions: { ...state.sessions, 'same-id': responsibilitySession },
            // Responsibility's canonical reader is the exact Home's Session list
            // row, not the unscoped Session record, so the mounted controller
            // only leaves `loading` once that row exists for this Home.
            sessionListRowsByServerId: {
                ...state.sessionListRowsByServerId,
                [active.id]: { 'same-id': responsibilitySession } as unknown as Record<string, SessionListRenderableSession>,
            },
        }));
        serveSession(active.id);

        const screen = await renderScreen(
            <AppPaneProvider>
                <SessionCollaborationSurface target={{ serverId: active.id, sessionId: 'same-id' }} />
            </AppPaneProvider>,
        );
        // This file mounts an iOS phone, so the compact host is the live one.
        await vi.waitFor(() => expect(screen.findByTestId('session-responsibility-row')).not.toBeNull());
        expect(screen.findByTestId('session-collaboration-main-panel')?.props.pointerEvents).toBe('auto');

        await screen.pressByTestIdAsync('session-responsibility-row');
        await vi.waitFor(() => expect(screen.findByTestId('session-responsibility-step')).not.toBeNull());

        // The transition belongs to the surface, not to an overlay above it:
        // Collaboration's own body stops being interactive and is hidden from
        // assistive technology while the step occupies the surface. A modal card
        // containing the same list would have left this panel active, which is
        // why asserting the step's descendants alone cannot prove a pushed step.
        const duringStep = screen.findByTestId('session-collaboration-main-panel');
        expect(duringStep?.props.pointerEvents).toBe('none');
        expect(duringStep?.props.importantForAccessibility).toBe('no-hide-descendants');
        expect(duringStep?.props.accessibilityElementsHidden).toBe(true);
        // Retained rather than unmounted, so the conversations' scroll and focus
        // survive the round trip instead of reloading behind the step.
        expect(screen.findByTestId('session-discussion-activity-list')).not.toBeNull();

        await screen.pressByTestIdAsync('session-responsibility-step-back');

        await vi.waitFor(() => expect(screen.findByTestId('session-responsibility-step')).toBeNull());
        const afterBack = screen.findByTestId('session-collaboration-main-panel');
        expect(afterBack?.props.pointerEvents).toBe('auto');
        expect(afterBack?.props.accessibilityElementsHidden).toBe(false);
        expect(screen.findByTestId('session-responsibility-row')).not.toBeNull();
    });

    it('keeps publication reachable on a Home that publishes links but does not support named access', async () => {
        const active = await upsertServerProfile({ name: 'Publication only Home', serverUrl: 'https://collaboration-publication-only.example.test' });
        credentials.serverId = active.id;
        // `sharing.public` has no catalog dependency on `sharing.session`, so this
        // Home is reachable. The destination must stay admitted: publication has
        // no other entry point, and the named-access body states why it is absent
        // instead of rendering an editor that cannot work.
        await publishFeatures(active.id, ['sharing.public'], ['sharing.session', 'sessions.conversations']);
        storage.setState((state) => ({
            profileScope: { serverId: active.id, accountId: credentials.accountId },
            sessions: {
                ...state.sessions,
                'same-id': {
                    id: 'same-id', metadata: null, currentStorageState: 'hosted', transcriptShareable: true,
                    access: { capabilities: { managePublicLink: true } },
                } as unknown as Session,
            },
        }));
        serveSession(active.id);

        const pane = await renderScreen(
            <AppPaneProvider>
                <SessionCollaborationSurface target={{ serverId: active.id, sessionId: 'same-id' }} />
            </AppPaneProvider>,
        );
        await vi.waitFor(() => expect(pane.findByTestId('session-collaboration-access-card')).not.toBeNull());
        await pane.pressByTestIdAsync('session-collaboration-access-card');
        const screen = await renderPresentedSessionShare();
        await vi.waitFor(() => expect(screen.findByTestId('session-collaboration-sharing-off')).not.toBeNull());
        await vi.waitFor(() => expect(screen.findByTestId('session-public-link-card')).not.toBeNull());
        expect(screen.findByTestId('session-access-editor:collaboration')).toBeNull();
    });

    it('drops a visited Conversations body once the exact Home withdraws that feature', async () => {
        const active = await upsertServerProfile({ name: 'Conversations withdrawn Home', serverUrl: 'https://collaboration-conversations-withdrawn.example.test' });
        credentials.serverId = active.id;
        await publishCollaboration(active.id);
        storage.setState((state) => ({
            profileScope: { serverId: active.id, accountId: credentials.accountId },
            sessions: {
                ...state.sessions,
                'same-id': {
                    id: 'same-id', metadata: null, currentStorageState: 'hosted', transcriptShareable: true,
                    access: { capabilities: { managePublicLink: false } },
                } as unknown as Session,
            },
        }));
        serveSession(active.id, { managePublicLink: false });

        const screen = await renderScreen(
            <AppPaneProvider>
                <SessionCollaborationSurface target={{ serverId: active.id, sessionId: 'same-id' }} />
            </AppPaneProvider>,
        );
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-activity-list')).not.toBeNull());

        // The Home stops advertising the dependent feature while this surface
        // stays mounted. An unsupported body must fail closed rather than stay
        // mounted, subscribed and reachable to assistive technology.
        await act(async () => {
            await publishFeatures(
                active.id,
                ['sharing.session', 'sharing.public'],
                ['sessions.conversations'],
            );
        });

        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-activity-list')).toBeNull());
        expect(screen.findByTestId('session-collaboration-modes')).toBeNull();
        expect(screen.findByTestId('session-collaboration-access-card')).not.toBeNull();
    });

    // Opus container ruling: Share is the shared anchored/phone-sheet modal; People stays collaboration.
    it.each(['People row', 'Access intent'] as const)('opens the canonical Share sheet from %s while leaving collaboration in its pane', async (entry) => {
        const active = await upsertServerProfile({ name: 'Collaboration modes Home', serverUrl: 'https://collaboration-modes.example.test' });
        credentials.serverId = active.id;
        await publishCollaboration(active.id);
        storage.setState((state) => ({
            profileScope: { serverId: active.id, accountId: credentials.accountId },
            sessions: {
                ...state.sessions,
                'same-id': {
                    id: 'same-id', metadata: null, currentStorageState: 'hosted', transcriptShareable: true,
                    access: { capabilities: { managePublicLink: false } },
                } as unknown as Session,
            },
        }));
        serveSession(active.id, { managePublicLink: false });
        if (entry === 'Access intent') publishSessionCollaborationIntent({ serverId: active.id, sessionId: 'same-id' }, 'access');

        const screen = await renderScreen(
            <AppPaneProvider>
                <SessionCollaborationSurface target={{ serverId: active.id, sessionId: 'same-id' }} />
            </AppPaneProvider>,
        );
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-activity-list')).not.toBeNull());
        if (entry === 'People row') await screen.pressByTestIdAsync('session-collaboration-access-card');
        type ShareModal = Readonly<{
            component: React.ComponentType<CustomModalInjectedProps>;
            props: Record<string, unknown>;
            chrome?: { testID?: string; title?: string; subtitle?: React.ReactNode; phonePresentation?: string; anchor?: unknown };
        }>;
        const readShare = () => publicationModal.show.mock.calls.map(([config]) => config as ShareModal)
            .filter(config => config.chrome?.testID === 'session-share-modal').at(-1);
        expect(readShare()).toBeDefined();
        const config = readShare()!;
        expect(config.chrome).toMatchObject({ phonePresentation: 'sheet', title: expect.any(String) });
        expect(config.chrome?.subtitle).toBeTruthy();
        if (entry === 'People row') expect(config.chrome?.anchor).toBeDefined();
        // The modal owns the editor. People never mounts a second embedded copy or morph container.
        expect(screen.findByTestId('session-access-editor:collaboration')).toBeNull();
        expect(screen.findByTestId('session-collaboration-share-panel')).toBeNull();
        expect(screen.findByTestId('session-presence-section')).not.toBeNull();
        const { component: Share, props } = config;
        const close = vi.fn();
        const sheet = await renderScreen(<AppPaneProvider><ModalChromeHost>
            {setChrome => <Share {...props} onClose={close} setChrome={setChrome} />}
        </ModalChromeHost></AppPaneProvider>);
        await vi.waitFor(() => expect(sheet.findByTestId('session-access-editor:collaboration:session-access-search')).not.toBeNull());
        expect(sheet.findByTestId('session-collaboration-share-collapse')).toBeNull();
        await sheet.pressByTestIdAsync('session-access-editor:collaboration:session-access-done');
        expect(close).toHaveBeenCalled();
        await sheet.unmount();
        publicationModal.show.mockClear();
        await screen.pressByTestIdAsync('session-collaboration-access-card');
        expect(readShare()).toBeDefined();
        expect(screen.findByTestId('session-discussion-activity-list')).not.toBeNull();
    });

    it('focuses the initially requested public link after delayed session hydration mounts its anchor', async () => {
        const active = await upsertServerProfile({ name: 'Delayed focus Home', serverUrl: 'https://collaboration-delayed-focus.example.test' });
        credentials.serverId = active.id;
        await publishCollaboration(active.id);
        const session = {
            id: 'same-id', metadata: null, currentStorageState: 'hosted', transcriptShareable: true,
            access: { capabilities: { managePublicLink: false } },
        } as unknown as Session;
        storage.setState((state) => ({
            profileScope: { serverId: active.id, accountId: credentials.accountId },
            sessions: { ...state.sessions, 'same-id': session },
        }));
        const record = serveSession(active.id, { managePublicLink: false });
        const hydration = createDeferred<void>();
        homeFor(active.id).snapshotResponse = async () => {
            await hydration.promise;
            return Response.json({ session: record });
        };
        publishSessionCollaborationIntent({ serverId: active.id, sessionId: 'same-id' }, 'publicLink');
        const focused = vi.fn();
        const nativeNodes = new Map<string, Readonly<{ id: number }>>();
        nativeFocus.findNodeHandle.mockImplementation((target) => (
            [...nativeNodes.values()].find((node) => node === target)?.id ?? null
        ));
        const pane = await renderScreen(<AppPaneProvider>
            <SessionCollaborationSurface target={{ serverId: active.id, sessionId: 'same-id' }} />
        </AppPaneProvider>);
        const screen = await renderPresentedSessionShare({
                createNodeMock: (element) => {
                    const testID = (element as { props?: { testID?: string } }).props?.testID;
                    const node = { id: nativeNodes.size + 1, focus: () => focused(testID) };
                    if (testID) nativeNodes.set(testID, node);
                    return node;
                },
            });
        await vi.waitFor(() => expect(snapshotRequests(active.id).length).toBeGreaterThan(0));
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
        expect(screen.findByTestId('session-collaboration-public-link-anchor')).toBeNull();
        await act(async () => { hydration.resolve(); });
        await vi.waitFor(() => expect(screen.findByTestId('session-access-editor:collaboration:session-access-tab:people')).not.toBeNull());
        expect(screen.findByTestId('session-access-editor:collaboration:session-access-pane:link')).not.toBeNull();
        await vi.waitFor(() => expect(screen.findByTestId('session-collaboration-public-link-anchor')).not.toBeNull());
        await vi.waitFor(() => expect(focused).toHaveBeenCalledWith('session-collaboration-public-link-anchor'));
        expect(nativeFocus.setAccessibilityFocus).toHaveBeenLastCalledWith(
            nativeNodes.get('session-collaboration-public-link-anchor')?.id,
        );
        await screen.unmount();
        await pane.unmount();
    });

    it('focuses the requested anchor when an already-mounted surface consumes a new intent', async () => {
        const active = await upsertServerProfile({ name: 'Collaboration focus Home', serverUrl: 'https://collaboration-focus.example.test' });
        credentials.serverId = active.id;
        await publishCollaboration(active.id);
        storage.setState((state) => ({
            profileScope: { serverId: active.id, accountId: credentials.accountId },
            sessions: {
                ...state.sessions,
                'same-id': {
                    id: 'same-id', metadata: null, currentStorageState: 'hosted', transcriptShareable: true,
                    access: { capabilities: { managePublicLink: false } },
                } as unknown as Session,
            },
        }));
        serveSession(active.id, { managePublicLink: false });
        const focused = vi.fn();
        const nativeNodes = new Map<string, Readonly<{ id: number }>>();
        nativeFocus.findNodeHandle.mockImplementation((target) => (
            [...nativeNodes.values()].find((node) => node === target)?.id ?? null
        ));

        const screen = await renderScreen(
            <AppPaneProvider>
                <SessionCollaborationSurface target={{ serverId: active.id, sessionId: 'same-id' }} />
            </AppPaneProvider>,
            {
                createNodeMock: (element) => {
                    const testID = (element as { props?: { testID?: string } }).props?.testID;
                    const node = { id: nativeNodes.size + 1, focus: () => focused(testID) };
                    if (testID) nativeNodes.set(testID, node);
                    return node;
                },
            },
        );
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-activity-list')).not.toBeNull());

        await act(async () => {
            publishSessionCollaborationIntent({ serverId: active.id, sessionId: 'same-id' }, 'access');
        });

        const first = await renderPresentedSessionShare();
        await vi.waitFor(() => expect(first.findByTestId('session-access-editor:collaboration:session-access-search')).not.toBeNull());
        await first.unmount();
        publicationModal.show.mockClear();
        await act(async () => {
            publishSessionCollaborationIntent({ serverId: active.id, sessionId: 'same-id' }, 'access');
            publishSessionCollaborationIntent({ serverId: active.id, sessionId: 'same-id' }, 'publicLink');
        });
        const link = await renderPresentedSessionShare({ createNodeMock: element => {
            const testID = (element as { props?: { testID?: string } }).props?.testID;
            const node = { id: nativeNodes.size + 1, focus: () => focused(testID) };
            if (testID) nativeNodes.set(testID, node);
            return node;
        } });
        await vi.waitFor(() => expect(link.findByTestId('session-access-editor:collaboration:session-access-pane:link')).not.toBeNull());
        await vi.waitFor(() => expect(nativeFocus.setAccessibilityFocus).toHaveBeenLastCalledWith(
            nativeNodes.get('session-collaboration-public-link-anchor')?.id,
        ));
        expect(publicationModal.show.mock.calls.filter(([config]) => (config as { chrome?: { testID?: string } }).chrome?.testID === 'session-share-modal')).toHaveLength(1);
        await link.unmount();
        await screen.unmount();
        publicationModal.show.mockClear();
        publishSessionCollaborationIntent({ serverId: active.id, sessionId: 'same-id' }, 'access');
        expect(readPresentedSessionShare()).toBeUndefined();
    });

    it('opens the Following page for "Edit what it follows" and leaves ordinary People navigation closed', async () => {
        const active = await upsertServerProfile({ name: 'Following focus Home', serverUrl: 'https://collaboration-following-focus.example.test' });
        credentials.serverId = active.id;
        await publishFeatures(active.id, ['sharing.session', 'sharing.public', 'sessions.conversations', 'sessions.following']);
        storage.setState((state) => ({
            profileScope: { serverId: active.id, accountId: credentials.accountId },
            sessions: {
                ...state.sessions,
                'same-id': {
                    id: 'same-id', metadata: null, currentStorageState: 'hosted', transcriptShareable: true,
                    access: { capabilities: { managePublicLink: false } },
                } as unknown as Session,
            },
        }));
        serveSession(active.id, { managePublicLink: false });
        const target = { serverId: active.id, sessionId: 'same-id' };
        const element = () => (
            <AppPaneProvider>
                <SessionCollaborationSurface target={target} />
            </AppPaneProvider>
        );

        // Ordinary People navigation: the summary row is there and nothing opens.
        const screen = await renderScreen(element());
        await vi.waitFor(() => expect(screen.findByTestId('session-people-following-summary')).not.toBeNull());
        expect(route.push).not.toHaveBeenCalled();

        // The coordinator's "Edit what it follows" lands with the Following focus: this phone pushes its page once.
        await act(async () => { route.applyParams({ collaborationFocus: 'following' }); });
        await screen.update(element());
        await vi.waitFor(() => expect(route.push).toHaveBeenCalledTimes(1));
        expect(String(route.push.mock.calls[0]?.[0])).toContain('/follow-people');
        expect(String(route.push.mock.calls[0]?.[0])).toContain('direction=following');
        await vi.waitFor(() => expect(route.readParams().collaborationFocus).toBeUndefined());

        // A repeated request on the retained surface opens it again.
        await screen.update(element());
        await act(async () => { route.applyParams({ collaborationFocus: 'following' }); });
        await screen.update(element());
        await vi.waitFor(() => expect(route.push).toHaveBeenCalledTimes(2));
    });

    it('restores the Team directory in Share after hosted Team sign-in and returns to People', async () => {
        const home = await upsertServerProfile({ name: 'Team sign-in Home', serverUrl: 'https://collaboration-team-signin.example.test' });
        credentials.serverId = home.id;
        await publishCollaboration(home.id);
        storage.setState({ profileScope: { serverId: home.id, accountId: credentials.accountId } });
        serveSession(home.id, { manageAccess: true, managePublicLink: false });

        // Begin at the successful OAuth return. The released sharing route
        // must carry the directory intent into the hosted Session's own params.
        const returnTo = `/session/same-id/sharing?${new URLSearchParams({ serverId: home.id, shareDirectory: 'team' })}`;
        const signInResult = resolveTeamSignInDestination({ teamId: 'team-willow', serverId: home.id, returnTo });
        const url = new URL(signInResult, 'https://app.test');
        route.pathname = url.pathname;
        route.resetParams();
        route.params = { id: 'same-id', ...Object.fromEntries(url.searchParams) };
        const compatibility = await renderScreen(<SessionSharingCompatibilityRoute />);
        try {
            await vi.waitFor(() => expect(route.replace).toHaveBeenCalledTimes(1), { timeout: 5000 });
        } finally {
            await compatibility.unmount();
        }
        const destination = new URL(String(route.replace.mock.lastCall?.[0]), url);
        const params = { id: 'same-id', ...Object.fromEntries(destination.searchParams) };
        expect(destination.searchParams.get('serverId')).toBe(home.id);
        expect(destination.searchParams.get('shareDirectory')).toBe('team');
        route.pathname = destination.pathname;
        // Root modal and the Session are siblings, as in AppPaneModalProvider.
        route.params = { id: 'same-id', serverId: home.id };
        const setParams = vi.fn();
        const pane = await renderScreen(<AppPaneProvider>
            <DestinationInstanceContext.Provider value={{
                tabId: 'session-share-return', ref: { kind: 'session', params }, pathname: destination.pathname,
                focused: true, visible: true, isFocused: () => true,
                navigation: { push: route.push, replace: route.replace, back: () => {}, setParams },
            }}>
                <SessionCollaborationSurface target={{ serverId: home.id, sessionId: 'same-id' }} />
            </DestinationInstanceContext.Provider>
        </AppPaneProvider>);
        try {
            const sheet = await renderPresentedSessionShare();
            try {
                await vi.waitFor(() => expect(sheet.findByTestId('session-access-editor:collaboration')).not.toBeNull(), { timeout: 5000 });
                const back = 'session-access-editor:collaboration:list:header:leading:back-chip';
                expect(sheet.findByTestId(back), 'successful Team sign-in reopens the Team directory').not.toBeNull();
                expect(setParams).toHaveBeenCalledWith({ collaborationFocus: undefined, shareDirectory: undefined });
                await sheet.pressByTestIdAsync(back);
                expect(sheet.findByTestId(back)).toBeNull();
                expect(sheet.findByTestId('session-access-editor:collaboration:session-access-invite')).not.toBeNull();
            } finally {
                await sheet.unmount();
            }
        } finally {
            await pane.unmount();
        }
    });

    it('consumes the Access focus query once so a later visit does not force Share open again', async () => {
        const active = await upsertServerProfile({ name: 'Collaboration query Home', serverUrl: 'https://collaboration-query.example.test' });
        credentials.serverId = active.id;
        await publishCollaboration(active.id);
        storage.setState((state) => ({
            profileScope: { serverId: active.id, accountId: credentials.accountId },
            sessions: {
                ...state.sessions,
                'same-id': {
                    id: 'same-id', metadata: null, currentStorageState: 'hosted', transcriptShareable: true,
                    access: { capabilities: { managePublicLink: false } },
                } as unknown as Session,
            },
        }));
        serveSession(active.id, { managePublicLink: false });
        // A released Access deep link: the one-shot intent travels as a query key
        // beside the Session's own exact-Home route state.
        route.params = { serverId: active.id, collaborationFocus: 'access' };

        const target = { serverId: active.id, sessionId: 'same-id' };
        const screen = await renderScreen(
            <AppPaneProvider>
                <SessionCollaborationSurface target={target} />
            </AppPaneProvider>,
        );
        const sheet = await renderPresentedSessionShare();

        // Applied once, then consumed at the navigation owner: only this key is
        // rewritten, the Session's own route scope survives, and nothing navigates.
        await vi.waitFor(() => expect(route.setParams).toHaveBeenCalledWith({ collaborationFocus: undefined }));
        expect(route.readParams()).toMatchObject({ serverId: active.id });
        expect(route.readParams().collaborationFocus).toBeUndefined();
        expect(route.replace).not.toHaveBeenCalled();
        expect(route.push).not.toHaveBeenCalled();

        await sheet.pressByTestIdAsync('session-access-editor:collaboration:session-access-done');
        await sheet.unmount();
        publicationModal.show.mockClear();

        // Leaving and returning to the same Session must not force Share open again.
        await screen.unmount();
        const revisited = await renderScreen(
            <AppPaneProvider>
                <SessionCollaborationSurface target={target} />
            </AppPaneProvider>,
        );
        await vi.waitFor(() => expect(revisited.findByTestId('session-collaboration-access-card')).not.toBeNull());
        expect(revisited.findByTestId('session-collaboration-share-panel')).toBeNull();
        expect(readPresentedSessionShare()).toBeUndefined();
    });

    it('handles the same route focus again after the canonical intent was absent without remounting', async () => {
        const active = await upsertServerProfile({ name: 'Collaboration repeated query Home', serverUrl: 'https://collaboration-repeated-query.example.test' });
        credentials.serverId = active.id;
        await publishCollaboration(active.id);
        storage.setState((state) => ({
            profileScope: { serverId: active.id, accountId: credentials.accountId },
            sessions: {
                ...state.sessions,
                'same-id': {
                    id: 'same-id', metadata: null, currentStorageState: 'hosted', transcriptShareable: true,
                    access: { capabilities: { managePublicLink: false } },
                } as unknown as Session,
            },
        }));
        serveSession(active.id, { managePublicLink: false });
        route.params = { serverId: active.id, collaborationFocus: 'access' };
        const target = { serverId: active.id, sessionId: 'same-id' };
        const focused = vi.fn();

        // Rendered fresh on every pass: React bails out of a subtree whose
        // element is referentially identical, so reusing one cached element
        // would leave the surface on its previous route read and this test
        // could never observe a second query arriving at all.
        const element = () => (
            <AppPaneProvider>
                <SessionCollaborationSurface target={target} />
            </AppPaneProvider>
        );
        const screen = await renderScreen(element(), {
            createNodeMock: (node) => {
                const testID = (node as { props?: { testID?: string } }).props?.testID;
                return { focus: () => focused(testID) };
            },
        });
        expect(readPresentedSessionShare()).toBeDefined();
        await vi.waitFor(() => expect(route.readParams().collaborationFocus).toBeUndefined());

        const first = await renderPresentedSessionShare();
        await first.pressByTestIdAsync('session-access-editor:collaboration:session-access-done');
        await first.unmount();
        publicationModal.show.mockClear();

        // The route mailbox observed the consumed/absent state before a later
        // caller issued the same exact request again on this retained surface.
        await screen.update(element());
        focused.mockClear();
        await act(async () => { route.applyParams({ collaborationFocus: 'access' }); });
        await screen.update(element());

        expect(readPresentedSessionShare()).toBeDefined();
        const reopened = await renderPresentedSessionShare();
        await vi.waitFor(() => expect(reopened.findByTestId('session-access-editor:collaboration:session-access-search')).not.toBeNull());
        await reopened.unmount();
        await vi.waitFor(() => expect(route.readParams().collaborationFocus).toBeUndefined());
    });

    it('refreshes the retained Access presentation when the exact Home reports the Session changed', async () => {
        const other = await upsertServerProfile({ name: 'Collaboration other Home', serverUrl: 'https://collaboration-refresh-other.example.test' });
        const profile = await upsertServerProfile({ name: 'Collaboration refresh Home', serverUrl: 'https://collaboration-refresh.example.test' });
        await publishCollaboration(profile.id);
        credentials.serverId = profile.id;
        serveSession(profile.id);
        const rowAt = (updatedAt: number) => ({
            'same-id': createSessionListRenderableSessionFixture({ id: 'same-id', updatedAt, seq: updatedAt, metadataVersion: updatedAt }),
        });
        storage.setState((state) => ({
            sessionListRowsByServerId: { ...state.sessionListRowsByServerId, [profile.id]: rowAt(10) },
        }));
        publishSessionCollaborationIntent({ serverId: profile.id, sessionId: 'same-id' }, 'access');

        const pane = await renderScreen(
            <AppPaneProvider>
                <SessionCollaborationSurface target={{ serverId: profile.id, sessionId: 'same-id' }} />
            </AppPaneProvider>,
        );
        const screen = await renderPresentedSessionShare();
        await vi.waitFor(() => expect(screen.findByTestId('session-access-editor:collaboration')).not.toBeNull());
        await vi.waitFor(() => expect(snapshotRequests(profile.id).length).toBeGreaterThan(0));
        const afterMount = snapshotRequests(profile.id).length;

        // The same raw Session id on a different Home is a different Session.
        await act(async () => {
            storage.setState((state) => ({
                sessionListRowsByServerId: { ...state.sessionListRowsByServerId, [other.id]: rowAt(99) },
            }));
        });
        expect(snapshotRequests(profile.id).length).toBe(afterMount);

        // A completed operation on THIS Home advances its canonical row, and the
        // open panel re-reads without a remount instead of waiting for one.
        await act(async () => {
            storage.setState((state) => ({
                sessionListRowsByServerId: { ...state.sessionListRowsByServerId, [profile.id]: rowAt(20) },
            }));
        });
        await vi.waitFor(() => expect(snapshotRequests(profile.id).length).toBeGreaterThan(afterMount));
        expect(screen.findByTestId('session-access-editor:collaboration')).not.toBeNull();
    });

    it('publishes nothing to the open Share panel when only a message arrives on its Session', async () => {
        const profile = await upsertServerProfile({ name: 'Collaboration message Home', serverUrl: 'https://collaboration-message.example.test' });
        await publishCollaboration(profile.id);
        credentials.serverId = profile.id;
        serveSession(profile.id);
        const base = createSessionListRenderableSessionFixture({ id: 'same-id', updatedAt: 10, seq: 10, metadataVersion: 1 });
        const publishRow = (row: SessionListRenderableSession) => storage.setState((state) => ({
            sessionListRowsByServerId: { ...state.sessionListRowsByServerId, [profile.id]: { 'same-id': row } },
        }));
        publishRow(base);
        publishSessionCollaborationIntent({ serverId: profile.id, sessionId: 'same-id' }, 'access');

        let commits = 0;
        const pane = await renderScreen(<AppPaneProvider>
            <SessionCollaborationSurface target={{ serverId: profile.id, sessionId: 'same-id' }} />
        </AppPaneProvider>);
        const screen = await renderPresentedSessionShare({
            wrapper: ({ children }) => <React.Profiler id="session-share" onRender={() => { commits += 1; }}>
                {children}
            </React.Profiler>,
        });
        await vi.waitFor(() => expect(screen.findByTestId('session-access-editor:collaboration')).not.toBeNull());
        await vi.waitFor(() => expect(snapshotRequests(profile.id).length).toBeGreaterThan(0));
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
        const requestsBefore = snapshotRequests(profile.id).length;
        const commitsBefore = commits;

        // Five transcript arrivals advance only the row's message scalars, exactly
        // as the message projection patch does; no sharing fact changed.
        for (let seq = 11; seq <= 15; seq += 1) {
            await act(async () => { publishRow({ ...base, seq, updatedAt: seq, meaningfulActivityAt: seq }); });
        }
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
        expect({ reads: snapshotRequests(profile.id).length - requestsBefore, commits: commits - commitsBefore })
            .toEqual({ reads: 0, commits: 0 });

        // A sharing fact (the Session's metadata) still refreshes the open panel.
        await act(async () => { publishRow({ ...base, seq: 15, updatedAt: 16, metadataVersion: 2 }); });
        await vi.waitFor(() => expect(snapshotRequests(profile.id).length).toBeGreaterThan(requestsBefore));
        await screen.unmount();
    });

    it('seeds its own search field with the query the compact editor handed over', async () => {
        const active = await upsertServerProfile({ name: 'Collaboration handoff Home', serverUrl: 'https://collaboration-handoff.example.test' });
        credentials.serverId = active.id;
        await publishCollaboration(active.id);
        storage.setState((state) => ({
            profileScope: { serverId: active.id, accountId: credentials.accountId },
            sessions: {
                ...state.sessions,
                'same-id': {
                    id: 'same-id', metadata: null, currentStorageState: 'hosted', transcriptShareable: true,
                    access: { capabilities: { managePublicLink: false } },
                } as unknown as Session,
            },
        }));
        serveSession(active.id, { managePublicLink: false });
        // The anchored composer editor closes and hands its one-shot intent over.
        publishSessionCollaborationIntent({ serverId: active.id, sessionId: 'same-id' }, 'access', 'ada');

        const pane = await renderScreen(
            <AppPaneProvider>
                <SessionCollaborationSurface target={{ serverId: active.id, sessionId: 'same-id' }} />
            </AppPaneProvider>,
        );
        const screen = await renderPresentedSessionShare();
        await vi.waitFor(() => expect(screen.findByTestId('session-access-editor:collaboration')).not.toBeNull());
        // Without the carried query the destination opens on an empty field and
        // the person retypes what they had already typed.
        await vi.waitFor(() => expect(
            screen.findByTestId('session-access-editor:collaboration:session-access-search')?.props.value,
        ).toBe('ada'));

        // The destination stays mounted. A later compact handoff whose field was
        // deliberately emptied must clear it rather than leave the old search.
        await act(async () => {
            publishSessionCollaborationIntent({ serverId: active.id, sessionId: 'same-id' }, 'access', '');
        });
        await screen.unmount();
        const reopened = await renderPresentedSessionShare();
        await vi.waitFor(() => expect(
            reopened.findByTestId('session-access-editor:collaboration:session-access-search')?.props.value,
        ).toBe(''));
    });


    it('re-renders only the access search field and its result list per typed key', async () => {
        const active = await upsertServerProfile({ name: 'Collaboration typing Home', serverUrl: 'https://collaboration-typing.example.test' });
        credentials.serverId = active.id;
        await publishCollaboration(active.id);
        const session = createSessionFixture({
            id: 'same-id', serverId: active.id, currentStorageState: 'hosted', transcriptShareable: true,
            access: createSessionAccessFixture('owner', { managePublicLink: false }),
        });
        storage.setState((state) => ({
            profileScope: { serverId: active.id, accountId: credentials.accountId },
            sessions: { ...state.sessions, 'same-id': session },
            sessionListRowsByServerId: {
                ...state.sessionListRowsByServerId,
                [active.id]: { 'same-id': session } as unknown as Record<string, SessionListRenderableSession>,
            },
        }));
        serveSession(active.id, { managePublicLink: false });
        publishSessionCollaborationIntent({ serverId: active.id, sessionId: 'same-id' }, 'access');

        const pane = await renderScreen(
            <AppPaneProvider>
                <SessionCollaborationSurface target={{ serverId: active.id, sessionId: 'same-id' }} />
            </AppPaneProvider>,
        );
        const screen = await renderPresentedSessionShare();
        const field = 'session-access-editor:collaboration:session-access-search';
        await vi.waitFor(() => expect(screen.findByTestId(field)).not.toBeNull());
        await vi.waitFor(() => expect(pane.findByTestId('session-presence-section')).not.toBeNull());
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
        sectionRenders.counts.clear();

        // Three keys, as a person types a name into the open Share panel.
        for (const value of ['a', 'ad', 'ada']) {
            await act(async () => { screen.changeTextByTestId(field, value); });
            expect(screen.findByTestId(field)?.props.value).toBe(value);
        }
        // The presence line, the conversations and the sharing-availability line read
        // nothing a keystroke changes; the pane must not re-render them.
        expect(Object.fromEntries(sectionRenders.counts)).toEqual({});
        await screen.unmount();
    });

});
