import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installTokenStorageTestIsolation, installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { captureActiveServerRuntimeTarget, publishActiveServerRuntimeOrigin, setActiveServerId, setServerProfileIdentityForUrl, setServerProfileShareableUrl, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { installPublicShareViewerCommonModuleMocks } from './publicShareViewerTestHelpers';

vi.stubGlobal('expo', { EventEmitter: class {} });
installTokenStorageWebPlatformMocks();
installTokenStorageTestIsolation('public-share-home-visit');
const routerDismissTo = vi.fn();
installPublicShareViewerCommonModuleMocks({ router: async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ params: { token: 'tok-1' }, router: { dismissTo: routerDismissTo } }).module;
} });
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));

// Supply the transcript viewport boundary while retaining the real route and history source.
vi.mock('@/components/sessions/transcript/TranscriptList', async () => {
    const { useSessionTranscriptSource } = await import('@/components/sessions/transcript/source/SessionTranscriptSourceContext');
    return { TranscriptList: () => {
        const source = useSessionTranscriptSource();
        return React.createElement('TranscriptList', { testID: 'transcript', source, loadOlder: source.history.loadOlder });
    } };
});

const homeA = { url: 'https://visit-a.test', credentials: { token: createAccountTokenForTests('visitor-a') } };
const homeB = { url: 'https://visit-b.test', credentials: { token: createAccountTokenForTests('visitor-b') } };
const sharePath = '/v1/public-share/tok-1';
const owner = { username: 'ada', firstName: 'Ada', lastName: null, avatar: null };
const requests: Array<{ origin: string; path: string; auth: string | null; grant: string | null }> = [];
const respond = vi.fn<(url: URL) => Response | Promise<Response>>();
let PublicShareViewerScreen: typeof import('@/app/(app)/share/[token]').default;
let homeAId: string;
let homeBId: string;
let restoreStorage: () => void;

function shareResponse(origin: string) {
    return Response.json({
        session: { id: origin, seq: 2, encryptionMode: 'plain', createdAt: 1, updatedAt: 1,
            active: false, activeAt: 1, metadata: JSON.stringify({ path: '/repo', host: 'h' }),
            metadataVersion: 1, agentState: null, agentStateVersion: 0 },
        owner, accessLevel: 'view', encryptedDataKey: null, isConsentRequired: false,
        messagesAccessToken: origin === homeA.url ? 'visit-a' : 'visit-b',
    });
}

function answer(url: URL) {
    return url.pathname === sharePath ? shareResponse(url.origin)
        : Response.json({ messages: [], hasMore: !url.searchParams.has('beforeSeq'), nextBeforeSeq: 2 });
}

async function focusHome(id: string, url: string) {
    await setActiveServerId(id, { scope: 'device' });
    expect(publishActiveServerRuntimeOrigin({
        target: captureActiveServerRuntimeTarget(), leaseId: id, carrier: 'https', runtimeOrigin: url,
    })).toBe(true);
}

beforeAll(async () => {
    PublicShareViewerScreen = (await import('@/app/(app)/share/[token]')).default;
});

beforeEach(async () => {
    restoreStorage = installLocalStorageMock().restore;
    const a = await upsertServerProfile({ serverUrl: homeA.url });
    const b = await upsertServerProfile({ serverUrl: homeB.url });
    homeAId = a.id;
    homeBId = b.id;
    await focusHome(a.id, homeA.url);
    expect(await TokenStorage.setCredentialsForServerUrl(homeA.url, { serverId: a.id }, homeA.credentials)).toBe(true);
    expect(await TokenStorage.setCredentialsForServerUrl(homeB.url, { serverId: b.id }, homeB.credentials)).toBe(true);
    respond.mockImplementation(answer);
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (!url.pathname.startsWith(sharePath)) return Response.json({});
        const headers = new Headers(init?.headers);
        requests.push({ origin: url.origin, path: url.pathname + url.search,
            auth: headers.get('authorization'), grant: headers.get('x-public-share-messages-access-token') });
        return await respond(url);
    });
});

afterEach(() => {
    vi.unstubAllGlobals();
    restoreStorage();
    respond.mockReset();
    requests.length = 0;
});

const viewer = (credentials: typeof homeA.credentials | null = homeA.credentials) =>
    <InjectedAuthProvider credentials={credentials}><PublicShareViewerScreen /></InjectedAuthProvider>;
