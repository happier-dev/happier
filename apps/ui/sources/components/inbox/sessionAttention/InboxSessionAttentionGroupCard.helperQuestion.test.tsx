import React from 'react';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import { buildRunScopedExecutionPermissionRequestId } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { serveSessionActionHome } from '@/dev/testkit/harness/sessionActionHome';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { storage } from '@/sync/domains/state/storageStore';
import { listPendingSessionRequests } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { subscribeRunningExecutionRunRoster } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import { t } from '@/text';
import { InboxSessionAttentionGroupCard } from './InboxSessionAttentionGroupCard';

const routerPush = vi.hoisted(() => vi.fn());
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routerPush } }).module);

// The question's form loads when it is first shown; loading it here keeps that out of the tests' own waits.
await import('@/components/tools/renderers/core/_registry');

const SESSION_ID = 'release-week';
const SESSION = 'Release week';
const PICTURES = 'Prepare the pictures';
const PRICES = 'Check the prices';
const ofRun = (runId: string) => buildRunScopedExecutionPermissionRequestId({ runId, controllerOccurrenceId: 'one', providerRequestId: 'question' });
/** Two short choices are answered on the row itself; three open the full form. */
const asks = (question: string, choices: number) => ({ tool: 'AskUserQuestion', kind: 'user_action' as const, createdAt: 1, turnId: 'turn-1',
    questionV1: { mode: 'wait' as const, type: 'decision' as const, lasting: false },
    arguments: { questions: [{ id: 'q', question, selection: 'single', required: true, options: Array.from({ length: choices }, (_, index) => (
        { id: `o${index}`, label: `Choice ${index}`, description: `What choice ${index} leads to` })) }] } });
const asksOf = (name: string) => t('tools.askUserQuestion.trayAsks', { name });

let home: Awaited<ReturnType<typeof serveSessionActionHome>>;
beforeEach(async () => {
    routerPush.mockClear();
    home = await serveSessionActionHome({ homes: [{ key: 'a', serverUrl: 'https://home-a.example.test', accountId: 'alice', profile: { name: 'Alice' } }], route: () => undefined });
});
afterEach(async () => {
    await standardCleanup();
    await home.dispose();
});

async function renderCard(place: 'page' | 'popover' | 'overview', requests: Readonly<Record<string, ReturnType<typeof asks>>>) {
    const serverId = home.homes.a!.id;
    const now = Date.now();
    const session = createSessionFixture({ id: SESSION_ID, serverId, active: true, presence: 'online', activeAt: now, updatedAt: now, encryptionMode: 'plain',
        metadata: { path: '/work', host: 'computer', name: SESSION }, agentState: AgentStateSchema.parse({ requests }) });
    storage.getState().applySessions([session]);
    const run = (runId: string, title: string) => ExecutionRunPublicStateSchema.parse({ runId, callId: runId, sidechainId: runId, status: 'running',
        startedAtMs: 1, backendTarget: { kind: 'builtInAgent', agentId: 'opencode' }, permissionMode: 'read_only', retentionPolicy: 'resumable',
        runClass: 'bounded', ioMode: 'streaming', intent: 'delegate', display: { title } });
    onTestFinished(subscribeRunningExecutionRunRoster({ serverId, sessionId: SESSION_ID }, () => {},
        async () => [run('run-1', PICTURES), run('run-2', PRICES)]));
    const card = <InboxSessionAttentionGroupCard session={session} requestSession={session} serverId={serverId} identityDisplay="none" connected
        placeInHeader={place === 'overview'} permissionRequests={[]} userActionRequests={listPendingSessionRequests(session, [])} />;
    return renderScreen(<AppPaneProvider>{place === 'page' ? <ItemList><ItemGroup>{card}</ItemGroup></ItemList> : card}</AppPaneProvider>);
}
/** Where each asker's line stands, in reading order. */
function readingOrder(text: string, parts: readonly string[]) {
    return parts.map(part => ({ part, at: text.indexOf(part) })).sort((a, b) => a.at - b.at).map(({ part, at }) => at < 0 ? `missing: ${part}` : part);
}

it.each([['on the row itself', 2], ['in the full form', 3]] as const)(
    'names each helper above its own question and leaves the Session’s own question to its row (%s)', async (_, choices) => {
        const screen = await renderCard('page', {
            own: asks('Ship on Friday?', choices), [ofRun('run-1')]: asks('Which picture first?', choices), [ofRun('run-2')]: asks('Round the prices?', choices),
        });
        const order = [SESSION, t('tools.askUserQuestion.trayWaits'), 'Ship on Friday?', asksOf(PICTURES), 'Which picture first?', asksOf(PRICES), 'Round the prices?'];
        await vi.waitFor(() => expect(readingOrder(screen.getTextContent(), order)).toEqual(order), { timeout: 20_000 });
        expect(screen.getTextContent()).not.toContain(asksOf(SESSION));
    });

it('names the helper on the card of the narrow Inbox too', async () => {
    const screen = await renderCard('popover', { [ofRun('run-2')]: asks('Round the prices?', 3) });
    await vi.waitFor(() => expect(screen.findByTestId('user-action-prompt-card.waits.asker')?.props.children).toBe(PRICES));
    expect(screen.getTextContent()).toContain(SESSION);
});

it('names the helper on a Project’s Overview and opens its Session from there', async () => {
    const screen = await renderCard('overview', { [ofRun('run-1')]: asks('Which picture first?', 3) });
    await vi.waitFor(() => expect(screen.findByTestId('user-action-prompt-card.waits.asker')?.props.children).toBe(PICTURES));
    expect(screen.getTextContent()).toContain(SESSION);
    await screen.pressByTestIdAsync('inbox.session_attention.asker_session');
    expect(routerPush).toHaveBeenCalledWith(`/session/${SESSION_ID}?serverId=${home.homes.a!.id}`);
});

it('keeps naming the Session for its own Agent’s question on a Project’s Overview', async () => {
    const screen = await renderCard('overview', { own: asks('Ship on Friday?', 3) });
    expect(screen.findByTestId('user-action-prompt-card.waits.asker')?.props.children).toBe(SESSION);
    expect(screen.findByTestId('inbox.session_attention.asker_session')).toBeNull();
});
