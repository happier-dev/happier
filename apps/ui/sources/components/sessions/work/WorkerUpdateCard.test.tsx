import * as React from 'react';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { WorkerDeliverableReferenceV1Schema, type WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { storage } from '@/sync/domains/state/storageStore';

import { pressTestInstanceAsync, renderScreen as renderAppScreen, standardCleanup } from '@/dev/testkit';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { t } from '@/text';
import { PluginSurfaceDestinationNavigationBindingProvider } from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { Text } from '@/components/ui/text/Text';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { TranscriptRowLayoutMutationProvider } from '@/components/sessions/transcript/measurement/TranscriptRowLayoutMutationContext';
import { TranscriptFindProvider } from '@/components/sessions/transcript/find/TranscriptFindContext';
import { createTranscriptFindRowStore } from '@/components/sessions/transcript/find/transcriptFindRowStore';
import { StructuredFindMessageProvider } from '@/components/sessions/transcript/structured/structuredFindText';
import { findBundledModelName } from '@/sync/domains/models/modelOptions';
import { WorkerUpdateCard, describeWorkerFollowLine, projectWorkerUpdateFindText } from './WorkerUpdateCard';
import { AppSessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('socket.io-client', async (importOriginal) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('expo-router', async () => {
    const module = (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module;
    return { ...module, useRouter: () => { throw new Error('Worker card has no Expo navigator'); } };
});
// Substitute HTTP and machine transport only; the card itself stays real.
const readerBoundaries = vi.hoisted(() => ({
    hostFetch: vi.fn<(url: unknown, init?: RequestInit) => Response | undefined>(),
    fetch: vi.fn(),
    machineRpc: vi.fn(),
}));
vi.mock('@/utils/system/runtimeFetch', () => {
    const fetch = async (url: unknown, init?: RequestInit, ...args: unknown[]) =>
        readerBoundaries.hostFetch(url, init) ?? readerBoundaries.fetch(url, init, ...args);
    return { runtimeFetch: fetch, runtimeFetchManualResponse: fetch };
});
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(readerBoundaries.machineRpc));

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

/** The card reads its worker's name; nothing that came back is read before it is opened. */
const workerNameRead = { path: '/v2/sessions/read-batch',
    body: { sessionIds: ['worker'], includeSnapshot: true, includeTurns: false, includeMessages: false } };
const cardReads = () => readerBoundaries.fetch.mock.calls.map(([url, init]) => ({
    path: new URL(String(url)).pathname, body: init?.body ? JSON.parse(String(init.body)) : null }));

let restoreHomeStorage: (() => Promise<void>) | undefined;
afterEach(async () => {
    standardCleanup();
    await restoreHomeStorage?.();
    restoreHomeStorage = undefined;
    readerBoundaries.hostFetch.mockReset();
    readerBoundaries.fetch.mockReset();
    readerBoundaries.machineRpc.mockReset();
    vi.restoreAllMocks();
});

const accountFeatures = { features: {}, capabilities: { accountStoredContentCompatibility: {
    v: 1,
    minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
    currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
    declarationTransport: 'http-header-and-socket-auth-v1',
} } };

async function signInToSavedHomes(activeServerId: string, ...otherServerIds: string[]) {
    const storage = installLocalStorageMock();
    const locks = installWebLockManagerMock();
    restoreHomeStorage = async () => {
        locks.restore();
        storage.restore();
        await seedPersistedHomeProfilesForTests({ activeServerId: '', profiles: [] });
    };
    const profiles = [activeServerId, ...otherServerIds].map(id => ({
        id, name: id, serverUrl: `https://${id}.example.test`, createdAt: 1, updatedAt: 1, lastUsedAt: 1,
    }));
    await seedPersistedHomeProfilesForTests({ activeServerId, profiles });
    // The hosted Board reads its Home and Account state on mount. All other HTTP still goes to the card's read spy.
    readerBoundaries.hostFetch.mockImplementation((url, init) => {
        const target = new URL(String(url));
        if ((init?.method ?? 'GET') !== 'GET' || !profiles.some(profile => profile.serverUrl === target.origin)) return;
        switch (target.pathname) {
            case '/v1/auth/ping': return Response.json({});
            case '/v1/features':
            case '/v1/features/authenticated': return Response.json(accountFeatures);
            case '/v1/account/encryption/currentness': return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        }
    });
    for (const { id, serverUrl } of profiles) {
        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: id }, {
            token: createAccountTokenForTests(`viewer-${id}`, { currentAccount: true }),
        })).toBe(true);
    }
}