const signOut = async () => {
    await TokenStorage.removeCredentialsForServerUrl(homeA.url, { serverId: homeAId });
    await TokenStorage.removeCredentialsForServerUrl(homeB.url, { serverId: homeBId });
};
const switchHome = () => focusHome(homeBId, homeB.url);
const secondHomeRequests = () => requests.filter(request => request.origin === homeB.url);

it.each([
    { signedIn: false, consent: false },
    { signedIn: true, consent: false },
    { signedIn: true, consent: true },
])('opens the current Home when a share read settles after a change ($signedIn, $consent)', async ({ signedIn, consent }) => {
    if (!signedIn) await signOut();
    const body = createDeferred<void>();
    const readingBody = createDeferred<void>();
    respond.mockImplementation(url => {
        if (url.pathname !== sharePath || url.origin !== homeA.url) return answer(url);
        if (consent && !url.searchParams.has('consent')) {
            return Response.json({ error: 'Consent required', requiresConsent: true, sessionId: 's1', owner }, { status: 403 });
        }
        // A transport without a readable stream exposes its body through json().
        const response = new Response(null, { headers: { 'content-type': 'application/json' } });
        response.json = async () => {
            readingBody.resolve();
            await body.promise;
            return await shareResponse(url.origin).json();
        };
        return response;
    });
    const screen = await renderScreen(viewer(signedIn ? homeA.credentials : null));
    try {
        if (consent) {
            await vi.waitFor(() => expect(screen.findByTestId('public-share-accept')).not.toBeNull());
            await screen.pressByTestIdAsync('public-share-accept');
        }
        await vi.waitFor(() => expect(requests.at(-1)?.path).toBe(consent ? `${sharePath}?consent=true` : sharePath));
        await readingBody.promise;
        expect(requests.at(-1)).toMatchObject({ origin: homeA.url, auth: signedIn ? `Bearer ${homeA.credentials.token}` : null });
        await act(async () => {
            await switchHome();
            body.resolve();
        });
        await flushHookEffects();
        await vi.waitFor(() => expect(secondHomeRequests()[0]).toEqual(
            { origin: homeB.url, path: sharePath, auth: signedIn ? `Bearer ${homeB.credentials.token}` : null, grant: null },
        ));
        await vi.waitFor(() => expect(screen.findByTestId('transcript')).not.toBeNull());
        expect(screen.findByTestId('public-share-problem')).toBeNull();
        expect(screen.findByTestId('public-share-home-unavailable')).toBeNull();
        expect(secondHomeRequests()).toEqual([
            { origin: homeB.url, path: sharePath, auth: signedIn ? `Bearer ${homeB.credentials.token}` : null, grant: null },
            { origin: homeB.url, path: `${sharePath}/messages`, auth: signedIn ? `Bearer ${homeB.credentials.token}` : null, grant: 'visit-b' },
        ]);
    } finally { body.resolve(); await screen.unmount(); }
});

it.each([false, true])('opens the current Home from an open link prompt (problem=%s)', async (problem) => {
    respond.mockImplementation(url => {
        if (url.origin !== homeA.url) return answer(url);
        if (problem) throw new TypeError('Failed to fetch');
        return Response.json({ error: 'Consent required', requiresConsent: true, sessionId: 's1', owner }, { status: 403 });
    });
    const screen = await renderScreen(viewer());
    try {
        const action = problem ? 'public-share-retry' : 'public-share-accept';
        await vi.waitFor(() => expect(screen.findByTestId(action)).not.toBeNull());
        await act(async () => { await switchHome(); });
        await flushHookEffects();
        await vi.waitFor(() => expect(secondHomeRequests().map(request => request.path)).toEqual([sharePath, `${sharePath}/messages`]));
        await vi.waitFor(() => expect(screen.findByTestId('transcript')).not.toBeNull());
        expect(screen.findByTestId(action)).toBeNull();
        expect(screen.findByTestId('public-share-problem')).toBeNull();
        expect(screen.findByTestId('public-share-home-unavailable')).toBeNull();
    } finally { await screen.unmount(); }
});

