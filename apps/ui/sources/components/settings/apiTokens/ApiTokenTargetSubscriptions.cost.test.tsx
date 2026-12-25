import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { AccountApiTokenSummaryV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';
import { createMachineFixture, createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSettingsViewCommonModuleMocks } from '../settingsViewTestHelpers';

const tokenId = '22222222-2222-4222-8222-222222222222';
installSettingsViewCommonModuleMocks({
    storage: 'real',
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ params: { tokenId } }).module;
    },
});
installDisconnectedServerSocketBoundary();
const {
    apiTokenReadWireFixture,
    createApiTokenSettingsControllerHarness,
    disposeApiTokenSettingsControllerHarnesses,
} = await import('./apiTokenSettingsControllerTestHarness');

afterEach(async () => {
    await standardCleanup();
    await disposeApiTokenSettingsControllerHarnesses();
});

/** A Session publication reaches both the open records and this Home's list, which token pages name targets from. */
function publishSessions(storage: typeof import('@/sync/domains/state/storageStore').storage, sessions: ReturnType<typeof createSessionFixture>[]) {
    storage.getState().applySessions(sessions);
    storage.getState().applyServerScopedSessionListRows(storage.getState().profileScope!.serverId, sessions, { source: 'rowOnly', mode: 'append' });
}

