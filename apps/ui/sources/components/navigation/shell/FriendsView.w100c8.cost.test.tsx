import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSessionFixture, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import type { UserProfile } from '@/sync/domains/social/friendTypes';
import type { Session } from '@/sync/domains/state/storageTypes';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';

installSettingsViewCommonModuleMocks({ storage: 'real' });
vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/platform/responsive')>(),
    useDeviceType: () => 'phone',
}));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

// Shown rows ask the Session list for their titles.
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storageStore');
const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { FriendsView } = await import('./FriendsView');
// The page loads its phone line on demand; loaded here, it belongs to the mount.
await import('./PhoneMainTabLine');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');

const previous = storage.getState();

async function waitForMountSettle(serverId: string, getCommitCount: () => number): Promise<void> {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 40));
        // The mount asks the Home about itself; that answer still belongs to the mount.
        await getServerFeaturesSnapshot({ serverId });
    });
    let previousCount = -1;
    for (let attempt = 0; attempt < 6; attempt += 1) {
        await flushHookEffects({ cycles: 2 });
        const currentCount = getCommitCount();
        if (currentCount === previousCount) return;
        previousCount = currentCount;
    }
}

const peopleProfiles = [
    { id: 'friend-alice', name: 'Alice Adams', username: 'alice' },
    { id: 'friend-bob', name: 'Bob Brown', username: 'bob' },
    { id: 'friend-carol', name: 'Carol Clark', username: 'carol' },
].map(person => ({ ...person, firstName: '', lastName: null, avatar: null, bio: null, status: 'none', publicKey: null, badges: [] } satisfies UserProfile));

function buildSeedSessions(serverId: string, myId: string): Record<string, Session> {
    const sessions: Record<string, Session> = {};
    for (let index = 0; index < 50; index += 1) {
        const id = `own-session-${index}`;
        const updatedAt = 500 + index;
        sessions[id] = createSessionFixture({
            id,
            serverId,
            // Mix explicit own owner (`owner === myId`) and absent foreign owner (`owner: undefined`).
            owner: index < 25 ? myId : undefined,
            updatedAt,
            activeAt: updatedAt,
            active: index % 2 === 0,
            thinking: false,
            presence: 'online',
            metadata: {
                name: `Own Session ${index}`,
                path: `/work/own-${index}`,
                host: 'tester.local',
            },
        });
    }
    sessions['shared-alpha'] = createSessionFixture({
        id: 'shared-alpha',
        serverId,
        ownerAccountId: 'friend-alice',
        updatedAt: 2000,
        activeAt: 2000,
        metadata: {
            name: 'Shared Alpha',
            path: '/shared/alpha',
            host: 'friend-alice.local',
        },
    });
    sessions['shared-beta'] = createSessionFixture({
        id: 'shared-beta',
        serverId,
        ownerAccountId: 'friend-bob',
        updatedAt: 1500,
        activeAt: 1500,
        metadata: {
            name: 'Shared Beta',
            path: '/shared/beta',
            host: 'friend-bob.local',
        },
    });
    return sessions;
}

