import * as React from 'react';
import { View } from 'react-native';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// The Session's own view is a whole screen with its own tests.
vi.mock('@/components/sessions/panes/SessionInPane', () => ({ SessionInPane: () => <View testID="session-content" /> }));

const homes = createHomeGovernanceHarness();
const boundary = { ...homes, request: createSessionReadBatchFetchBoundary(homes.request) };
installHomeGovernanceBoundaries(boundary);
installDisconnectedServerSocketBoundary();

const { getStorage } = await import('@/sync/domains/state/storage');
const initialStorage = getStorage().getState();
let runtime: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

beforeEach(async () => {
    await homes.reset();
    installHomeGovernanceBoundaries(boundary);
});

afterEach(async () => {
    await standardCleanup();
    await runtime?.dispose();
    runtime = undefined;
    getStorage().setState(initialStorage, true);
});

const CLAIM = { sessionId: 'task-worker' };
const PATH = '/v2/sessions/task-worker';
const TITLE = 'Salary review';

async function openTaskAs(accountId: string, metadata: object = { flavor: 'claude' }) {
    const serverUrl = 'https://task-agent-work.test';
    const serverId = await homes.addHome({ name: 'Home', accountId, serverUrl, currentAccount: true });
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    runtime = await restoreServerAccountForTest({ serverUrl, accountId, credentials, request: boundary.request });
    await vi.waitFor(() => expect(getStorage().getState().isDataReady).toBe(true));
    const { session } = createPlainSessionByIdResponseFixture(createSessionFixture({
        id: CLAIM.sessionId, serverId, access: createSessionAccessFixture(accountId === 'nora' ? 'owner' : 'view'),
        metadata: { path: '/shop', host: 'studio.local', machineId: 'studio', ...metadata, summary: { text: TITLE, updatedAt: 1 } },
    }));
    const { TaskAgentWork } = await import('./TaskAgentWork');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    return { serverId, open: { body: { session: { ...session, ownerAccountId: 'nora' } } },
        render: () => renderScreen(<InjectedAuthProvider credentials={credentials}><TaskAgentWork scope={{ serverId, accountId }} claim={CLAIM} /></InjectedAuthProvider>) };
}

it('shows an agent’s work to whoever may open its Session, and closes it without its title when they no longer may', async () => {
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const { serverId, open, render } = await openTaskAs('sam');
    homes.answer(serverId, PATH, open);
    const screen = await render();
    await vi.waitFor(() => expect(screen.findByTestId('task-person:live-screen')).not.toBeNull());
    // Whose account pays is the owner's own matter, as on the Session's page.
    expect(screen.getTextContent()).not.toContain('yourAccount');

    homes.answer(serverId, PATH, { status: 404, body: { error: 'Session not found' } });
    await act(async () => publishHomeAccountChange(serverId, [CLAIM.sessionId], { changeKinds: ['share'] }));
    await vi.waitFor(() => expect(screen.findByTestId('task-person:on-it')).not.toBeNull());
    expect(screen.findByTestId('task-person:live-screen')).toBeNull();
    expect(screen.findByTestId('task-agent-work:place')).toBeNull();
    expect(screen.getTextContent()).toContain('sessionWork.cameBack.person.agentOnIt');
    expect(screen.getTextContent()).not.toContain(TITLE);
});

const CLAUDE = 'happier.agent.claude/claude-subscription';
const OPENAI = 'happier.agent.codex/openai';
const account = (profileId: string) => ({ source: 'connected', selection: 'profile', profileId });
it.each([
    ['the agent’s own sign-in', 'claude', { [CLAUDE]: { source: 'native' } }, 'Claude'],
    ['a connected account of the agent’s own service', 'claude', { [CLAUDE]: account('work') }, 'Claude'],
    ['a connected account of another service', 'opencode', { [OPENAI]: account('work') }, 'OpenAI'],
    ['an agent without an account of its own', 'opencode', { [OPENAI]: { source: 'native' } }, null],
    ['a pool, where a Team may pay', 'claude', { [CLAUDE]: { source: 'connected', selection: 'group', groupId: 'pool', profileId: 'work' } }, null],
] as const)('names only the owner’s own account under their agent’s work: %s', async (_case, flavor, bindingsByServiceId, name) => {
    const { serverId, open, render } = await openTaskAs('nora', { flavor, connectedServices: { v: 2, bindingsByServiceId } });
    homes.answer(serverId, PATH, open);
    const screen = await render();
    await vi.waitFor(() => expect(screen.findByTestId('task-agent-work:place')).not.toBeNull());
    const line = screen.getTextContent(screen.findByTestId('task-agent-work:place')!);
    if (name === null) expect(line).toBe('studio.local');
    else expect(line).toMatch(new RegExp(`studio.local.*yourAccount.*${name}`, 'iu'));
});

it('says nothing about access while the Home doesn’t answer', async () => {
    const { serverId, render } = await openTaskAs('sam');
    homes.answer(serverId, PATH, { status: 503, body: { error: 'service_unavailable' } });
    const screen = await render();
    await vi.waitFor(() => expect(screen.getTextContent()).toBe(''));
    expect(screen.findByTestId('task-person:on-it')).toBeNull();
});
