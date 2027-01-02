import { resolveBootCredentials } from '@/boot/resolveBootCredentials';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createDeferred, renderScreen } from '@/dev/testkit';
import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installPublicShareViewerCommonModuleMocks } from './publicShareViewerTestHelpers';
import { installTokenStorageTestIsolation, installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDirectoryHttpFixture } from '@/sync/ops/accountDirectory/accountDirectoryTestFixtures';
import { adoptHomeProfile, getActiveServerSnapshot, resetServerProfilesRuntimeForTests, setActiveServerId, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import PublicShareViewerScreen from '@/app/(app)/share/[token]';

(globalThis as any).expo = { EventEmitter: class { } };
installTokenStorageWebPlatformMocks();
installTokenStorageTestIsolation('public-share-signed-out');
installPublicShareViewerCommonModuleMocks();

const transcript = vi.hoisted(() => ({ props: null as null | { messages: readonly { id: string }[] } }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
// The transcript list needs a real layout engine; everything that feeds it stays real.
vi.mock('@/components/sessions/transcript/TranscriptList', async () => {
    const { useSessionTranscriptSource } = await import('@/components/sessions/transcript/source/SessionTranscriptSourceContext');
    return { TranscriptList: (props: any) => {
        transcript.props = props;
        const source = useSessionTranscriptSource();
        return React.createElement('TranscriptList', { testID: 'transcript', loadOlder: () => source.history.loadOlder?.() });
    } };
});

const native = vi.hoisted(() => ({ origin: '', binding: '', endpointNumber: 0, stop: vi.fn(async () => {}) }));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    homeClientCertificateNative: {
        prepareBinding: async (origin: string) => origin === native.origin
            ? { status: 'ready', bindingId: native.binding } : { status: 'unbound' },
        startEndpoint: async (_origin: string, bindingId: string) => ({
            handle: `endpoint-${++native.endpointNumber}`, capability: bindingId, port: 0, direct: true,
        }),
        stopEndpoint: native.stop,
        isEndpointListening: async () => true,
    },
}));

const keptAddress = 'https://share-second.test:8443/happier';
const sharePath = '/v1/public-share/';
const certificateHeader = 'x-happier-home-client-certificate-admission';
const requests: Array<{ kept: boolean; certificate: boolean; authorization: boolean }> = [];
let expectedIdentity = '';
let identityRequests = 0;
let requiresCertificate = false;

// The response boundary models the Home's requirement for a client certificate.
const share = vi.fn<(path: string) => Response | Promise<Response>>();
let restoreStorage: () => void;
let homeAddress = '';
beforeEach(async () => {
    restoreStorage = installLocalStorageMock().restore;
    const fixture = createDirectoryHttpFixture();
    setRuntimeFetch(async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        const headers = new Headers(init?.headers);
        const exactAddress = url.href.startsWith(`${keptAddress}/`);
        const path = `${exactAddress ? url.pathname.slice(new URL(keptAddress).pathname.length) : url.pathname}${url.search}`;
        const certificate = native.binding !== '' && headers.get(certificateHeader) === native.binding;
        if (exactAddress && path === '/v1/features') {
            identityRequests++;
            if (!certificate) return new Response(null, { status: 400 });
            expect(headers.has('authorization')).toBe(false);
            return Response.json(createRootLayoutFeaturesResponse({ capabilities: {
                serverIdentity: { serverIdentityId: expectedIdentity },
            } }));
        }
        if (!path.includes(sharePath)) return fixture.request(url.origin, path, init);
        requests.push({ kept: exactAddress, certificate, authorization: headers.has('authorization') });
        if (requiresCertificate && (!exactAddress || !certificate)) {
            return new Response('No required SSL certificate was sent', { status: 400 });
        }
        expect(headers.has('authorization')).toBe(false);
        expect(url.origin).toBe(homeAddress);
        return share(path);
    });
    const home = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor,
        source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    homeAddress = new URL(home.serverUrl).origin;
    await setActiveServerId(home.id, { scope: 'device' });
});
afterEach(() => {
    restoreStorage();
    share.mockReset();
    transcript.props = null;
    native.origin = '';
    native.binding = '';
    native.stop.mockClear();
    requests.length = 0;
    expectedIdentity = '';
    identityRequests = 0;
    requiresCertificate = false;
});

async function selectProtectedHome(knownHome: boolean) {
    requiresCertificate = true;
    native.origin = new URL(keptAddress).origin;
    native.binding = 'first-choice';
    homeAddress = native.origin;
    const { home: { connectionDescriptor: descriptor } } = createDirectoryHttpFixture();
    expectedIdentity = descriptor.homeServerIdentityId;
    const profile = knownHome ? await adoptHomeProfile({
        descriptor,
        source: 'manual',
        descriptorAuthority: 'current_connection_observation',
        addressSelection: {
            serverIdentityId: descriptor.homeServerIdentityId,
            canonicalServerUrl: descriptor.canonicalServerUrl,
            enteredUrl: keptAddress,
            useCanonical: false,
        },
    }) : await upsertServerProfile({ serverUrl: keptAddress });
    await setActiveServerId(profile.id, { scope: 'device' });
}

