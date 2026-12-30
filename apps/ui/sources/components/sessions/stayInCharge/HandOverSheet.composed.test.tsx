import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { Modal } from '@/modal';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import { PENDING_INPUT_PROTOCOL_VERSION_V5 } from '@happier-dev/protocol/clientCompatibility/primitives';

installDisconnectedServerSocketBoundary();
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

import { HandOverSheet } from './HandOverSheet';

let account: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
let previous: ReturnType<ReturnType<typeof getStorage>['getState']>;
const moved = new Map<string, unknown>();
const told: unknown[] = [];

beforeEach(async () => {
    await loadSyncSingletonForTests();
    previous = getStorage().getState();
    retireActiveServerAccountScopeLifetime();
    moved.clear();
    told.length = 0;
    vi.mocked(Modal.show).mockClear();
    const request = createSessionReadBatchFetchBoundary(async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v1/features' || path === '/v1/features/authenticated') {
            const features = createRootLayoutFeaturesResponse();
            features.capabilities.session.pendingInput = { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 };
            return Response.json(features);
        }
        if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: 'account_a' });
        const helper = /^\/v1\/sessions\/(page|tests)\/manager$/.exec(path)?.[1];
        if (helper) {
            const input = JSON.parse(String(init?.body)) as { managerSessionId: string };
            moved.set(helper, input);
            return Response.json({ ok: true, sessionId: helper, managerSessionId: input.managerSessionId, attachedAt: 1 });
        }
        if (path === '/v2/sessions/next-lead/pending' && init?.method === 'POST') {
            const body = JSON.parse(String(init.body)) as { localId: string; requestedAction: unknown; content: unknown };
            told.push(body.content);
            return Response.json({ requestedAction: body.requestedAction, pending: { localId: body.localId }, didWrite: true });
        }
        const stored = getStorage().getState().sessions[path.split('/').at(-1)!];
        return Response.json(path.startsWith('/v2/sessions/') && stored ? createPlainSessionByIdResponseFixture(stored) : {});
    });
    account = await restoreServerAccountForTest({ serverUrl: 'https://hand-over.test', accountId: 'account_a', request });
    getStorage().setState({ profileScope: { serverId: account.home.id, accountId: 'account_a' }, sessions: Object.fromEntries(
        [createSessionFixture({ id: 'lead', serverId: account.home.id }), createSessionFixture({ id: 'next-lead', serverId: account.home.id, accessLevel: 'edit' }),
            ...['page', 'tests'].map(id => createSessionFixture({ id, serverId: account.home.id, manager: { sessionId: 'lead' } }))].map(session => [session.id, session])) });
});
afterEach(async () => { standardCleanup(); await account?.dispose(); retireActiveServerAccountScopeLifetime(); getStorage().setState(previous, true); });

it('hands every helper over and tells the new lead after one press, without asking again for each helper', async () => {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the Account of this chat');
    const screen = await renderScreen(<HandOverSheet sessionId="lead" title="Gift cards" agentId="claude" lifetime={lifetime} onClose={vi.fn()} setChrome={vi.fn()}
        helpers={[{ key: 'page', title: 'Page' }, { key: 'tests', title: 'Tests' }]} />, {
        wrapper: ({ children }) => <InjectedAuthProvider credentials={null}>{children}</InjectedAuthProvider>,
    });
    await screen.pressByTestIdAsync('hand-over-choose');
    const chooser = vi.mocked(Modal.show).mock.calls.at(-1)?.[0].props as {
        selectSessions: (sessions: readonly unknown[]) => readonly unknown[]; onSelectSession: (choice: { sessionId: string }) => void;
    };
    await act(async () => { chooser.selectSessions([getStorage().getState().sessions['next-lead']]); chooser.onSelectSession({ sessionId: 'next-lead' }); });
    vi.mocked(Modal.show).mockClear();
    const chrome = screen.root.findByType(HandOverSheet).props.setChrome as ReturnType<typeof vi.fn>;
    const footer = await renderScreen(chrome.mock.calls.at(-1)![0].footer);
    await footer.pressByTestIdAsync('hand-over-go');
    await vi.waitFor(() => expect([...moved.keys()].sort()).toEqual(['page', 'tests']));
    expect([...moved.values()]).toEqual(Array(2).fill(expect.objectContaining({ managerSessionId: 'next-lead', expectedManagerSessionId: 'lead' })));
    await vi.waitFor(() => expect(told).toHaveLength(1));
    expect(Modal.show).not.toHaveBeenCalled();
});
