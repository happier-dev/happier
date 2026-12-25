import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { settingsParse } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storage';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { projectSourceOwnerShareIdV1 } from '@happier-dev/protocol/artifacts/artifactProjectSourceV1';
import type { ItemShareAudienceV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { SourceFinishSharingRow } = await import('./SourceFinishSharingRow');
const { createProjectSourcesController } = await import('./projectSourcesController');
const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
const { isItemShareRecorded, recordItemShare } = await import('@/sync/ops/teams/shareRecordTransport');
const original = storage.getState();
afterEach(() => { standardCleanup(); storage.setState(original, true); vi.unstubAllGlobals(); });

const team: ItemShareAudienceV1 = { accountIds: [], teamIds: ['studio'], groupIds: [] };
const button = 'projects.sources.detail.finishSharing.action';

/** A Project that belongs to the Studio Team as the Home says it, and what the person's own record says about it. */
async function project(recorded: (accountId: string) => ItemShareAudienceV1 | null, use: (view: Readonly<{
    screen: Awaited<ReturnType<typeof renderScreen>>; patches: unknown[]; reads: () => number; recordsTeam: () => Promise<boolean>;
}>) => Promise<void>) {
    const kv = createAccountKvHttpFixture();
    const patches: unknown[] = [];
    let revision = 1;
    const account = await createSecretSettingsTestHarness({ mode: 'e2ee',
        settings: settingsParse({ actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'projects.sources.update': ['ui'] } } }),
        handleRequest: async (path, init) => {
            if (path.startsWith('/v1/kv')) return await kv.handleFetch(`https://home.test${path}`, init) ?? null;
            if (!path.startsWith('/v1/projects/sources/shop')) return null;
            if (init?.method === 'PATCH') { patches.push(JSON.parse(String(init.body)).patch); revision += 1; }
            return Response.json({ ok: true, canManage: true, source: { id: 'shop', revision, name: 'Shop',
                owner: { kind: 'team', teamId: 'studio' }, audience: [], createdByAccountId: 'account-a' } });
        } });
    const id = projectSourceOwnerShareIdV1('shop');
    const audience = recorded(account.scope.accountId);
    if (audience) await recordItemShare(account.scope, 'artifact', { id, audience });
    const controller = createProjectSourcesController(account.scope, createFrontDoorActionExecute());
    try {
        await controller.select('shop');
        const source = controller.getSnapshot().current;
        if (!source) throw new Error('Expected the Project');
        const before = kv.readRequests().length;
        const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}><SourceFinishSharingRow
            controller={controller} source={source} teamName={teamId => teamId === 'studio' ? 'Studio' : null} busy={false} /></InjectedAuthProvider>);
        await use({ screen, patches, reads: () => kv.readRequests().length - before,
            recordsTeam: () => isItemShareRecorded(account.scope, 'artifact', id, team) });
    } finally { standardCleanup(); controller.dispose(); await account.dispose(); }
}

describe('Finish sharing a Project with its Team', () => {
    it('offers it while the person\'s record still calls the Project theirs, and one press records the Team', () => project(
        accountId => ({ accountIds: [accountId], teamIds: [], groupIds: [] }), async ({ screen, patches, recordsTeam }) => {
            await vi.waitFor(() => expect(screen.findByTestId(button)).not.toBeNull());
            expect(patches).toEqual([]);
            expect(await recordsTeam()).toBe(false);
            await screen.pressByTestIdAsync(button);
            await vi.waitFor(() => expect(screen.findByTestId(button)).toBeNull());
            expect(patches).toEqual([{ owner: { kind: 'team', teamId: 'studio' } }]);
            expect(await recordsTeam()).toBe(true);
        }));

    it.each([['names the Team', team], ['has no entry', null]] as const)('offers nothing while the record %s', (_name, recorded) => project(
        () => recorded, async ({ screen, reads }) => {
            await vi.waitFor(() => expect(reads()).toBeGreaterThan(0));
            await new Promise(resolve => setTimeout(resolve, 50));
            expect(screen.findByTestId(button)).toBeNull();
        }));
});