const open = () => renderScreen(<InjectedAuthProvider credentials={null}><PublicShareViewerScreen /></InjectedAuthProvider>);
const owner = { username: 'ada', firstName: 'Ada', lastName: null, avatar: null };

function installConsentAndMessages(loadOlder?: () => Response) {
    const row = (seq: number) => ({ id: `m${seq}`, seq, localId: null, createdAt: seq, updatedAt: seq,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `hello ${seq}` } } } });
    share.mockImplementation(path => {
        const url = new URL(path, homeAddress);
        if (url.searchParams.get('consent') !== 'true') {
            return Response.json({ error: 'Consent required', requiresConsent: true, sessionId: 's1', owner }, { status: 403 });
        }
        if (url.pathname === '/v1/public-share/tok-1') return Response.json({
            session: { id: 's1', seq: 2, encryptionMode: 'plain', createdAt: 1, updatedAt: 1, active: false, activeAt: 1,
                metadata: JSON.stringify({ path: '/repo', host: 'h' }), metadataVersion: 1, agentState: null, agentStateVersion: 0 },
            owner, accessLevel: 'view', encryptedDataKey: null, isConsentRequired: true, messagesAccessToken: 'page-grant',
        });
        return url.searchParams.has('beforeSeq')
            ? (loadOlder?.() ?? Response.json({ messages: [row(1)], hasMore: false, nextBeforeSeq: null }))
            : Response.json({ messages: [row(2)], hasMore: true, nextBeforeSeq: 2 });
    });
}

it('asks for consent, opens the transcript and its older page without an account', async () => {
    installConsentAndMessages();
    const screen = await open();
    try {
        await vi.waitFor(() => expect(screen.findByTestId('public-share-accept'), screen.getTextContent()).not.toBeNull());
        await screen.pressByTestIdAsync('public-share-accept');
        await vi.waitFor(() => expect(transcript.props?.messages, screen.getTextContent()).toHaveLength(1));
        const onScreen = transcript.props!.messages[0]!.id;
        await screen.findByTestId('transcript')!.props.loadOlder();
        await vi.waitFor(() => expect(transcript.props?.messages).toHaveLength(2));
        // The list holds the reader's place by row id, so a row on screen keeps its id.
        expect(transcript.props!.messages[1]!.id).toBe(onScreen);
    } finally { await screen.unmount(); }
});

it.each([true, false])('opens and pages a protected share at the exact saved address (known Home: %s)', async (knownHome) => {
    await selectProtectedHome(knownHome);
    const readingOlder = createDeferred<void>();
    const finishOlder = createDeferred<void>();
    installConsentAndMessages(() => {
        const response = new Response(null, { headers: { 'content-type': 'application/json' } });
        response.json = async () => {
            readingOlder.resolve();
            await finishOlder.promise;
            return { messages: [], hasMore: false, nextBeforeSeq: null };
        };
        return response;
    });

    const screen = await open();
    try {
        await vi.waitFor(() => expect(requests).toHaveLength(1));
        const protectedRead = { kept: true, certificate: true, authorization: false };
        expect(requests[0]).toEqual(protectedRead);
        await vi.waitFor(() => expect(screen.findByTestId('public-share-accept')).not.toBeNull());
        await screen.pressByTestIdAsync('public-share-accept');
        await vi.waitFor(() => expect(transcript.props?.messages).toHaveLength(1));
        await vi.waitFor(() => expect(native.stop).toHaveBeenCalledTimes(2));

        const page = screen.findByTestId('transcript')!.props.loadOlder();
        try {
            await readingOlder.promise;
            expect(native.stop).toHaveBeenCalledTimes(2);
            expect(requests).toEqual(Array.from({ length: 4 }, () => protectedRead));
        } finally {
            finishOlder.resolve();
            await page;
        }
        expect(native.stop).toHaveBeenCalledTimes(3);
    } finally { await screen.unmount(); }

    native.binding = 'replacement-choice';
    const reopened = await open();
    try {
        await vi.waitFor(() => expect(reopened.findByTestId('public-share-accept')).not.toBeNull());
        expect(requests).toHaveLength(5);
        expect(requests[4]?.certificate).toBe(true);
        await vi.waitFor(() => expect(native.stop).toHaveBeenCalledTimes(4));
        expect(identityRequests).toBe(knownHome ? 4 : 0);
    } finally { await reopened.unmount(); }
});

it('does not send a share link to the wrong Home at the saved address', async () => {
    await selectProtectedHome(true);
    expectedIdentity = '00000000-0000-4000-8000-000000000001';
    const screen = await open();
    try {
        await vi.waitFor(() => expect(screen.findByTestId('public-share-home-unavailable')).not.toBeNull());
        expect(requests).toHaveLength(0);
        expect(identityRequests).toBe(1);
        expect(native.stop).toHaveBeenCalledTimes(1);
    } finally { await screen.unmount(); }
});

