import { renderScreen } from '@/dev/testkit';
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installPublicShareViewerCommonModuleMocks } from './publicShareViewerTestHelpers';
import { installTokenStorageTestIsolation, installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDirectoryHttpFixture } from '@/sync/ops/accountDirectory/accountDirectoryTestFixtures';
import { adoptHomeProfile, setActiveServerId } from '@/sync/domains/server/serverProfiles';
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

// Only the network is replaced: the App is open signed out, on another address than the saved Home.
const share = vi.fn<(path: string) => Response | Promise<Response>>();
let restoreStorage: () => void;
let homeAddress = '';
beforeEach(async () => {
    restoreStorage = installLocalStorageMock().restore;
    const fixture = createDirectoryHttpFixture();
    setRuntimeFetch(async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        const path = `${url.pathname}${url.search}`;
        if (!path.startsWith('/v1/public-share/')) return fixture.request(url.origin, path, init);
        expect(new Headers(init?.headers).has('authorization')).toBe(false);
        expect(url.origin).toBe(homeAddress);
        return share(path);
    });
    const home = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor,
        source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    homeAddress = new URL(home.serverUrl).origin;
    await setActiveServerId(home.id, { scope: 'device' });
});
afterEach(() => { restoreStorage(); share.mockReset(); transcript.props = null; });

const open = () => renderScreen(<InjectedAuthProvider credentials={null}><PublicShareViewerScreen /></InjectedAuthProvider>);
const owner = { username: 'ada', firstName: 'Ada', lastName: null, avatar: null };

it('asks for consent, opens the transcript and its older page without an account', async () => {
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
            ? Response.json({ messages: [row(1)], hasMore: false, nextBeforeSeq: null })
            : Response.json({ messages: [row(2)], hasMore: true, nextBeforeSeq: 2 });
    });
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

it('calls an owner without a name an unnamed account', async () => {
    share.mockImplementation(() => Response.json({ error: 'Consent required', requiresConsent: true, sessionId: 's1',
        owner: { username: null, firstName: null, lastName: null, avatar: null } }, { status: 403 }));
    const screen = await open();
    try {
        await vi.waitFor(() => expect(screen.findByTestId('public-share-accept'), screen.getTextContent()).not.toBeNull());
        expect(screen.getTextContent()).toContain('session.sharing.sharedBy(accountDisplay.unnamed)');
    } finally { await screen.unmount(); }
});