// The destination loads a Session's scope on demand; the App has it before a card is drawn.
await import('@/components/sessions/viewer/SessionViewerDestinationScope');

function renderScreen(element: React.ReactElement) {
    return renderAppScreen(element, {
        wrapper: ({ children }) => <InjectedAuthProvider credentials={null}>{children}</InjectedAuthProvider>,
    });
}

describe('WorkerUpdateCard deliverable readers', () => {
    it('shows the title and current-version label for an outside result in a worker card', async () => {
        await signInToSavedHomes('source-home');
        const update: WorkerUpdateV1 = {
            v: 1, workerKind: 'execution_run', workerId: 'worker', ownerState: 'succeeded', wake: 'finished',
            headline: 'Worker report', result: 'Ready for review', canInspect: false,
            deliverables: [WorkerDeliverableReferenceV1Schema.parse({
                kind: 'source_item', title: 'Stock discrepancies',
                address: { kind: 'url', url: 'https://inventory.example.test/results/7' },
            })],
        };
        const screen = await renderScreen(
            <DestinationInstanceHost tabId="outside-result" ref={{ kind: 'session', params: { id: 'lead', serverId: 'source-home' } }}
                pathname="/session/lead" focused visible navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
                <AppSessionTranscriptSourceProvider sessionId="lead" serverId="source-home">
                    <WorkerUpdateCard update={update} serverId="source-home" />
                </AppSessionTranscriptSourceProvider>
            </DestinationInstanceHost>,
        );
        expect(screen.getTextContent()).toContain('Stock discrepancies');
        expect(screen.getTextContent()).toContain('inventory.example.test');
        expect(screen.getTextContent()).toContain(t('sessionInstructions.currentVersion'));
        readerBoundaries.fetch.mockImplementation((url: unknown) => {
            if (new URL(String(url)).pathname === '/v2/account/settings') {
                return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            }
            return Response.json({ error: 'not_found' }, { status: 404 });
        });
        const open = vi.fn();
        vi.stubGlobal('open', open);
        try {
            await screen.pressByTestIdAsync('worker-deliverable:0');
            expect(open).toHaveBeenCalledWith('https://inventory.example.test/results/7', '_blank', 'noopener,noreferrer');
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('sends a plug-in item to its mounted destination and shows the destination refusal', async () => {
        await signInToSavedHomes('source-home');
        const open = { destination: { pluginId: 'inventory.tools', localId: 'stock' }, subPath: 'items/42' };
        const item = WorkerDeliverableReferenceV1Schema.parse({
            kind: 'source_item', title: 'Shelf count', address: { kind: 'plugin', open },
            checks: [{ name: 'Counted by the agent', outcome: 'passed' }],
        });
        const openSurface = vi.fn()
            .mockResolvedValueOnce({ ok: true })
            .mockResolvedValueOnce({ ok: false, code: 'unavailable', reason: 'plugin_surface_open_destination_unknown' });
        const update: WorkerUpdateV1 = {
            v: 1, workerKind: 'execution_run', workerId: 'worker', ownerState: 'succeeded', wake: 'finished',
            headline: 'Worker report', result: 'Ready for review', canInspect: false, deliverables: [item],
        };
        const screen = await renderScreen(
            <DestinationInstanceHost tabId="outside-plugin" ref={{ kind: 'session', params: { id: 'lead', serverId: 'source-home' } }}
                pathname="/session/lead" focused visible navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
                <AppSessionTranscriptSourceProvider sessionId="lead" serverId="source-home">
                    <PluginSurfaceDestinationNavigationBindingProvider binding={{ targetKind: 'session', openSurface, registerOwner: () => () => {} }}>
                        <WorkerUpdateCard update={update} serverId="source-home" />
                    </PluginSurfaceDestinationNavigationBindingProvider>
                </AppSessionTranscriptSourceProvider>
            </DestinationInstanceHost>,
        );
        expect(screen.getTextContent()).toContain(t('sessionInstructions.currentVersion'));
        expect(screen.getTextContent()).toContain('inventory.tools');
        expect(screen.getTextContent()).not.toContain('Counted by the agent');
        expect(readerBoundaries.machineRpc).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('worker-deliverable:0');
        expect(openSurface.mock.calls[0]?.slice(0, 2)).toEqual([open, { serverId: 'source-home', accountId: 'viewer-source-home' }]);
        await screen.pressByTestIdAsync('worker-deliverable:0');
        expect(screen.getTextContent()).toContain(t('pluginSurfaces.openRefusal.plugin_surface_open_destination_unknown'));
    });

    it('renders reported evidence and notes without reading any deliverable bodies', async () => {
        await signInToSavedHomes('source-home');
        const update: WorkerUpdateV1 = {
            v: 1, workerKind: 'execution_run', workerId: 'worker', ownerState: 'succeeded', wake: 'finished',
            headline: 'Worker report', result: 'Ready for review', canInspect: false,
            deliverables: [
                { kind: 'check_outcome', name: 'Focused tests', outcome: 'passed' },
                { kind: 'pull_request', url: 'https://example.test/pull/4' },
                { kind: 'preview_url', url: 'https://preview.example.test/change' },
                { kind: 'screenshot', artifactId: '11111111-1111-4111-8111-111111111111' },
            ],
            deviations: 'Used the existing fixture.', nextStep: 'Review the preview.',
        };
        const screen = await renderScreen(
            <DestinationInstanceHost tabId="closed-evidence" ref={{ kind: 'session', params: { id: 'lead', serverId: 'source-home' } }}
                pathname="/session/lead" focused visible navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
                <AppSessionTranscriptSourceProvider sessionId="lead" serverId="source-home">
                    <WorkerUpdateCard update={update} serverId="source-home" />
                </AppSessionTranscriptSourceProvider>
            </DestinationInstanceHost>,
        );

        expect(screen.getTextContent()).toContain('Focused tests');
        expect(screen.getTextContent()).toContain('#4');
        expect(screen.getTextContent()).toContain('preview.example.test');
        expect(screen.getTextContent()).toContain('Used the existing fixture.');
        expect(screen.getTextContent()).toContain('Review the preview.');
        expect(readerBoundaries.fetch).not.toHaveBeenCalled();
        expect(readerBoundaries.machineRpc).not.toHaveBeenCalled();
    });

    it('opens each kept result at the version that came back, and says why another one was not kept', async () => {
        await signInToSavedHomes('source-home');
        const push = vi.fn();
        const update: WorkerUpdateV1 = {
            v: 1, workerKind: 'session', workerId: 'worker', ownerState: 'published', wake: 'published',
            headline: 'Worker report', result: 'Ready for review', canInspect: true,
            deliverables: [
                { kind: 'artifact', artifactId: 'page', bodyVersion: 1, title: 'Sale page', mime: 'text/html', sourcePath: 'sale/index.html' },
                WorkerDeliverableReferenceV1Schema.parse({
                    kind: 'artifact', artifactId: 'prices', bodyVersion: 3, mime: 'text/plain', sourcePath: 'out/prices.csv',
                    notKept: { code: 'artifact_owner_mismatch' },
                }),
                { kind: 'workspace_file', sessionId: 'worker', path: '../private.txt', notKept: { code: 'permission_denied' } },
                { kind: 'workspace_file', sessionId: 'worker', path: 'film.mp4', notKept: { code: 'download_too_large' } },
                { kind: 'workspace_file', sessionId: 'worker', path: 'report.md', notKept: { code: 'filesystem_identity_custody_unavailable' } },
            ],
        };
        const screen = await renderScreen(
            <DestinationInstanceHost tabId="deliverables" ref={{ kind: 'session', params: { id: 'lead', serverId: 'source-home' } }}
                pathname="/session/lead" focused visible navigation={{ push, replace: () => {}, back: () => {} }}>
                <AppSessionTranscriptSourceProvider sessionId="lead" serverId="source-home">
                    <WorkerUpdateCard update={update} serverId="source-home" />
                </AppSessionTranscriptSourceProvider>
            </DestinationInstanceHost>,
        );
        await pressTestInstanceAsync(screen.findHostByTestId('worker-deliverables-all'));
        expect(screen.getTextContent()).toContain('Sale page');
        expect(screen.getTextContent()).toContain('prices.csv');
        expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.notKept.somebodyElse'));
        expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.notKept.tooLarge'));
        expect(screen.findHostByTestId('worker-deliverable:4:problem')?.props.children).toBe(t('sessionWork.cameBack.notKept.requesterCheckout'));
        expect(screen.getTextContent()).toContain('Ready for review');
        expect(screen.findHostByTestId('worker-deliverable:1:problem')?.props.children).toBe(t('sessionWork.cameBack.notKept.notYours'));

        await pressTestInstanceAsync(screen.findHostByTestId('worker-deliverable:0'));
        await pressTestInstanceAsync(screen.findHostByTestId('worker-deliverable:1'));
        expect(push.mock.calls.map(([href]) => href)).toEqual([
            artifactViewRoute('page', { serverId: 'source-home', bodyVersion: 1 }),
            artifactViewRoute('prices', { serverId: 'source-home', bodyVersion: 3 }),
        ]);
        expect(cardReads()).toEqual([workerNameRead]);
    });
});

describe('WorkerUpdateCard hosted navigation', () => {
    // Each lead is the person's own chat, as the transcript that shows the card holds it.
    beforeEach(() => act(() => storage.getState().applySessions([
        ['parent', 'server'], ['lead', 'server'], ['parent-0', 'server-0'], ['parent-1', 'server-1'],
    ].map(([id, serverId]) => createSessionFixture({ id, serverId })))));

    beforeEach(() => signInToSavedHomes('server', 'source-home', 'server-0', 'server-1'));

    it('opens a workspace reference through the source Home file route without a separate card read', async () => {
        const push = vi.fn();
        const update: WorkerUpdateV1 = {
            v: 1, workerKind: 'session', workerId: 'worker', ownerState: 'published',
            wake: 'published', headline: 'Worker report', canInspect: false,
            deliverables: [{ kind: 'workspace_file', sessionId: 'worker', path: 'docs/result.md' }],
        };
        const screen = await renderScreen(
            <DestinationInstanceHost tabId="file-reference" ref={{ kind: 'session', params: { id: 'lead', serverId: 'source-home' } }}
                pathname="/session/lead" focused visible navigation={{ push, replace: () => {}, back: () => {} }}>
                <AppSessionTranscriptSourceProvider sessionId="lead" serverId="source-home">
                    <WorkerUpdateCard update={update} serverId="source-home" />
                </AppSessionTranscriptSourceProvider>
            </DestinationInstanceHost>,
        );

        await act(async () => { await screen.findHostByTestId('worker-deliverable:0')?.props.onPress(); });

        expect(push).toHaveBeenCalledWith(buildScopedSessionRouteHref({
            sessionId: 'worker', serverId: 'source-home', suffix: '/file', query: { path: 'docs/result.md' },
        }));
        expect(cardReads()).toEqual([workerNameRead]);
        expect(readerBoundaries.machineRpc).not.toHaveBeenCalled();
    });

    it('reads a Run\'s structured result as its named fields', async () => {
        const update: WorkerUpdateV1 = {
            v: 1, workerKind: 'workflow_run', workerId: 'run-1', ownerState: 'succeeded', wake: 'finished', headline: 'Finished',
            result: JSON.stringify({ filesChanged: 3, summary: 'Release notes drafted' }), canInspect: false,
        };
        const screen = await renderScreen(
            <DestinationInstanceHost tabId="tab" ref={{ kind: 'session', params: { id: 'lead', serverId: 'server' } }}
                pathname="/session/lead" focused visible
                navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
                <AppSessionTranscriptSourceProvider sessionId="lead" serverId="server">
                    <WorkerUpdateCard update={update} serverId="server" />
                </AppSessionTranscriptSourceProvider>
            </DestinationInstanceHost>,
        );
        expect(screen.getTextContent()).toContain('Release notes drafted');
        expect(screen.getTextContent()).not.toContain('{');
        const found = projectWorkerUpdateFindText(update).find(block => block.id === 'structured-worker-result');
        expect(found?.text).toMatch(/files ?changed/i);
        // A value cut in the middle can't be read; the card says it is cut and the Run has it whole.
        const cut = projectWorkerUpdateFindText({ ...update, result: '{"summary":"Release no', truncated: true });
        expect(cut.map(block => block.id)).not.toContain('structured-worker-result');
    });

    it('names the model as the App does, and by its id only when nothing names it', () => {
        const engine = (modelId: string) => projectWorkerUpdateFindText({ v: 1, workerKind: 'session', workerId: 'worker', ownerState: 'settled', wake: 'finished',
            headline: 'Done', canInspect: true, engine: { agentId: 'claude', modelId } }).find(block => block.id === 'structured-worker-engine')?.text;
        const known = findBundledModelName('claude-opus-5-6');
        expect(known).toBeTruthy();
        expect(engine('claude-opus-5-6')).toContain(known);
        expect(engine('claude-opus-5-6')).not.toContain('claude-opus-5-6');
        expect(engine('nobody-names-this')).toContain('nobody-names-this');
    });

    it('reads a reviewing Session\'s structured answer as the overview the reviewer wrote', () => {
        const answer = {
            reviewOutcome: 'complete', summary: 'One small issue.', overviewMarkdown: 'The formula is right. One build file should not be committed.',
            findings: [{ id: 'F1', title: 'Do not commit bytecode', severity: 'nit', category: 'maintainability', summary: 'A build file was added.' }],
            questions: [], assumptions: [],
        };
        const update: WorkerUpdateV1 = {
            v: 1, workerKind: 'session', workerId: 'reviewer', ownerState: 'settled', wake: 'finished',
            headline: 'Review finished', result: JSON.stringify(answer), canInspect: true,
        };
        const result = (value: WorkerUpdateV1) => projectWorkerUpdateFindText(value).find(block => block.id === 'structured-worker-result')?.text;
        expect(result(update)).toBe(answer.overviewMarkdown);
        expect(result({ ...update, result: update.result!.slice(0, 90), truncated: true })).toBeUndefined();
        expect(result({ ...update, result: 'Done. [Notes](notes.md)' })).toBe('Done. [Notes](notes.md)');
    });

    it.each(['execution_run', 'session'] as const)('folds a long answer of a %s, keeps what stands around it, and tells the chat before it moves', async (workerKind) => {
        const answer = { v: 1, workerId: 'worker', wake: 'finished', headline: 'Checked every file',
            result: 'Line of the answer.\n\n'.repeat(80), truncated: true, canInspect: false } as const;
        const update: WorkerUpdateV1 = workerKind === 'session' ? { ...answer, workerKind, ownerState: 'settled' }
            : { ...answer, workerKind, ownerState: 'succeeded' };
        const moves: string[] = [];
        const store = createTranscriptFindRowStore();
        const screen = await renderScreen(<TranscriptRowLayoutMutationProvider value={(move) => { moves.push(move.reason); }}>
            <TranscriptFindProvider store={store}><StructuredFindMessageProvider messageId="report"><DestinationInstanceHost tabId="lead" ref={{ kind: 'session', params: { id: 'lead', serverId: 'server' } }}
                pathname="/session/lead" focused visible navigation={{ push: () => {}, replace: () => {}, back: () => {} }}><AppSessionTranscriptSourceProvider sessionId="lead" serverId="server">
                <WorkerUpdateCard update={update} />
            </AppSessionTranscriptSourceProvider></DestinationInstanceHost></StructuredFindMessageProvider></TranscriptFindProvider>
        </TranscriptRowLayoutMutationProvider>);
        const measure = async (height: number) => {
            const body = screen.findByTestId('worker-update-result.body');
            const measured = body!.findAll((node) => typeof node.props.onLayout === 'function')[0]!;
            await act(async () => { measured.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 600, height } } }); });
        };
        const fold = () => screen.findByTestId('worker-update-result.fold');
        try {
            // An answer that fits is drawn whole, with nothing to press.
            await measure(90);
            expect(fold()).toBeNull();
            await measure(2_255);
            expect(fold()?.props.accessibilityState?.expanded ?? fold()?.props['aria-expanded']).toBe(false);
            expect(screen.getTextContent()).toContain('session.returnedAnswer.showMore');
            expect(screen.findByTestId('worker-update-truncated')).not.toBeNull();
            expect(moves).toEqual([]);
            await screen.pressByTestIdAsync('worker-update-result.fold');
            expect(screen.getTextContent()).toContain('session.returnedAnswer.showLess');
            expect(moves).toEqual(['open-to-read']);
            await screen.pressByTestIdAsync('worker-update-result.fold');
            expect(screen.getTextContent()).toContain('session.returnedAnswer.showMore');
            expect(moves).toEqual(['open-to-read', 'collapse']);
            // Find in this chat steps to a word below the fold: the answer opens there.
            await act(async () => { store.publish(new Map([['report', { blocks: [{ id: 'structured-worker-result', sourceRanges: [{ start: 40, end: 44, current: true }] }],
                reveal: { blockId: 'structured-worker-result', requestId: 1 } }]])); });
            expect(screen.getTextContent()).toContain('session.returnedAnswer.showLess');
        } finally { await screen.unmount(); }
    });

    it('replaces only the default result with supplied findings while retaining the card and inspection', async () => {
        const update: WorkerUpdateV1 = {
            v: 1, workerKind: 'session', workerId: 'review-worker', ownerState: 'settled',
            wake: 'finished', headline: 'Finished', result: 'Default summary', canInspect: true,
            transcriptPointer: { kind: 'session', sessionId: 'review-worker' },
        };
        const card = (children?: React.ReactNode) => (
            <DestinationInstanceHost tabId="review-tab" ref={{ kind: 'session', params: { id: 'parent', serverId: 'server' } }}
                pathname="/session/parent" focused visible
                navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
                <AppSessionTranscriptSourceProvider sessionId="parent" serverId="server">
                    <WorkerUpdateCard update={update} serverId="server">{children}</WorkerUpdateCard>
                </AppSessionTranscriptSourceProvider>
            </DestinationInstanceHost>
        );
        const screen = await renderScreen(card());
        expect(screen.getTextContent()).toContain('Default summary');

        await act(async () => { screen.update(card(<Text testID="review-findings">Finding details</Text>)); });

        expect(screen.findHostByTestId('review-findings')?.props.children).toBe('Finding details');
        expect(screen.findAllHostsByTestId('worker-update-result')).toHaveLength(0);
        expect(screen.findAllHostsByTestId('worker-update:review-worker')).toHaveLength(1);
        expect(screen.findAllHostsByTestId('worker-update-inspect')).toHaveLength(1);
    });

    it('heads the card with the worker, its state word, kind and age, and never shows raw ids', async () => {
        const update: WorkerUpdateV1 = {
            v: 1, workerKind: 'session', workerId: 'sess_raw_worker_7f3', ownerState: 'settled',
            wake: 'finished', engine: { agentId: 'happier.agent.custom-acp/custom-acp', modelId: 'opus-5.5' },
            headline: 'Support runbook for retries', result: 'Runbook **drafted and published** in `runbook.md`.', canInspect: true,
            transcriptPointer: { kind: 'session', sessionId: 'sess_raw_worker_7f3', seq: 4127 },
        };
        const screen = await renderScreen(
            <DestinationInstanceHost tabId="tab" ref={{ kind: 'session', params: { id: 'lead', serverId: 'server' } }}
                pathname="/session/lead" focused visible
                navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
                <AppSessionTranscriptSourceProvider sessionId="lead" serverId="server">
                    <WorkerUpdateCard update={update} serverId="server" at={Date.now() - 12 * 60_000}
                        facts={<Text testID="worker-fact">#2490</Text>} />
                </AppSessionTranscriptSourceProvider>
            </DestinationInstanceHost>,
        );

        expect(screen.findHostByTestId('worker-update-title')?.props.children).toBe('Support runbook for retries');
        expect(screen.findHostByTestId('worker-update-state')?.props.children).toBe('sessionWork.workerUpdate.state.finished');
        expect(screen.findHostByTestId('worker-update-kind')?.props.children).toBe('sessionWork.kinds.session ·\u00A0time.compactAge.minutes(count=12)');
        // The result is the worker's own Markdown, so its marks are the renderer's, never read as text.
        expect(screen.findAllByType(MarkdownView).map(view => view.props.markdown)).toEqual(['Runbook **drafted and published** in `runbook.md`.']);
        expect(screen.findHostByTestId('worker-update-footer')).toBeTruthy();
        expect(screen.findAllHostsByTestId('worker-fact')).toHaveLength(1);
        expect(screen.findAllHostsByTestId('worker-update-inspect')).toHaveLength(1);
        expect(screen.findAllHostsByTestId('worker-update-pointer')).toHaveLength(0);
        expect(screen.getTextContent()).not.toContain('sess_raw_worker_7f3');
        expect(screen.getTextContent()).not.toContain('4127');
        expect(screen.getTextContent()).toContain('crews.customAgent');
        expect(screen.getTextContent()).not.toContain('happier.agent');
    });

    it.each([
        { workerKind: 'execution_run', ownerState: 'succeeded', kind: 'sessionWork.kinds.backgroundRun' },
        { workerKind: 'workflow_run', ownerState: 'succeeded', kind: 'sessionWork.kinds.workflowRun' },
    ] as const)('names a $workerKind by its kind, not its id', async ({ workerKind, ownerState, kind }) => {
        const update = {
            v: 1, workerKind, workerId: 'run_raw_91c', ownerState, wake: 'finished',
            headline: 'Second opinion', result: 'Agrees.', canInspect: false,
            transcriptPointer: workerKind === 'workflow_run'
                ? { kind: 'workflow_run', runId: 'run_raw_91c' }
                : { kind: 'execution_run', sessionId: 'lead', runId: 'run_raw_91c' },
        } as WorkerUpdateV1;
        const screen = await renderScreen(
            <DestinationInstanceHost tabId="kind-tab" ref={{ kind: 'session', params: { id: 'lead', serverId: 'server' } }}
                pathname="/session/lead" focused visible navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
                <AppSessionTranscriptSourceProvider sessionId="lead" serverId="server">
                    <WorkerUpdateCard update={update} serverId="server" />
                </AppSessionTranscriptSourceProvider>
            </DestinationInstanceHost>,
        );

        expect(screen.findHostByTestId('worker-update-kind')?.props.children).toBe(kind);
        expect(screen.findHostByTestId('worker-update-title')?.props.children).toBe('Second opinion');
        expect(screen.getTextContent()).not.toContain('run_raw_91c');
    });

    it('opens each worker pointer through its containing destination rather than another tab', async () => {
        const pushes = [vi.fn(), vi.fn()];
        const screen = await renderScreen(<>
            {pushes.map((push, index) => {
                const update: WorkerUpdateV1 = {
                    v: 1, workerKind: 'session', workerId: `child-${index}`, ownerState: 'settled',
                    wake: 'finished', headline: 'Finished', result: 'Result', canInspect: true,
                    transcriptPointer: { kind: 'session', sessionId: `child-${index}` },
                };
                return <DestinationInstanceHost key={index} tabId={`tab-${index}`}
                    ref={{ kind: 'session', params: { id: `parent-${index}`, serverId: `server-${index}` } }}
                    pathname={`/session/parent-${index}`} focused={index === 0} visible
                    navigation={{ push, replace: () => {}, back: () => {} }}>
                    <AppSessionTranscriptSourceProvider sessionId={`parent-${index}`} serverId={`server-${index}`}>
                        <WorkerUpdateCard update={update} serverId={`server-${index}`} />
                    </AppSessionTranscriptSourceProvider>
                </DestinationInstanceHost>;
            })}
        </>);
        const actions = screen.findAllHostsByTestId('worker-update-inspect');
        expect(actions).toHaveLength(2);
        await act(async () => { actions.forEach((node) => node.props.onPress()); });
        pushes.forEach((push, index) => expect(push).toHaveBeenCalledWith(buildScopedSessionRouteHref({
            sessionId: `child-${index}`, serverId: `server-${index}`,
        })));
    });
});

describe('WorkerUpdateCard why / delivery line', () => {
    it('names the routes that matched, then how the receiver accepted it, and says nothing when unknown', () => {
        expect(describeWorkerFollowLine([{ kind: 'relation', relation: 'manager' }, { kind: 'rule' }], { status: 'next_turn', reason: null }))
            .toBe('sessionWork.workerFollow.manager · sessionWork.workerFollow.rule · sessionWork.workerFollow.nextTurn');
        // A held or muted reason wins over a status: the receiver did not take it in yet.
        expect(describeWorkerFollowLine([{ kind: 'relation', relation: 'follower' }], { status: 'queued', reason: 'muted' }))
            .toBe('sessionWork.workerFollow.follower · sessionWork.workerFollow.muted');
        // Unknown delivery is not promoted to a claim; no route and no delivery shows no line.
        expect(describeWorkerFollowLine([{ kind: 'rule' }], { status: null, reason: null })).toBe('sessionWork.workerFollow.rule');
        expect(describeWorkerFollowLine(undefined, undefined)).toBeNull();
    });
});