it.each(['Don’t open', 'the transcript’s Back'])('leaves a link for Home itself with %s, never back through the page Expo opened with its token', async (way) => {
    respond.mockImplementation(url => url.pathname === sharePath && !url.searchParams.has('consent')
        ? Response.json({ error: 'Consent required', requiresConsent: true, sessionId: 's1', owner }, { status: 403 }) : answer(url));
    routerDismissTo.mockClear();
    const screen = await renderScreen(viewer());
    try {
        await vi.waitFor(() => expect(screen.findByTestId('public-share-accept')).not.toBeNull());
        if (way === 'Don’t open') await screen.pressByTestIdAsync('public-share-cancel');
        else {
            await screen.pressByTestIdAsync('public-share-accept');
            await vi.waitFor(() => expect(screen.findByTestId('transcript')).not.toBeNull());
            await screen.pressByTestIdAsync('share-header.back');
        }
        expect(routerDismissTo).toHaveBeenCalledWith('/');
    } finally { await screen.unmount(); }
});

it.each([false, true])('older history stays on the Home it began on (already reading=%s)', async (alreadyReading) => {
    const page = createDeferred<Response>();
    const readingPage = createDeferred<void>();
    respond.mockImplementation(url => {
        if (url.origin !== homeA.url || !url.searchParams.has('beforeSeq')) return answer(url);
        readingPage.resolve();
        return page.promise;
    });
    const screen = await renderScreen(viewer());
    try {
        await vi.waitFor(() => expect(screen.findByTestId('transcript')).not.toBeNull());
        expect(requests).toHaveLength(2);
        const older = screen.findByTestId('transcript')!.props.loadOlder;
        const pending = alreadyReading ? older() : null;
        if (alreadyReading) await readingPage.promise;
        await act(async () => { await switchHome(); });
        await vi.waitFor(() => expect(secondHomeRequests().map(request => request.path)).toEqual([sharePath, `${sharePath}/messages`]));
        page.resolve(Response.json({ messages: [], hasMore: false }));
        const result = await (pending ?? older());
        expect(secondHomeRequests().some(request => request.path.includes('beforeSeq'))).toBe(false);
        expect(result).toMatchObject({ loaded: 0, status: 'not_ready' });
    } finally {
        page.resolve(Response.json({ messages: [], hasMore: false }));
        await screen.unmount();
    }
});

it('opens an anonymous visit on the next Home', async () => {
    await signOut();
    await switchHome();
    const screen = await renderScreen(viewer(null));
    try {
        await vi.waitFor(() => expect(screen.findByTestId('transcript')).not.toBeNull());
        expect(requests).toEqual([
            { origin: homeB.url, path: sharePath, auth: null, grant: null },
            { origin: homeB.url, path: `${sharePath}/messages`, auth: null, grant: 'visit-b' },
        ]);
    } finally { await screen.unmount(); }
});

it('keeps the open transcript when the same Home gets a new runtime origin', async () => {
    const screen = await renderScreen(viewer());
    const nextOrigin = 'https://visit-a-reconnected.test';
    try {
        await vi.waitFor(() => expect(screen.findByTestId('transcript')).not.toBeNull());
        const source = screen.findByTestId('transcript')!.props.source;
        await act(async () => { await focusHome(homeAId, nextOrigin); });
        await flushHookEffects();
        expect(screen.findByTestId('transcript')?.props.source).toBe(source);
        expect(requests.map(request => request.origin)).toEqual([homeA.url, homeA.url]);
    } finally { await screen.unmount(); }
});

const detailReads = (origin: string) => requests.filter(r => r.origin === origin && r.path === sharePath).length;

it.each([true, false])('reads the link once when its Home learns its identity (signedIn=%s)', async signedIn => {
    if (!signedIn) await signOut();
    const screen = await renderScreen(viewer(signedIn ? homeA.credentials : null));
    try {
        await vi.waitFor(() => expect(screen.findByTestId('transcript')).not.toBeNull());
        await act(async () => { await setServerProfileIdentityForUrl(homeA.url, 'srv_0123456789abcdef0123456789abcdef'); });
        await flushHookEffects();
        expect(detailReads(homeA.url)).toBe(1);
    } finally { await screen.unmount(); }
});

it('reads the link once when its Home learns its address to share', async () => {
    const screen = await renderScreen(viewer());
    try {
        await vi.waitFor(() => expect(screen.findByTestId('transcript')).not.toBeNull());
        await act(async () => { await setServerProfileShareableUrl(homeAId, 'https://public-a.test', { validatedAgainstServerUrl: homeA.url }); });
        await flushHookEffects();
        expect(detailReads(homeA.url)).toBe(1);
    } finally { await screen.unmount(); }
});

