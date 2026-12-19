import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Genuine third-party render boundary; these storage tests never render Markdown.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: (text: string) => [{ text, reveal: false }],
}));

import { createMachineFixture, createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import {
    resetServerProfilesRuntimeForTests,
    type ServerProfile,
} from '@/sync/domains/server/serverProfiles';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type {
    SessionDisplayIdentity,
    SessionMachineControlTarget,
} from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { storage } from '@/sync/domains/state/storageStore';
import * as storageSubscriptions from '@/sync/domains/state/storageSubscriptions';
import type { Machine, Session } from '@/sync/domains/state/storageTypes';

import {
    useSessionMachineControlTarget,
    useSessionMachineControlTargetState,
    useSessionMachineDisplayIdentity,
    useSessionMachineDisplayTarget,
    useSessionMachineTarget,
} from './useSessionMachineTarget';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const initialStorageState = storage.getInitialState();

const HOME_A_PROFILE: ServerProfile = {
    id: 'home-a',
    name: 'Home A',
    serverUrl: 'https://home-a.test',
    serverIdentityId: 'srv_home_a',
    legacyServerIds: ['legacy-home-a'],
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: 1,
};

const HOME_B_PROFILE: ServerProfile = {
    id: 'home-b',
    name: 'Home B',
    serverUrl: 'https://home-b.test',
    serverIdentityId: 'srv_home_b',
    createdAt: 2,
    updatedAt: 2,
    lastUsedAt: 2,
};

let nextTimestampMs = Date.now();

function makeMachine(
    id: string,
    displayName: string,
    active: boolean,
    overrides: Partial<Machine> = {},
): Machine {
    nextTimestampMs += 1;
    const now = nextTimestampMs;
    return createMachineFixture({
        id,
        presenceProtocolVersion: 1,
        seq: 1,
        active,
        activeAt: now,
        updatedAt: now,
        metadataVersion: 1,
        metadata: {
            host: `${id}.local`,
            platform: 'darwin',
            happyCliVersion: '1',
            happyHomeDir: '.happy',
            homeDir: `/Users/${id}`,
            displayName,
        },
        ...overrides,
    });
}

function makeSession(
    id: string,
    serverId: string,
    machineId: string,
    path: string,
    overrides: Partial<Session> = {},
): Session {
    nextTimestampMs += 1;
    const now = nextTimestampMs;
    return createSessionFixture({
        id,
        serverId,
        active: true,
        updatedAt: now,
        metadataVersion: 1,
        metadata: {
            machineId,
            path,
            host: `${machineId}.local`,
            homeDir: `/Users/${machineId}`,
            name: `Session ${id}`,
        },
        ...overrides,
    });
}

function seedHomeMachines(serverId: string, machines: Machine[]): void {
    storage.getState().applyMachines(machines, true, { sourceServerId: serverId });
    storage.getState().markMachineListSettled(serverId);
}

function publishHomeSessionRows(serverId: string, sessions: readonly Session[]): void {
    storage.getState().applyServerScopedSessionListRows(
        serverId,
        sessions.map((session) => buildSessionListRenderableFromSession(session)),
        { source: 'ordinary', mode: 'replace' },
    );
}

function installDeliveryCounter() {
    let all = 0;
    let targetStorage = 0;
    const origSubscribePaths = storageSubscriptions.subscribeStoragePaths;
    vi.spyOn(storageSubscriptions, 'subscribeStoragePaths').mockImplementation((paths, listener) => {
        const isPresenceOwnerWildcard = paths.some((path) => path[1] === 'machinePresenceById');
        return origSubscribePaths(paths, (event) => {
            if (event.kind === 'state') {
                all += 1;
                if (!isPresenceOwnerWildcard) {
                    targetStorage += 1;
                }
            }
            listener(event);
        });
    });
    return {
        get all() {
            return all;
        },
        get targetStorage() {
            return targetStorage;
        },
        reset() {
            all = 0;
            targetStorage = 0;
        },
    };
}

beforeEach(async () => {
    storage.setState(initialStorageState, true);
    await seedPersistedHomeProfilesForTests({
        profiles: [HOME_A_PROFILE, HOME_B_PROFILE],
        activeServerId: HOME_A_PROFILE.id,
    });
});

afterEach(async () => {
    await standardCleanup();
    vi.restoreAllMocks();
    resetServerProfilesRuntimeForTests();
    storage.setState(initialStorageState, true);
});

describe('useSessionMachineTarget Home-scoped storage subscriptions (mounted React.Profiler + 4 controls)', () => {
    it('scopes useSessionMachineDisplayIdentity and useSessionMachineDisplayTarget to the target Home with 0 foreign-Home deliveries/commits and 4 controls', async () => {
        storage.setState({ profileScope: { serverId: 'srv_home_a', accountId: 'acct-a' } });
        const machineA1 = makeMachine('m-a1', 'Alpha Box', true);
        const machineB1 = makeMachine('m-b1', 'Beta Box', true);
        const sessionA = makeSession('sess-a', 'srv_home_a', 'm-a1', '/Users/m-a1/repo-a');
        const sessionB = makeSession('sess-b', 'srv_home_b', 'm-b1', '/Users/m-b1/repo-b');
        seedHomeMachines('srv_home_a', [machineA1]);
        seedHomeMachines('srv_home_b', [machineB1]);
        publishHomeSessionRows('srv_home_a', [sessionA]);
        publishHomeSessionRows('srv_home_b', [sessionB]);

        const deliveryCounter = installDeliveryCounter();
        let identityCommits = 0;
        let targetCommits = 0;
        let latestIdentity: SessionDisplayIdentity = { machineId: '', basePath: '' };
        let latestDisplayTarget: { machineId: string; basePath: string } | null = null;

        const DisplayIdentityProbe = React.memo(function DisplayIdentityProbe(props: Readonly<{ sessionId: string; serverId: string }>) {
            latestIdentity = useSessionMachineDisplayIdentity(props.sessionId, props.serverId);
            return null;
        });

        const DisplayTargetProbe = React.memo(function DisplayTargetProbe(props: Readonly<{ sessionId: string; serverId: string }>) {
            latestDisplayTarget = useSessionMachineDisplayTarget(props.sessionId, props.serverId);
            return null;
        });

        const renderHarness = (sessionId: string, serverId: string) => (
            <>
                <React.Profiler id="display-identity" onRender={() => { identityCommits += 1; }}>
                    <DisplayIdentityProbe sessionId={sessionId} serverId={serverId} />
                </React.Profiler>
                <React.Profiler id="display-target" onRender={() => { targetCommits += 1; }}>
                    <DisplayTargetProbe sessionId={sessionId} serverId={serverId} />
                </React.Profiler>
            </>
        );

        const screen = await renderScreen(renderHarness('sess-a', 'home-a'));
        try {
            expect(latestIdentity).toEqual({ machineId: 'm-a1', basePath: '/Users/m-a1/repo-a' });
            expect(latestDisplayTarget).toEqual({ machineId: 'm-a1', basePath: '/Users/m-a1/repo-a' });

            // 1. Foreign-Home machine heartbeats + foreign-Home session-list row updates -> 0 deliveries & 0 commits
            deliveryCounter.reset();
            identityCommits = 0;
            targetCommits = 0;
            for (let step = 1; step <= 10; step += 1) {
                await act(async () => {
                    storage.getState().applyMachines([
                        makeMachine('m-b1', `Beta Box ${step}`, true, {
                            seq: step + 1,
                            metadataVersion: step + 1,
                            daemonStateVersion: step + 1,
                        }),
                    ], false, { sourceServerId: 'srv_home_b' });
                    publishHomeSessionRows('srv_home_b', [
                        makeSession('sess-b', 'srv_home_b', 'm-b1', `/Users/m-b1/repo-b-${step}`, {
                            seq: step + 1,
                            metadataVersion: step + 1,
                        }),
                    ]);
                });
            }
            expect(deliveryCounter.all).toBe(0);
            expect(identityCommits).toBe(0);
            expect(targetCommits).toBe(0);
            expect(latestIdentity).toEqual({ machineId: 'm-a1', basePath: '/Users/m-a1/repo-a' });
            expect(latestDisplayTarget).toEqual({ machineId: 'm-a1', basePath: '/Users/m-a1/repo-a' });

            // 2. Positive control: same-Home target machine replacement + path change commits immediately
            const machineA2 = makeMachine('m-a2', 'Alpha Box Renamed', true, { seq: 1 });
            await act(async () => {
                storage.getState().applyMachines([
                    makeMachine('m-a1', 'Alpha Box', true, {
                        seq: 2,
                        metadataVersion: 2,
                        replacedByMachineId: 'm-a2',
                    }),
                    machineA2,
                ], false, { sourceServerId: 'srv_home_a' });
            });
            expect(identityCommits).toBeGreaterThanOrEqual(1);
            expect(targetCommits).toBeGreaterThanOrEqual(1);
            expect(latestIdentity).toEqual({ machineId: 'm-a2', basePath: '/Users/m-a1/repo-a' });
            expect(latestDisplayTarget).toEqual({ machineId: 'm-a2', basePath: '/Users/m-a1/repo-a' });

            identityCommits = 0;
            targetCommits = 0;
            await act(async () => {
                publishHomeSessionRows('srv_home_a', [
                    makeSession('sess-a', 'srv_home_a', 'm-a2', '/Users/m-a2/repo-a-v2', {
                        seq: 2,
                        metadataVersion: 2,
                    }),
                ]);
            });
            expect(identityCommits).toBeGreaterThanOrEqual(1);
            expect(targetCommits).toBeGreaterThanOrEqual(1);
            expect(latestIdentity).toEqual({ machineId: 'm-a2', basePath: '/Users/m-a2/repo-a-v2' });
            expect(latestDisplayTarget).toEqual({ machineId: 'm-a2', basePath: '/Users/m-a2/repo-a-v2' });

            // 3. Switch sessionId / serverId to non-active Home B: detaches cleanly from Home A (including active state.machines)
            await screen.update(renderHarness('sess-b', 'home-b'));
            expect(latestIdentity).toEqual({ machineId: 'm-b1', basePath: '/Users/m-b1/repo-b-10' });
            expect(latestDisplayTarget).toEqual({ machineId: 'm-b1', basePath: '/Users/m-b1/repo-b-10' });

            deliveryCounter.reset();
            identityCommits = 0;
            targetCommits = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    storage.getState().applyMachines([
                        makeMachine('m-a2', `Retired Alpha ${step}`, true, {
                            seq: 10 + step,
                            metadataVersion: 10 + step,
                            daemonStateVersion: 10 + step,
                        }),
                    ], false, { sourceServerId: 'srv_home_a' });
                    publishHomeSessionRows('srv_home_a', [
                        makeSession('sess-a', 'srv_home_a', 'm-a2', `/Users/m-a2/retired-${step}`, {
                            seq: 10 + step,
                            metadataVersion: 10 + step,
                        }),
                    ]);
                });
            }
            expect(deliveryCounter.all).toBe(0);
            expect(identityCommits).toBe(0);
            expect(targetCommits).toBe(0);

            // 4. Canonical deleteSession + foreign-Home churn while deleted + re-seed recovery
            identityCommits = 0;
            targetCommits = 0;
            await act(async () => {
                storage.getState().deleteSession('sess-b', 'home-b');
            });
            expect(identityCommits).toBeGreaterThanOrEqual(1);
            expect(targetCommits).toBeGreaterThanOrEqual(1);
            expect(latestIdentity).toEqual({ machineId: '', basePath: '' });
            expect(latestDisplayTarget).toBeNull();

            deliveryCounter.reset();
            identityCommits = 0;
            targetCommits = 0;
            await act(async () => {
                storage.getState().applyMachines([
                    makeMachine('m-a2', 'Foreign While Deleted', true, { seq: 30, metadataVersion: 30 }),
                ], false, { sourceServerId: 'srv_home_a' });
                publishHomeSessionRows('srv_home_a', [
                    makeSession('sess-a', 'srv_home_a', 'm-a2', '/Users/m-a2/foreign-while-deleted', {
                        seq: 30,
                        metadataVersion: 30,
                    }),
                ]);
            });
            expect(deliveryCounter.all).toBe(0);
            expect(identityCommits).toBe(0);
            expect(targetCommits).toBe(0);

            await act(async () => {
                publishHomeSessionRows('srv_home_b', [
                    makeSession('sess-b', 'srv_home_b', 'm-b1', '/Users/m-b1/repo-b-recovered', {
                        seq: 40,
                        metadataVersion: 40,
                    }),
                ]);
            });
            expect(identityCommits).toBeGreaterThanOrEqual(1);
            expect(targetCommits).toBeGreaterThanOrEqual(1);
            expect(latestIdentity).toEqual({ machineId: 'm-b1', basePath: '/Users/m-b1/repo-b-recovered' });
            expect(latestDisplayTarget).toEqual({ machineId: 'm-b1', basePath: '/Users/m-b1/repo-b-recovered' });
        } finally {
            await screen.unmount();
        }
    });

    it('scopes useSessionMachineTarget, useSessionMachineControlTarget, and useSessionMachineControlTargetState to exact Home keys with 0 foreign-Home deliveries/commits and 4 controls', async () => {
        storage.setState({ profileScope: { serverId: 'srv_home_a', accountId: 'acct-a' } });
        const machineA1 = makeMachine('m-a1', 'Alpha Box', true);
        const machineB1 = makeMachine('m-b1', 'Beta Box', true);
        const sessionA = makeSession('sess-a', 'srv_home_a', 'm-a1', '/Users/m-a1/repo-a');
        const sessionB = makeSession('sess-b', 'srv_home_b', 'm-b1', '/Users/m-b1/repo-b');
        seedHomeMachines('srv_home_a', [machineA1]);
        seedHomeMachines('srv_home_b', [machineB1]);
        publishHomeSessionRows('srv_home_a', [sessionA]);
        publishHomeSessionRows('srv_home_b', [sessionB]);

        const deliveryCounter = installDeliveryCounter();
        let targetCommits = 0;
        let controlCommits = 0;
        let stateCommits = 0;
        let latestTarget: { machineId: string; basePath: string } | null = null;
        let latestControlTarget: SessionMachineControlTarget | null = null;
        let latestControlState: ReturnType<typeof useSessionMachineControlTargetState> = { status: 'loading' };

        const TargetProbe = React.memo(function TargetProbe(props: Readonly<{ sessionId: string; serverId: string; nullTarget?: boolean }>) {
            const target = React.useMemo(
                () => (props.nullTarget ? null : { serverId: props.serverId, sessionId: props.sessionId }),
                [props.nullTarget, props.serverId, props.sessionId],
            );
            latestTarget = useSessionMachineTarget(target);
            return null;
        });

        const ControlTargetProbe = React.memo(function ControlTargetProbe(props: Readonly<{ sessionId: string; serverId: string }>) {
            latestControlTarget = useSessionMachineControlTarget(props.sessionId, props.serverId);
            return null;
        });

        const ControlStateProbe = React.memo(function ControlStateProbe(props: Readonly<{ sessionId: string; serverId: string }>) {
            latestControlState = useSessionMachineControlTargetState(props.sessionId, props.serverId);
            return null;
        });

        const renderHarness = (sessionId: string, serverId: string, nullTarget = false) => (
            <>
                <React.Profiler id="machine-target" onRender={() => { targetCommits += 1; }}>
                    <TargetProbe sessionId={sessionId} serverId={serverId} nullTarget={nullTarget} />
                </React.Profiler>
                <React.Profiler id="control-target" onRender={() => { controlCommits += 1; }}>
                    <ControlTargetProbe sessionId={sessionId} serverId={serverId} />
                </React.Profiler>
                <React.Profiler id="control-target-state" onRender={() => { stateCommits += 1; }}>
                    <ControlStateProbe sessionId={sessionId} serverId={serverId} />
                </React.Profiler>
            </>
        );

        const screen = await renderScreen(renderHarness('sess-a', 'home-a'));
        try {
            expect(latestTarget).toEqual({ machineId: 'm-a1', basePath: '/Users/m-a1/repo-a' });
            expect(latestControlTarget).toEqual({ machineId: 'm-a1', basePath: '/Users/m-a1/repo-a', confidence: 'reachable' });
            expect(latestControlState).toEqual({ status: 'ready', machineId: 'm-a1', basePath: '/Users/m-a1/repo-a', confidence: 'reachable' });

            // 1a. Foreign-Home session-list row updates -> 0 total store deliveries & 0 commits
            deliveryCounter.reset();
            targetCommits = 0;
            controlCommits = 0;
            stateCommits = 0;
            for (let step = 1; step <= 10; step += 1) {
                await act(async () => {
                    publishHomeSessionRows('srv_home_b', [
                        makeSession('sess-b', 'srv_home_b', 'm-b1', `/Users/m-b1/repo-b-${step}`, {
                            seq: step + 1,
                            metadataVersion: step + 1,
                        }),
                    ]);
                });
            }
            expect(deliveryCounter.all).toBe(0);
            expect(targetCommits).toBe(0);
            expect(controlCommits).toBe(0);
            expect(stateCommits).toBe(0);

            // 1b. Foreign-Home machine heartbeats -> 0 target-hook store deliveries & 0 commits
            deliveryCounter.reset();
            for (let step = 1; step <= 10; step += 1) {
                await act(async () => {
                    storage.getState().applyMachines([
                        makeMachine('m-b1', `Beta Box ${step}`, step % 2 === 0, {
                            seq: step + 1,
                            metadataVersion: step + 1,
                            daemonStateVersion: step + 1,
                        }),
                    ], false, { sourceServerId: 'srv_home_b' });
                });
            }
            expect(deliveryCounter.targetStorage).toBe(0);
            expect(targetCommits).toBe(0);
            expect(controlCommits).toBe(0);
            expect(stateCommits).toBe(0);

            // Restore m-b1 online for Control 3
            await act(async () => {
                storage.getState().applyMachines([
                    makeMachine('m-b1', 'Beta Box Live', true, { seq: 20, metadataVersion: 20 }),
                ], false, { sourceServerId: 'srv_home_b' });
            });

            // 2. Positive control: same-Home target offline transition + machine replacement commit with exact updated result
            targetCommits = 0;
            controlCommits = 0;
            stateCommits = 0;
            await act(async () => {
                storage.getState().applyMachines([
                    makeMachine('m-a1', 'Alpha Box', false, { seq: 2 }),
                ], false, { sourceServerId: 'srv_home_a' });
            });
            expect(targetCommits).toBeGreaterThanOrEqual(1);
            expect(controlCommits).toBeGreaterThanOrEqual(1);
            expect(stateCommits).toBeGreaterThanOrEqual(1);
            expect(latestTarget).toBeNull();
            expect(latestControlTarget).toEqual({ machineId: 'm-a1', basePath: '/Users/m-a1/repo-a', confidence: 'metadata_direct' });
            expect(latestControlState).toEqual({ status: 'ready', machineId: 'm-a1', basePath: '/Users/m-a1/repo-a', confidence: 'metadata_direct' });

            targetCommits = 0;
            controlCommits = 0;
            stateCommits = 0;
            const machineA2 = makeMachine('m-a2', 'Alpha Box Replaced', true, { seq: 1 });
            await act(async () => {
                storage.getState().applyMachines([
                    makeMachine('m-a1', 'Alpha Box', false, {
                        seq: 3,
                        metadataVersion: 2,
                        replacedByMachineId: 'm-a2',
                    }),
                    machineA2,
                ], false, { sourceServerId: 'srv_home_a' });
            });
            expect(targetCommits).toBeGreaterThanOrEqual(1);
            expect(controlCommits).toBeGreaterThanOrEqual(1);
            expect(stateCommits).toBeGreaterThanOrEqual(1);
            expect(latestTarget).toEqual({ machineId: 'm-a2', basePath: '/Users/m-a1/repo-a' });
            expect(latestControlTarget).toEqual({ machineId: 'm-a2', basePath: '/Users/m-a1/repo-a', confidence: 'reachable' });
            expect(latestControlState).toEqual({ status: 'ready', machineId: 'm-a2', basePath: '/Users/m-a1/repo-a', confidence: 'reachable' });

            // 3. Switch sessionId / serverId to non-active Home B + empty/null target detachment
            await screen.update(renderHarness('sess-b', 'home-b'));
            expect(latestTarget).toEqual({ machineId: 'm-b1', basePath: '/Users/m-b1/repo-b-10' });
            expect(latestControlTarget).toEqual({ machineId: 'm-b1', basePath: '/Users/m-b1/repo-b-10', confidence: 'reachable' });
            expect(latestControlState).toEqual({ status: 'ready', machineId: 'm-b1', basePath: '/Users/m-b1/repo-b-10', confidence: 'reachable' });

            deliveryCounter.reset();
            targetCommits = 0;
            controlCommits = 0;
            stateCommits = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    publishHomeSessionRows('srv_home_a', [
                        makeSession('sess-a', 'srv_home_a', 'm-a2', `/Users/m-a2/retired-${step}`, {
                            seq: 10 + step,
                            metadataVersion: 10 + step,
                        }),
                    ]);
                });
            }
            expect(deliveryCounter.all).toBe(0);
            expect(targetCommits).toBe(0);
            expect(controlCommits).toBe(0);
            expect(stateCommits).toBe(0);

            deliveryCounter.reset();
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    storage.getState().applyMachines([
                        makeMachine('m-a2', `Retired Alpha ${step}`, true, {
                            seq: 10 + step,
                            metadataVersion: 10 + step,
                            daemonStateVersion: 10 + step,
                        }),
                    ], false, { sourceServerId: 'srv_home_a' });
                });
            }
            expect(deliveryCounter.targetStorage).toBe(0);
            expect(targetCommits).toBe(0);
            expect(controlCommits).toBe(0);
            expect(stateCommits).toBe(0);

            // Empty / null target detaches all subscriptions (0 total deliveries)
            await screen.update(renderHarness('', 'home-b', true));
            expect(latestTarget).toBeNull();
            expect(latestControlTarget).toBeNull();
            expect(latestControlState).toEqual({ status: 'loading' });

            deliveryCounter.reset();
            targetCommits = 0;
            controlCommits = 0;
            stateCommits = 0;
            await act(async () => {
                storage.getState().applyMachines([
                    makeMachine('m-b1', 'Beta While Detached', true, { seq: 25, metadataVersion: 25 }),
                ], false, { sourceServerId: 'srv_home_b' });
                publishHomeSessionRows('srv_home_b', [
                    makeSession('sess-b', 'srv_home_b', 'm-b1', '/Users/m-b1/repo-b-detached', {
                        seq: 25,
                        metadataVersion: 25,
                    }),
                ]);
            });
            expect(deliveryCounter.all).toBe(0);
            expect(targetCommits).toBe(0);
            expect(controlCommits).toBe(0);
            expect(stateCommits).toBe(0);

            // Re-attach to Home B session
            await screen.update(renderHarness('sess-b', 'home-b'));
            expect(latestTarget).toEqual({ machineId: 'm-b1', basePath: '/Users/m-b1/repo-b-detached' });

            // 4. Canonical deleteSession + foreign-Home churn while deleted + re-seed recovery
            targetCommits = 0;
            controlCommits = 0;
            stateCommits = 0;
            await act(async () => {
                storage.getState().deleteSession('sess-b', 'home-b');
            });
            expect(targetCommits).toBeGreaterThanOrEqual(1);
            expect(controlCommits).toBeGreaterThanOrEqual(1);
            expect(stateCommits).toBeGreaterThanOrEqual(1);
            expect(latestTarget).toBeNull();
            expect(latestControlTarget).toBeNull();
            expect(latestControlState).toEqual({ status: 'loading' });

            deliveryCounter.reset();
            targetCommits = 0;
            controlCommits = 0;
            stateCommits = 0;
            await act(async () => {
                storage.getState().applyMachines([
                    makeMachine('m-a2', 'Foreign After Delete', true, { seq: 40, metadataVersion: 40 }),
                ], false, { sourceServerId: 'srv_home_a' });
                publishHomeSessionRows('srv_home_a', [
                    makeSession('sess-a', 'srv_home_a', 'm-a2', '/Users/m-a2/foreign-after-delete', {
                        seq: 40,
                        metadataVersion: 40,
                    }),
                ]);
            });
            expect(deliveryCounter.all).toBe(0);
            expect(targetCommits).toBe(0);
            expect(controlCommits).toBe(0);
            expect(stateCommits).toBe(0);

            await act(async () => {
                publishHomeSessionRows('srv_home_b', [
                    makeSession('sess-b', 'srv_home_b', 'm-b1', '/Users/m-b1/repo-b-recovered', {
                        seq: 50,
                        metadataVersion: 50,
                    }),
                ]);
            });
            expect(targetCommits).toBeGreaterThanOrEqual(1);
            expect(controlCommits).toBeGreaterThanOrEqual(1);
            expect(stateCommits).toBeGreaterThanOrEqual(1);
            expect(latestTarget).toEqual({ machineId: 'm-b1', basePath: '/Users/m-b1/repo-b-recovered' });
            expect(latestControlTarget).toEqual({ machineId: 'm-b1', basePath: '/Users/m-b1/repo-b-recovered', confidence: 'reachable' });
            expect(latestControlState).toEqual({ status: 'ready', machineId: 'm-b1', basePath: '/Users/m-b1/repo-b-recovered', confidence: 'reachable' });
        } finally {
            await screen.unmount();
        }
    });
});