it('uses the kept address when only the canonical address has a certificate', async () => {
    await selectProtectedHome(true);
    native.origin = new URL(createDirectoryHttpFixture().home.connectionDescriptor.canonicalServerUrl).origin;
    requiresCertificate = false;
    installConsentAndMessages();

    const screen = await open();
    try {
        await vi.waitFor(() => expect(screen.findByTestId('public-share-accept')).not.toBeNull());
        expect(requests).toEqual([{ kept: true, certificate: false, authorization: false }]);
        expect(native.stop).not.toHaveBeenCalled();
    } finally { await screen.unmount(); }
});

it('says a wrong or ended link no longer works', async () => {
    share.mockImplementation(() => Response.json({ error: 'Not found' }, { status: 404 }));
    const screen = await open();
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('session.sharing.shareNotFoundBody'));
    } finally { await screen.unmount(); }
});

it('says the Home did not answer, and opens the link on Try again', async () => {
    share.mockImplementationOnce(() => Promise.reject(new TypeError('Failed to fetch')));
    share.mockImplementation(() => Response.json({ error: 'Not found' }, { status: 404 }));
    const screen = await open();
    try {
        await vi.waitFor(() => expect(screen.findByTestId('public-share-home-unavailable'), screen.getTextContent()).not.toBeNull());
        expect(share).toHaveBeenCalledTimes(1);
        await screen.pressByTestIdAsync('public-share-retry');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('session.sharing.shareNotFoundBody'));
    } finally { await screen.unmount(); }
});

it.each([false, true])('names the owner in the question and stays on it while the Session opens (signed in: %s)', async (signedIn) => {
    installConsentAndMessages();
    const answer = share.getMockImplementation()!;
    const opening = createDeferred<void>();
    share.mockImplementation(async path => {
        if (new URL(path, homeAddress).searchParams.get('consent') === 'true') await opening.promise;
        return await answer(path);
    });
    const screen = await renderScreen(<InjectedAuthProvider credentials={signedIn ? { token: createAccountTokenForTests('visitor') } : null}><PublicShareViewerScreen /></InjectedAuthProvider>);
    try {
        await vi.waitFor(() => expect(screen.findByTestId('public-share-accept'), screen.getTextContent()).not.toBeNull());
        const question = screen.getTextContent();
        for (const words of ['openNamedSession(Ada)', 'consentNotice(Ada)', 'acceptAndView', 'dontOpen']) expect(question).toContain(`session.sharing.${words}`);
        // Nothing is logged before the answer.
        expect(share).toHaveBeenCalledTimes(1);
        await screen.pressByTestIdAsync('public-share-accept');
        await vi.waitFor(() => expect(share).toHaveBeenCalledTimes(2));
        expect(screen.getTextContent()).toContain('session.sharing.openNamedSession(Ada)');
        expect(screen.getTextContent()).toContain('session.sharing.openingSession');
        expect(screen.findByTestId('public-share-cancel')).toBeNull();
        await act(async () => { opening.resolve(); });
        await vi.waitFor(() => expect(screen.findByTestId('transcript'), screen.getTextContent()).not.toBeNull());
        expect(screen.findByTestId('public-share-consent')).toBeNull();
    } finally { opening.resolve(); await screen.unmount(); }
});

it('asks about an owner without a name in plain words', async () => {
    share.mockImplementation(() => Response.json({ error: 'Consent required', requiresConsent: true, sessionId: 's1',
        owner: { username: null, firstName: null, lastName: null, avatar: null } }, { status: 403 }));
    const screen = await open();
    try {
        await vi.waitFor(() => expect(screen.findByTestId('public-share-accept'), screen.getTextContent()).not.toBeNull());
        expect(screen.getTextContent()).toContain('session.sharing.openSharedSession');
        expect(screen.getTextContent()).toContain('session.sharing.consentNotice(accountDisplay.unnamed)');
    } finally { await screen.unmount(); }
});

it('does not open a new tab at a Home visited through a public share without an Account', async () => {
    const browser = await installBrowserRuntimeForTests({ url: 'https://app.example.test/share/tok-1' });
    try {
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_SERVER_URL', 'https://preset-share.example.test');
        resetServerProfilesRuntimeForTests();
        const preset = getActiveServerSnapshot();
        expect(preset.isSelectionExplicit).toBe(false);
        homeAddress = 'https://guest-share.example.test';
        const visited = await upsertServerProfile({ serverUrl: homeAddress });
        await setActiveServerId(visited.id, { scope: 'tab' });
        installConsentAndMessages();
        const screen = await open();
        try {
            await vi.waitFor(() => expect(screen.findByTestId('public-share-accept')).not.toBeNull());
            await screen.pressByTestIdAsync('public-share-accept');
            await vi.waitFor(() => expect(transcript.props?.messages).toHaveLength(1));
            expect(requests).toHaveLength(3);
            expect(requests.every(({ authorization }) => !authorization)).toBe(true);
        } finally { await screen.unmount(); }

        browser.window.sessionStorage.clear();
        browser.reconfigureUrl('https://app.example.test/');
        resetServerProfilesRuntimeForTests();
        expect(await resolveBootCredentials('web')).toBeNull();
        expect(getActiveServerSnapshot().serverId).toBe(preset.serverId);
    } finally {
        browser.restore();
        vi.unstubAllEnvs();
    }
});