it.each([true, false])('reads the link once when the sign-in follows the change of Home (startsSignedIn=%s)', async startsSignedIn => {
    if (!startsSignedIn) await TokenStorage.removeCredentialsForServerUrl(homeA.url, { serverId: homeAId });
    const screen = await renderScreen(viewer(startsSignedIn ? homeA.credentials : null));
    try {
        await vi.waitFor(() => expect(screen.findByTestId('transcript')).not.toBeNull());
        await act(async () => { await switchHome(); });
        await flushHookEffects();
        await act(async () => { await screen.update(viewer(homeB.credentials)); });
        await flushHookEffects();
        await vi.waitFor(() => expect(screen.findByTestId('transcript')).not.toBeNull());
        expect(detailReads(homeB.url)).toBe(1);
    } finally { await screen.unmount(); }
});

it('asks again when setting up the connection stops the details read', async () => {
    const { abortServerFetches } = await import('@/sync/http/client');
    const held = createDeferred<Response>();
    const reading = createDeferred<void>();
    let first = true;
    const screen = await renderScreen(viewer());
    try {
        await vi.waitFor(() => expect(screen.findByTestId('transcript')).not.toBeNull());
        respond.mockImplementation(url => {
            if (url.origin !== homeB.url || !first) return answer(url);
            first = false;
            reading.resolve();
            return held.promise;
        });
        await act(async () => { await switchHome(); });
        await reading.promise;
        // Setting up the connection stops the running reads within one generation.
        await act(async () => { abortServerFetches(); held.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })); });
        await flushHookEffects();
        await act(async () => { await screen.update(viewer(homeB.credentials)); });
        await flushHookEffects();
        expect(screen.findByTestId('public-share-problem')).toBeNull();
        await vi.waitFor(() => expect(screen.findByTestId('transcript')).not.toBeNull());
    } finally { await screen.unmount(); }
});

it.each(['https', 'iroh'] as const)('opens the link when the %s connection of its Home is published after the change', async carrier => {
    const homeC = { url: 'http://visit-c.test', identity: 'srv_fedcba9876543210fedcba9876543210', credentials: { token: createAccountTokenForTests('visitor-c') } };
    // The plain address does not prove its identity, so no sign-in goes there until a connection is chosen.
    const connectedOrigin = carrier === 'https' ? 'https://visit-c-connected.test' : homeC.url;
    const c = await upsertServerProfile({ serverUrl: homeC.url });
    await setServerProfileIdentityForUrl(homeC.url, homeC.identity);
    expect(await TokenStorage.setCredentialsForServerUrl(homeC.url, { serverId: homeC.identity }, homeC.credentials)).toBe(true);
    const screen = await renderScreen(viewer());
    try {
        await vi.waitFor(() => expect(screen.findByTestId('transcript')).not.toBeNull());
        await act(async () => { await setActiveServerId(c.id, { scope: 'device' }); });
        await flushHookEffects();
        await act(async () => { await screen.update(viewer(homeC.credentials)); });
        await flushHookEffects();
        expect(screen.findByTestId('public-share-home-unavailable')).not.toBeNull();
        const beforePublication = requests.filter(r => r.origin === homeC.url).length;
        expect(beforePublication).toBe(0);
        await act(async () => {
            expect(publishActiveServerRuntimeOrigin({
                target: captureActiveServerRuntimeTarget(), leaseId: 'c', carrier,
                ...(carrier === 'https' ? { runtimeOrigin: connectedOrigin } : { homeCarrier: {
                    endpointId: 'c'.repeat(64), readObservedPath: () => 'relay' as const,
                    request: (url: string, init: RequestInit) => fetch(url, init),
                    createWebSocket: () => { throw new Error('This page opens no socket'); },
                } }),
            })).toBe(true);
        });
        await flushHookEffects();
        expect(screen.findByTestId('public-share-home-unavailable')).toBeNull();
        await vi.waitFor(() => expect(screen.findByTestId('transcript')).not.toBeNull());
        expect(detailReads(connectedOrigin)).toBe(1);
    } finally { await screen.unmount(); }
});
