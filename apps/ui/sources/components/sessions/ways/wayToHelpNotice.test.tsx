import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { AccountNoticeArtifactBodyV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createAccountNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

// The network, navigation and native rendering are the boundaries; the notice, its Actions, the draft and the Inbox stay real.
installDisconnectedServerSocketBoundary();
vi.mock('socket.io-client', async (original) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
const routerPush = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routerPush } }).module);

await loadSyncSingletonForTests();
const { createSecretSettingsTestHarness } = await import('@/components/settings/secrets/secretSettingsTestHarness');
const { storage } = await import('@/sync/domains/state/storage');
const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { readPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
const { InboxSummaryProvider } = await import('@/hooks/inbox/useInboxSummary');
const { HubAttentionSection } = await import('@/components/hub/HubAttentionSection');
const { InboxStatesSpecimen } = await import('@/components/dev/inbox/InboxStatesSpecimen');
const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
const { WayToHelpNotice, WorkflowRunWayToHelp } = await import('./WayToHelpNotice');
const { isUnreadAccountNotice } = await import('@/sync/domains/artifacts/usageNoticeArtifacts');

const ID = '22222222-2222-4222-8222-222222222222';
const original = storage.getState();
let home: Awaited<ReturnType<typeof createSecretSettingsTestHarness>>;

/** The stored suggestion, on the Home and in the App. */
function suggest(linkedWork?: Readonly<{ serverId: string; sessionId: string }>, later?: Readonly<{ remindAt: number }>) {
    const { serverId, accountId } = home.scope;
    const source = { kind: 'host' as const, topic: 'work_suggestion' as const, sourceInstanceId: 'catalogue', subject: 'photos',
        operation: { kind: 'new_session' as const, target: { serverId } } };
    const suggestion = { itemTitle: 'Upload the photos', sessionTitle: 'Spring catalogue', reason: { kind: 'item_blocked' as const, sinceMs: 40, statusReason: null },
        fingerprint: 'stuck', observation: { runId: 'run-1', stepId: 'read-work-state' }, observedAtMs: 45, ...(linkedWork ? { linkedWork } : {}) };
    const artifact = createAccountNoticeArtifactFixture({ id: ID, ownerAccountId: accountId, sourceServerId: serverId, title: 'Upload the photos', headerVersion: later ? 2 : 1,
        body: JSON.stringify(AccountNoticeArtifactBodyV1Schema.parse({ v: 1, type: 'update', resolved: false, source, suggestion })),
        header: { type: 'update', page: undefined, source, suggestion, ...later } });
    if (!artifact.isDecrypted) throw new Error('Expected a readable notice');
    home.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ ...artifact, rawHeader: JSON.parse(JSON.stringify(artifact.header)) }, accountId));
    storage.getState().applyArtifacts([artifact]);
    return { artifact, header: artifact.header };
}
const stored = () => {
    const row = home.artifacts.read(ID)!;
    return { revision: row.headerVersion, header: decodePlainArtifactStoredContent(row.header) };
};

beforeEach(async () => {
    // The App loads the stored drafts before it draws its first page.
    await prepareSessionDraftPersistenceStorage();
    home = await createSecretSettingsTestHarness({ mode: 'plain', accountId: 'nora' });
    routerPush.mockClear();
});
afterEach(async () => {
    retirePresentationNotice();
    await standardCleanup();
    await home.dispose();
    storage.setState(original, true);
});

it('Start opens the ordinary composer with the words left on the card, and sends and changes nothing', async () => {
    const entry = suggest();
    const before = stored();
    const screen = await renderScreen(<WayToHelpNotice testID="way" entry={entry} serverId={home.scope.serverId} />);
    await act(async () => { screen.changeTextByTestId('way.message', 'Ask Nora for the photos first.'); });
    await screen.pressByTestIdAsync('way.start');
    await waitForHomeGovernance(() => expect(routerPush).toHaveBeenCalledOnce());
    const { params, pathname } = routerPush.mock.calls[0]![0];
    expect(pathname).toBe('/new');
    const draft = readNewSessionDraftFromRepository({ scope: home.scope, draftId: params.draftId });
    expect(draft?.input).toBe('Ask Nora for the photos first.');
    expect(draft?.workSuggestion).toMatchObject({ artifactId: ID });
    expect(stored()).toEqual(before);
}, 60_000);

it('Not again keeps the reason and can be taken back', async () => {
    const entry = suggest();
    const screen = await renderScreen(<WayToHelpNotice testID="way" entry={entry} serverId={home.scope.serverId} />);
    await screen.pressByTestIdAsync('way.ask-not-again');
    await act(async () => { screen.changeTextByTestId('way.reason', 'The shop is closed'); });
    await screen.pressByTestIdAsync('way.not-again');
    await waitForHomeGovernance(() => expect(readPresentationNotice()?.undo).toBeDefined());
    const dismissed = stored();
    expect(dismissed.header).toMatchObject({ status: 'dismissed', dismissalReason: 'The shop is closed' });
    await act(async () => { readPresentationNotice()!.undo!.run(); });
    await waitForHomeGovernance(() => expect(stored().header).toMatchObject({ status: 'open' }));
}, 60_000);

it('opens the work it was started as, and can not start it again', async () => {
    const entry = suggest({ serverId: home.scope.serverId, sessionId: 'photos-session' });
    const screen = await renderScreen(<WayToHelpNotice testID="way" entry={entry} serverId={home.scope.serverId} />);
    expect(screen.findByTestId('way.open-work')).toBeTruthy();
    expect(screen.findByTestId('way.start')).toBeNull();
}, 60_000);

it('stands on the Run that found it, and on no other', async () => {
    suggest();
    const screen = await renderScreen(<>
        <WorkflowRunWayToHelp testID="found" serverId={home.scope.serverId} result={{ workSuggestion: { artifactId: ID } }} />
        <WorkflowRunWayToHelp testID="other" serverId={home.scope.serverId} result={{ summary: 'Three tests ran' }} />
    </>);
    expect(screen.findByTestId('found.start')).toBeTruthy();
    expect(screen.findByTestId('other.start')).toBeNull();
}, 60_000);

it('is the one thing Home asks while no question waits, and is gone once put off until later', async () => {
    suggest();
    const screen = await renderScreen(<InboxSummaryProvider><HubAttentionSection /></InboxSummaryProvider>);
    await waitForHomeGovernance(() => expect(screen.findByTestId('hub.way.start')).toBeTruthy());
    await act(async () => { suggest(undefined, { remindAt: Date.now() + 3_600_000 }); });
    await waitForHomeGovernance(() => expect(screen.findByTestId('hub.way.start')).toBeNull());
}, 60_000);

it('still counts as waiting after it was read', () => {
    expect(isUnreadAccountNotice({ ...suggest().header, readAt: 60 })).toBe(true);
});

it('answers in the Inbox where it is listed', async () => {
    const screen = await renderScreen(<ListPresentationProvider value="page"><InboxStatesSpecimen scene="way" /></ListPresentationProvider>);
    const start = () => screen.root.findAll(node => String(node.props.testID ?? '').endsWith('.way.start'));
    await waitForHomeGovernance(() => expect(start().length).toBeGreaterThan(0));
}, 60_000);
