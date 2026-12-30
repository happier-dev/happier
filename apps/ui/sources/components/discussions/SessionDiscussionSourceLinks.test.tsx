import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createTestSessionTranscriptSource, wrapWithSessionTranscriptSource } from '@/dev/testkit/sessionTranscriptSource';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { DiscussionSourceMarkers, SessionDiscussionSourceLinksProvider } = await import('./SessionDiscussionSourceLinks');
const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { createDiscussionClient } = await import('@/sync/api/discussions/discussionActions');
const { getDiscussionRepository } = await import('@/sync/ops/discussions/discussionRepositoryRegistry');
const { summary } = await import('@/sync/ops/discussions/discussionRepository.testkit');

afterEach(async () => { standardCleanup(); await homes.reset(); });

it('preserves transcript state when Discussion Account scope becomes available and unavailable', async () => {
    const serverUrl = 'https://discussion-source-continuity.test';
    const serverId = await homes.addHome({ name: 'Discussion Home', serverUrl, accountId: 'account-a' });
    homes.answer(serverId, 'GET /v1/discussions', { body: { discussions: [], nextCursor: null } });
    const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'account-a', request: homes.request });
    onTestFinished(() => connection.dispose());
    function Transcript() {
        const [query, setQuery] = React.useState('');
        const { binding } = useServerCredentialAccountScopeBinding(serverId);
        return React.createElement('TranscriptProbe', { testID: 'transcript', query,
            current: binding?.isCurrent() === true, onSeed: () => setQuery('coastal sapphire') });
    }
    const frame = (home: string | null) => <SessionDiscussionSourceLinksProvider sessionId="session-a" serverId={home}>
        <Transcript />
    </SessionDiscussionSourceLinksProvider>;
    const screen = await renderScreen(frame(null));
    await act(async () => { screen.findByTestId('transcript')!.props.onSeed(); });
    expect(screen.findByTestId('transcript')!.props.query).toBe('coastal sapphire');
    await screen.update(frame(serverId));
    await vi.waitFor(() => expect(screen.findByTestId('transcript')!.props.current).toBe(true));
    await vi.waitFor(() => expect(homes.requests.some(request => request.path.startsWith('/v1/discussions'))).toBe(true));
    expect(screen.findByTestId('transcript')!.props.query).toBe('coastal sapphire');
    await screen.update(frame(null));
    expect(screen.findByTestId('transcript')!.props.query).toBe('coastal sapphire');
});

it('reads anchored Discussions only for a transcript with app navigation', async () => {
    const serverUrl = 'https://discussion-source-navigation.test';
    const accountId = 'account-a';
    const serverId = await homes.addHome({ name: 'Discussion Home', serverUrl, accountId });
    homes.answer(serverId, 'GET /v1/discussions', { body: { discussions: [], nextCursor: null } });
    const connection = await restoreServerAccountForTest({ serverUrl, accountId, request: homes.request });
    onTestFinished(() => connection.dispose());

    const embedded = createTestSessionTranscriptSource({ sessionId: 'session-embedded', serverId });
    const ordinary = createTestSessionTranscriptSource({ sessionId: 'session-ordinary', serverId, navigate: () => {} });
    const transcript = (sessionId: string) => <SessionDiscussionSourceLinksProvider sessionId={sessionId} serverId={serverId}>
        {React.createElement('TranscriptProbe', { testID: sessionId })}
    </SessionDiscussionSourceLinksProvider>;
    const anchoredReads = (sessionId: string) => homes.requests.filter(request => {
        const url = new URL(request.path, serverUrl);
        return request.method === 'GET' && url.pathname === '/v1/discussions' && url.searchParams.get('anchorSessionId') === sessionId;
    });

    const screen = await renderScreen(<>
        {wrapWithSessionTranscriptSource(transcript(embedded.sessionId), embedded)}
        {wrapWithSessionTranscriptSource(transcript(ordinary.sessionId), ordinary)}
    </>);

    await vi.waitFor(() => expect(anchoredReads(ordinary.sessionId)).not.toHaveLength(0));
    expect(screen.findByTestId(embedded.sessionId)).not.toBeNull();
    expect(anchoredReads(embedded.sessionId)).toHaveLength(0);
});

it.each(['cold', 'partially loaded'])('opens a later page Discussion from a %s transcript and reuses the completed list', async (initial) => {
    const serverUrl = 'https://discussion-source-pages.test';
    const accountId = 'account-a';
    const serverId = await homes.addHome({ name: 'Discussion Home', serverUrl, accountId });
    const sessionId = 'session-with-answers';
    const discussionRow = (id: string, messageId: string) => {
        const { title, ...row } = summary(id, null, 1);
        return { ...row, anchor: { kind: 'session', sessionId, messageId }, titleContent: { t: 'plain', v: { v: 1, title } } };
    };
    const cursors: (string | null)[] = [];
    homes.answer(serverId, 'GET /v1/discussions', { select: (_input, request) => {
        const query = new URL(request.url).searchParams;
        if (query.get('anchorSessionId') !== sessionId || query.get('state') !== 'active') {
            return { body: { discussions: [], nextCursor: null } };
        }
        const cursor = query.get('cursor');
        cursors.push(cursor);
        return cursor === 'page-two'
            ? { body: { discussions: [discussionRow('later-thread', 'later-answer')], nextCursor: null } }
            : { body: { discussions: [discussionRow('earlier-thread', 'earlier-answer')], nextCursor: 'page-two' } };
    } });
    const connection = await restoreServerAccountForTest({ serverUrl, accountId, request: homes.request });
    onTestFinished(() => connection.dispose());

    if (initial === 'partially loaded') {
        const scope = { serverId, accountId };
        const client = createDiscussionClient({ scope, availability: 'available' });
        const repository = getDiscussionRepository({ scope, address: { serverId }, client });
        await repository.refreshAnchoredList(sessionId, 'active');
        expect(cursors).toEqual([null]);
    }

    const navigate = vi.fn();
    const transcript = <SessionDiscussionSourceLinksProvider sessionId={sessionId} serverId={serverId}>
        <DiscussionSourceMarkers source={{ kind: 'session', session: { serverId, sessionId }, messageId: 'later-answer' }} navigate={navigate} />
    </SessionDiscussionSourceLinksProvider>;
    const screen = await renderScreen(transcript);
    const marker = 'transcript-message-discussion:later-thread';
    await vi.waitFor(() => expect(screen.findByTestId(marker)).not.toBeNull());
    await screen.pressByTestIdAsync(marker);
    expect(navigate).toHaveBeenCalledWith(`/discussions/later-thread?serverId=${serverId}&sourceSurface=collaboration`);
    expect(cursors).toEqual([null, 'page-two']);

    await screen.update(<></>);
    await screen.update(transcript);
    await vi.waitFor(() => expect(screen.findByTestId(marker)).not.toBeNull());
    expect(cursors).toEqual([null, 'page-two']);
});