describe('FriendsView W100C-8 shared-sessions selector cost & parity', () => {
    let serverId = '';

    beforeEach(async () => {
        await homes.reset();
        serverId = await homes.addHome({
            name: 'People Cost Home',
            serverUrl: 'https://people-cost.test',
            accountId: 'viewer',
        });
        await homes.selectHomes([serverId]);
        storage.setState({
            isDataReady: true,
            profile: { ...previous.profile, id: 'viewer' },
            profileScope: { serverId, accountId: 'viewer' },
            users: Object.fromEntries(peopleProfiles.map(person => [person.id, person])),
            sessions: buildSeedSessions(serverId, 'viewer'),
        });
    });

    afterEach(async () => {
        standardCleanup();
        storage.setState(previous, true);
        await homes.reset();
    });

    it('triggers 0 FriendsView re-renders across 20 own-session mutations and 1 re-render per shared-session update, add, or remove', async () => {
        const renderPhases: string[] = [];
        const onRender: React.ProfilerOnRenderCallback = (_id, phase) => {
            renderPhases.push(phase);
        };

        const screen = await renderScreen(
            <InjectedAuthProvider credentials={null}>
                <React.Profiler id="FriendsView" onRender={onRender}>
                    <FriendsView />
                </React.Profiler>
            </InjectedAuthProvider>,
        );
        await waitForMountSettle(serverId, () => renderPhases.length);

        const initialText = screen.getTextContent();
        expect(initialText).toContain('Shared Alpha');
        expect(initialText).toContain('Alice Adams');
        expect(initialText).toContain('Shared Beta');
        expect(initialText).toContain('Bob Brown');
        expect(initialText).not.toContain('Own Session 0');

        const rendersBeforeOwnMutations = renderPhases.length;

        // Apply 20 unrelated own-session mutations across both `owner === myId` (0..24) and
        // `owner === undefined` (25..49) own sessions (heartbeats, status, thinking, metadata/title).
        for (let tick = 0; tick < 20; tick += 1) {
            const targetIndex = tick < 10 ? tick : 25 + (tick - 10);
            const targetId = `own-session-${targetIndex}`;
            const current = storage.getState().sessions[targetId]!;
            const nextTs = 3000 + tick * 10;
            const nextSession: Session = {
                ...current,
                seq: current.seq + 1,
                updatedAt: nextTs,
                activeAt: nextTs,
                active: tick % 3 !== 0,
                thinking: tick % 2 === 0,
                thinkingAt: tick % 2 === 0 ? nextTs : 0,
                presence: tick % 4 === 0 ? nextTs : 'online',
                metadata: tick % 5 === 0
                    ? {
                        ...current.metadata!,
                        name: `Own Session ${targetIndex} Stream ${tick}`,
                    }
                    : current.metadata,
            };
            await act(async () => {
                storage.getState().applySessions([nextSession]);
            });
        }

        const ownMutationRenders = renderPhases.length - rendersBeforeOwnMutations;

        // Apply 1 shared-session update (rename + timestamp bump).
        const rendersBeforeSharedUpdate = renderPhases.length;
        const currentSharedAlpha = storage.getState().sessions['shared-alpha']!;
        await act(async () => {
            storage.getState().applySessions([{
                ...currentSharedAlpha,
                seq: currentSharedAlpha.seq + 1,
                updatedAt: 5000,
                activeAt: 5000,
                metadata: {
                    ...currentSharedAlpha.metadata!,
                    name: 'Shared Alpha Updated',
                },
            }]);
        });
        const sharedUpdateRenders = renderPhases.length - rendersBeforeSharedUpdate;

        const updatedText = screen.getTextContent();
        expect(updatedText).toContain('Shared Alpha Updated');
        expect(updatedText).not.toMatch(/Shared Alpha(?! Updated)/);
        expect(updatedText).toContain('Shared Beta');

        // Apply 1 shared-session add with newest updatedAt.
        const rendersBeforeSharedAdd = renderPhases.length;
        await act(async () => {
            storage.getState().applySessions([
                createSessionFixture({
                    id: 'shared-gamma',
                    serverId,
                    ownerAccountId: 'friend-carol',
                    updatedAt: 6000,
                    activeAt: 6000,
                    metadata: {
                        name: 'Shared Gamma',
                        path: '/shared/gamma',
                        host: 'friend-carol.local',
                    },
                }),
            ]);
        });
        const sharedAddRenders = renderPhases.length - rendersBeforeSharedAdd;

        const afterAddText = screen.getTextContent();
        expect(afterAddText).toContain('Shared Gamma');
        expect(afterAddText.indexOf('Shared Gamma')).toBeLessThan(afterAddText.indexOf('Shared Alpha Updated'));
        expect(afterAddText.indexOf('Shared Alpha Updated')).toBeLessThan(afterAddText.indexOf('Shared Beta'));

        // Apply 1 shared-session remove.
        const rendersBeforeSharedRemove = renderPhases.length;
        await act(async () => {
            const { ['shared-beta']: _removed, ...remaining } = storage.getState().sessions;
            storage.setState({ sessions: remaining });
        });
        const sharedRemoveRenders = renderPhases.length - rendersBeforeSharedRemove;

        const afterRemoveText = screen.getTextContent();
        expect(afterRemoveText).toContain('Shared Gamma');
        expect(afterRemoveText).toContain('Shared Alpha Updated');
        expect(afterRemoveText).not.toContain('Shared Beta');

        console.info(
            `[W100C-8 METRICS] ownSessions=50 sharedSessions=2 ownMutations=20 ownMutationRenders=${ownMutationRenders} sharedUpdateRenders=${sharedUpdateRenders} sharedAddRenders=${sharedAddRenders} sharedRemoveRenders=${sharedRemoveRenders}`,
        );

        expect(ownMutationRenders).toBe(0);
        expect(sharedUpdateRenders).toBe(1);
        expect(sharedAddRenders).toBe(1);
        expect(sharedRemoveRenders).toBe(1);
    });

    it('triggers 0 FriendsView re-renders when a shared session streams without changing rendered fields or order', async () => {
        const renderPhases: string[] = [];
        const onRender: React.ProfilerOnRenderCallback = (_id, phase) => {
            renderPhases.push(phase);
        };

        const screen = await renderScreen(
            <InjectedAuthProvider credentials={null}>
                <React.Profiler id="FriendsView" onRender={onRender}>
                    <FriendsView />
                </React.Profiler>
            </InjectedAuthProvider>,
        );
        await waitForMountSettle(serverId, () => renderPhases.length);

        const rendersBeforeStreaming = renderPhases.length;
        for (let tick = 0; tick < 5; tick += 1) {
            const current = storage.getState().sessions['shared-alpha']!;
            const nextTs = 2100 + tick * 10;
            await act(async () => {
                storage.getState().applySessions([{
                    ...current,
                    seq: current.seq + 1,
                    updatedAt: nextTs,
                    activeAt: nextTs,
                    thinking: tick % 2 === 0,
                    thinkingAt: tick % 2 === 0 ? nextTs : 0,
                }]);
            });
        }
        const sharedStreamingRenders = renderPhases.length - rendersBeforeStreaming;
        console.info(`[W100C-8 STREAMING] sharedStreamingTicks=5 sharedStreamingRenders=${sharedStreamingRenders}`);

        expect(sharedStreamingRenders).toBe(0);
        expect(screen.getTextContent()).toContain('Shared Alpha');
        expect(screen.getTextContent()).toContain('Shared Beta');
    });

    it('reads one batch for 50 received Sessions from three owners and keeps omitted profiles unnamed', async () => {
        const path = '/v1/user/profiles';
        homes.answer(serverId, `POST ${path}`, { body: { users: peopleProfiles.slice(0, 2) } });
        const sessions = Object.fromEntries(Array.from({ length: 50 }, (_, index) => {
            const id = `received-${index}`;
            return [id, createSessionFixture({ id, serverId, ownerAccountId: peopleProfiles[index % 3]!.id,
                accessLevel: 'edit', metadata: { name: `Received Session ${index}`, host: 'tester.local', path: '/shared' } })];
        }));
        storage.setState({ sessions: {}, sessionListRowsByServerId: {}, users: {} });
        storage.getState().applyServerScopedSessionListRows(
            serverId,
            Object.values(sessions).map(session => buildSessionListRenderableFromSession(session)),
            { source: 'ordinary', mode: 'replace' },
        );
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><FriendsView /></InjectedAuthProvider>);
        try {
            await vi.waitFor(() => {
                const text = screen.getTextContent();
                expect(text).toContain('Alice Adams');
                expect(text).toContain('Bob Brown');
                expect(text).toContain('Received Session 2');
                expect(text).not.toContain('Carol Clark');
            });
            await flushHookEffects({ cycles: 2 });
            expect(homes.requestsFor(path).map(request => request.input)).toEqual([
                { ids: ['friend-alice', 'friend-bob', 'friend-carol'] },
            ]);
        } finally { await screen.unmount(); }
    });
});