describe('API token target subscription cost contracts', () => {
    it('keeps ApiTokenDetailScreen quiet on unrelated Session updates and granted Session streaming ticks', async () => {
        const token = AccountApiTokenSummaryV1Schema.parse(apiTokenReadWireFixture({
            tokenId,
            label: 'Scoped session token',
            displayPrefix: 'hap_v1_22222222',
            createdAt: '2026-09-06T00:00:00.000Z',
            lastUsedAt: null,
            expiresAt: null,
            hasEncryptionAccess: false,
            hasUnattendedTeamAccess: false,
            grant: {
                ...API_TOKEN_FULL_GRANT_V1,
                targets: { sessions: ['granted-session'], machines: ['granted-machine'] },
            },
            parentTokenId: null,
            activeChildCount: 0,
            embedConfig: null,
        }));
        const harness = await createApiTokenSettingsControllerHarness({ mode: 'plain', rows: [token] });
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { ApiTokenSettingsScope } = await import('./collection/ApiTokenSettingsScope');
        const { ApiTokenDetailScreen } = await import('./ApiTokenDetailScreen');

        const grantedMachine = createMachineFixture({
            id: 'granted-machine',
            metadata: { ...createMachineFixture().metadata!, displayName: 'Granted workstation' },
        });
        const grantedSession = createSessionFixture({
            id: 'granted-session',
            updatedAt: 2_000,
            seq: 1,
            thinking: false,
            metadata: { ...createSessionFixture().metadata!, name: 'Granted session', machineId: 'granted-machine' },
        });
        const otherSession = createSessionFixture({
            id: 'other-session',
            updatedAt: 1_000,
            seq: 1,
            thinking: false,
            metadata: { ...createSessionFixture().metadata!, name: 'Unrelated session', machineId: 'granted-machine' },
        });
        await React.act(async () => {
            storage.getState().applyMachines([grantedMachine]);
            publishSessions(storage, [grantedSession, otherSession]);
        });

        let commits = 0;
        const screen = await renderScreen(
            <React.Profiler id="detail-sessions" onRender={() => { commits += 1; }}>
                <ApiTokenSettingsScope controller={harness.controller}>
                    <ApiTokenDetailScreen />
                </ApiTokenSettingsScope>
            </React.Profiler>,
        );
        await React.act(async () => { await harness.controller.refresh(); });
        expect(screen.getTextContent()).toContain('Granted session');
        expect(screen.getTextContent()).toContain('Granted workstation');

        const beforeUnrelated = commits;
        await React.act(async () => {
            publishSessions(storage, [{
                ...otherSession,
                seq: otherSession.seq + 1,
                updatedAt: otherSession.updatedAt + 500,
                metadataVersion: otherSession.metadataVersion + 1,
                metadata: { ...otherSession.metadata!, name: 'Renamed unrelated session' },
            }]);
        });
        expect(commits - beforeUnrelated).toBe(0);

        const beforeStreaming = commits;
        await React.act(async () => {
            publishSessions(storage, [{
                ...grantedSession,
                seq: grantedSession.seq + 1,
                thinking: true,
                activeAt: grantedSession.activeAt + 500,
            }]);
        });
        expect(commits - beforeStreaming).toBe(0);

        await React.act(async () => {
            publishSessions(storage, [{
                ...grantedSession,
                seq: grantedSession.seq + 2,
                metadataVersion: grantedSession.metadataVersion + 1,
                metadata: { ...grantedSession.metadata!, name: 'Renamed granted session' },
            }]);
        });
        expect(screen.getTextContent()).toContain('Renamed granted session');
    });

    it('does not subscribe ApiTokenGrantTargetsPicker to sessions or machines when targets is null ("All")', async () => {
        await createApiTokenSettingsControllerHarness();
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { ApiTokenGrantTargetsPicker } = await import('./grant/ApiTokenGrantEditor');

        const machine = createMachineFixture({
            id: 'picker-machine',
            metadata: { ...createMachineFixture().metadata!, displayName: 'Picker workstation' },
        });
        const session = createSessionFixture({
            id: 'picker-session',
            updatedAt: 2_000,
            seq: 1,
            metadata: { ...createSessionFixture().metadata!, name: 'Picker session', machineId: 'picker-machine' },
        });
        await React.act(async () => {
            storage.getState().applyMachines([machine]);
            publishSessions(storage, [session]);
        });

        let commits = 0;
        const allTargetsGrant = { ...API_TOKEN_FULL_GRANT_V1, targets: null };
        await renderScreen(
            <React.Profiler id="picker-all" onRender={() => { commits += 1; }}>
                <ApiTokenGrantTargetsPicker value={allTargetsGrant} onChange={() => undefined} />
            </React.Profiler>,
        );

        const before = commits;
        await React.act(async () => {
            publishSessions(storage, [{
                ...session,
                seq: session.seq + 1,
                metadataVersion: session.metadataVersion + 1,
                metadata: { ...session.metadata!, name: 'Renamed picker session' },
            }]);
            storage.getState().applyMachines([{
                ...machine,
                metadataVersion: machine.metadataVersion + 1,
                metadata: { ...machine.metadata!, displayName: 'Renamed picker workstation' },
            }]);
        });
        expect(commits - before).toBe(0);
    });

    it('offers no deleted cloud computer, and keeps one already chosen so it can be taken back', async () => {
        await createApiTokenSettingsControllerHarness();
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { ApiTokenGrantTargetsPicker } = await import('./grant/ApiTokenGrantEditor');
        const cloud = (id: string, state: 'absent' | 'asleep') => createMachineFixture({ id, active: false,
            managedInputRuntime: { nativeReady: false, wakeState: state === 'asleep' ? state : null, state } });
        await React.act(async () => {
            storage.getState().applyMachines([cloud('asleep', 'asleep'), cloud('deleted', 'absent'), cloud('deleted-chosen', 'absent')]);
        });
        const changes: string[][] = [];
        const screen = await renderScreen(<ApiTokenGrantTargetsPicker
            value={{ ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [], machines: ['deleted-chosen'] } }}
            onChange={next => changes.push(next.targets?.machines ?? [])} />);
        expect(screen.findByTestId('api-token-grant-machine:asleep')).not.toBeNull();
        expect(screen.findByTestId('api-token-grant-machine:deleted')).toBeNull();
        await screen.pressByTestIdAsync('api-token-grant-machine:deleted-chosen');
        expect(changes).toEqual([[]]);
    });

    it('keeps ApiTokenGrantTargetsPicker quiet on Session streaming ticks when specific targets are selected', async () => {
        await createApiTokenSettingsControllerHarness();
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { ApiTokenGrantTargetsPicker } = await import('./grant/ApiTokenGrantEditor');

        const machine = createMachineFixture({
            id: 'scoped-machine',
            metadata: { ...createMachineFixture().metadata!, displayName: 'Scoped workstation' },
        });
        const session = createSessionFixture({
            id: 'scoped-session',
            updatedAt: 2_000,
            seq: 1,
            thinking: false,
            metadata: { ...createSessionFixture().metadata!, name: 'Scoped session', machineId: 'scoped-machine' },
        });
        await React.act(async () => {
            storage.getState().applyMachines([machine]);
            publishSessions(storage, [session]);
        });

        let commits = 0;
        const scopedGrant = {
            ...API_TOKEN_FULL_GRANT_V1,
            targets: { sessions: ['scoped-session'], machines: ['scoped-machine'] },
        };
        const screen = await renderScreen(
            <React.Profiler id="picker-scoped" onRender={() => { commits += 1; }}>
                <ApiTokenGrantTargetsPicker value={scopedGrant} onChange={() => undefined} />
            </React.Profiler>,
        );
        expect(screen.getTextContent()).toContain('Scoped session');
        expect(screen.getTextContent()).toContain('Scoped workstation');

        const beforeStreaming = commits;
        await React.act(async () => {
            publishSessions(storage, [{
                ...session,
                seq: session.seq + 1,
                thinking: true,
                activeAt: session.activeAt + 500,
            }]);
        });
        expect(commits - beforeStreaming).toBe(0);

        await React.act(async () => {
            publishSessions(storage, [{
                ...session,
                seq: session.seq + 2,
                metadataVersion: session.metadataVersion + 1,
                metadata: { ...session.metadata!, name: 'Renamed scoped session' },
            }]);
        });
        expect(screen.getTextContent()).toContain('Renamed scoped session');
    });
});
