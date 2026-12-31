import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installSessionSubagentCommonModuleMocks } from '@/components/sessions/agents/sessionSubagentTestHelpers';
import type { ServerProfile } from '@/sync/domains/server/serverProfiles';
import type { Machine, Session } from '@/sync/domains/state/storageTypes';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

installSessionSubagentCommonModuleMocks({
    storage: () => vi.importActual<typeof import('@/sync/domains/state/storage')>('@/sync/domains/state/storage'),
});

// The storage mock above is chosen when its module first loads, so everything that reaches the store loads after it.
const {
    createMachineFixture,
    createRootLayoutFeaturesResponse,
    createSessionFixture,
    renderScreen,
    standardCleanup,
} = await import('@/dev/testkit');
const { seedPersistedHomeProfilesForTests } = await import('@/dev/testkit/fixtures/persistedHomeProfiles');
const { installDisconnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
const { listServerProfiles, resetServerProfilesRuntimeForTests } = await import('@/sync/domains/server/serverProfiles');
const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
installDisconnectedServerSocketBoundary();
const {
    primeServerFeaturesSnapshot,
    resetServerFeaturesClientForTests,
} = await import('@/sync/api/capabilities/serverFeaturesClient');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { storage } = await import('@/sync/domains/state/storage');
const storageSubscriptions = await import('@/sync/domains/state/storageSubscriptions');
const { useSessionWorkSourcesOwner } = await import('./sessionWorkSources');
import type { SessionWorkSources } from './sessionWorkSources';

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

const IDLE_AGENT_ACTIVITY = Object.freeze({
    entries: Object.freeze([]),
    subagents: Object.freeze([]),
}) as unknown as Parameters<typeof useSessionWorkSourcesOwner>[0]['agentActivity'];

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
    name: string,
    managerSessionId: string | null,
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
        manager: managerSessionId ? { sessionId: managerSessionId } : null,
        metadata: {
            machineId,
            path: `/Users/${machineId}/repo`,
            host: `${machineId}.local`,
            homeDir: `/Users/${machineId}`,
            name,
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
    const origSubscribePaths = storageSubscriptions.subscribeStoragePaths;
    vi.spyOn(storageSubscriptions, 'subscribeStoragePaths').mockImplementation((paths, listener) => {
        return origSubscribePaths(paths, (event) => {
            if (event.kind === 'state') {
                all += 1;
            }
            listener(event);
        });
    });
    return {
        get all() {
            return all;
        },
        reset() {
            all = 0;
        },
    };
}

beforeEach(async () => {
    resetServerFeaturesClientForTests();
    storage.setState(initialStorageState, true);
    await seedPersistedHomeProfilesForTests({
        profiles: [HOME_A_PROFILE, HOME_B_PROFILE],
        activeServerId: HOME_A_PROFILE.id,
    });
    const readyFeaturesSnapshot = {
        status: 'ready' as const,
        features: createRootLayoutFeaturesResponse({
            features: { workflows: { enabled: false } },
        }),
    };
    const serverIdsToPrime = new Set<string | undefined>([
        undefined,
        getActiveServerSnapshot().serverId || undefined,
        ...listServerProfiles().flatMap((profile) => [
            profile.id,
            ...(profile.serverIdentityId ? [profile.serverIdentityId] : []),
            ...(profile.legacyServerIds ?? []),
        ]),
        HOME_A_PROFILE.id,
        HOME_B_PROFILE.id,
        'srv_home_a',
        'srv_home_b',
    ]);
    for (const serverId of serverIdsToPrime) {
        primeServerFeaturesSnapshot({
            serverId,
            snapshot: readyFeaturesSnapshot,
            ttlMs: 60_000,
        });
    }
});

afterEach(async () => {
    await standardCleanup();
    vi.restoreAllMocks();
    resetServerFeaturesClientForTests();
    resetServerProfilesRuntimeForTests();
    storage.setState(initialStorageState, true);
});

describe('useSessionWorkSourcesOwner Home-scoped storage subscriptions (mounted React.Profiler + 4 controls)', () => {
    it('keeps Session Work panel at 0 deliveries/commits on foreign-Home relation, row, and machine churn and passes all 4 controls', async () => {
        storage.setState({ profileScope: { serverId: 'srv_home_a', accountId: 'acct-a' } });
        const leadMachineA = makeMachine('m-a-lead', 'Lead Mac A', true);
        const reportMachineA = makeMachine('m-a-report', 'Report Mac A', true);
        const leadMachineB = makeMachine('m-b-lead', 'Lead Mac B', true);
        const reportMachineB = makeMachine('m-b-report', 'Report Mac B', true);
        seedHomeMachines('srv_home_a', [leadMachineA, reportMachineA]);
        seedHomeMachines('srv_home_b', [leadMachineB, reportMachineB]);

        const leadA = makeSession('lead-a', 'srv_home_a', 'm-a-lead', 'Lead A', null);
        const reportA = makeSession('report-a', 'srv_home_a', 'm-a-report', 'Report A', 'lead-a');
        const leadB = makeSession('lead-b', 'srv_home_b', 'm-b-lead', 'Lead B', null);
        const reportB = makeSession('report-b', 'srv_home_b', 'm-b-report', 'Report B', 'lead-b');

        storage.setState({ sessions: { [leadA.id]: leadA, [leadB.id]: leadB, [reportA.id]: reportA } });
        publishHomeSessionRows('srv_home_a', [leadA, reportA]);
        publishHomeSessionRows('srv_home_b', [leadB, reportB]);

        const deliveryCounter = installDeliveryCounter();
        let commits = 0;
        let latestWork = null as SessionWorkSources | null;

        const WorkSourcesProbe = React.memo(function WorkSourcesProbe(
            props: Readonly<{ sessionId: string; serverId: string; enabled: boolean }>,
        ) {
            latestWork = useSessionWorkSourcesOwner({
                sessionId: props.sessionId,
                serverId: props.serverId,
                ownerMetadata: null,
                agentActivity: IDLE_AGENT_ACTIVITY,
                enabled: props.enabled,
            });
            return null;
        });

        const renderHarness = (sessionId: string, serverId: string, enabled = true) => (
            <React.Profiler id="session-work-sources" onRender={() => { commits += 1; }}>
                <WorkSourcesProbe sessionId={sessionId} serverId={serverId} enabled={enabled} />
            </React.Profiler>
        );

        const screen = await renderScreen(renderHarness('lead-a', 'srv_home_a', true));
        try {
            expect(latestWork?.projection.sessions).toHaveLength(1);
            expect(latestWork?.projection.sessions[0]?.open).toEqual({ kind: 'session', sessionId: 'report-a' });
            expect(latestWork?.projection.sessions[0]?.facts).toContain('Report Mac A');

            // Exercise the hydrated helper's raw Session publication while its list and Work facts stay fixed.
            commits = 0;
            const beforeTicks = latestWork?.projection;
            for (let seq = 1; seq <= 10; seq++) {
                await act(async () => storage.setState(state => ({
                    sessions: { ...state.sessions, [reportA.id]: { ...state.sessions[reportA.id]!, seq } },
                })));
            }
            expect.soft(commits, 'Work commits across ten helper seq ticks').toBe(0);
            expect.soft(latestWork?.projection).toBe(beforeTicks);

            // 1. Foreign-Home machine heartbeats, session-list row updates, and relation changes -> 0 deliveries & 0 commits
            deliveryCounter.reset();
            commits = 0;
            for (let step = 1; step <= 10; step += 1) {
                await act(async () => {
                    storage.getState().applyMachines([
                        makeMachine('m-b-report', `Report Mac B ${step}`, true, {
                            seq: step + 1,
                            metadataVersion: step + 1,
                            daemonStateVersion: step + 1,
                        }),
                    ], false, { sourceServerId: 'srv_home_b' });
                    const foreignExtra = makeSession(
                        `foreign-report-b-${step}`,
                        'srv_home_b',
                        'm-b-report',
                        `Foreign Report B ${step}`,
                        'other-lead-b',
                        { seq: step + 1, metadataVersion: step + 1 },
                    );
                    publishHomeSessionRows('srv_home_b', [
                        leadB,
                        makeSession('report-b', 'srv_home_b', 'm-b-report', `Report B ${step}`, 'lead-b', {
                            seq: step + 1,
                            metadataVersion: step + 1,
                        }),
                        foreignExtra,
                    ]);
                });
            }
            expect(deliveryCounter.all).toBe(0);
            expect(commits).toBe(0);
            expect(latestWork?.projection.sessions).toHaveLength(1);
            expect(latestWork?.projection.sessions[0]?.facts).toContain('Report Mac A');

            // 2. Positive control: same-Home machine rename + new report session commit with exact updated projection
            commits = 0;
            await act(async () => {
                storage.getState().applyMachines([
                    makeMachine('m-a-report', 'Studio Mac A', true, {
                        seq: 2,
                        metadataVersion: 2,
                    }),
                ], false, { sourceServerId: 'srv_home_a' });
            });
            expect(commits).toBeGreaterThanOrEqual(1);
            expect(latestWork?.projection.sessions[0]?.facts).toContain('Studio Mac A');

            commits = 0;
            const reportA2 = makeSession('report-a2', 'srv_home_a', 'm-a-report', 'Report A Two', 'lead-a', {
                seq: 2,
                metadataVersion: 2,
            });
            await act(async () => {
                publishHomeSessionRows('srv_home_a', [leadA, reportA, reportA2]);
            });
            expect(commits).toBeGreaterThanOrEqual(1);
            expect(
                latestWork?.projection.sessions
                    .map((item) => (item.open.kind === 'session' ? item.open.sessionId : ''))
                    .sort(),
            ).toEqual(['report-a', 'report-a2']);

            // 3. Switch sessionId / serverId to non-active Home B: detaches cleanly from Home A (including active state.machines)
            await act(async () => {
                publishHomeSessionRows('srv_home_b', [
                    leadB,
                    makeSession('report-b', 'srv_home_b', 'm-b-report', 'Report B Settled', 'lead-b', {
                        seq: 20,
                        metadataVersion: 20,
                    }),
                ]);
            });
            await screen.update(renderHarness('lead-b', 'srv_home_b', true));
            expect(
                latestWork?.projection.sessions.map((item) => (item.open.kind === 'session' ? item.open.sessionId : '')),
            ).toEqual(['report-b']);
            expect(latestWork?.projection.sessions[0]?.facts).toContain('Report Mac B 10');

            deliveryCounter.reset();
            commits = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    storage.getState().applyMachines([
                        makeMachine('m-a-report', `Retired Studio A ${step}`, true, {
                            seq: 10 + step,
                            metadataVersion: 10 + step,
                            daemonStateVersion: 10 + step,
                        }),
                    ], false, { sourceServerId: 'srv_home_a' });
                    publishHomeSessionRows('srv_home_a', [
                        leadA,
                        makeSession('report-a', 'srv_home_a', 'm-a-report', `Retired Report A ${step}`, 'lead-a', {
                            seq: 10 + step,
                            metadataVersion: 10 + step,
                        }),
                    ]);
                });
            }
            expect(deliveryCounter.all).toBe(0);
            expect(commits).toBe(0);

            // Disabling Work sources detaches all subscriptions cleanly
            await screen.update(renderHarness('lead-b', 'srv_home_b', false));
            deliveryCounter.reset();
            commits = 0;
            await act(async () => {
                storage.getState().applyMachines([
                    makeMachine('m-b-report', 'Report Mac B While Disabled', true, {
                        seq: 25,
                        metadataVersion: 25,
                    }),
                ], false, { sourceServerId: 'srv_home_b' });
                publishHomeSessionRows('srv_home_b', [
                    leadB,
                    makeSession('report-b', 'srv_home_b', 'm-b-report', 'Report B While Disabled', 'lead-b', {
                        seq: 25,
                        metadataVersion: 25,
                    }),
                ]);
            });
            expect(deliveryCounter.all).toBe(0);
            expect(commits).toBe(0);

            await screen.update(renderHarness('lead-b', 'srv_home_b', true));
            expect(latestWork?.projection.sessions[0]?.title).toBe('Report B While Disabled');
            expect(latestWork?.projection.sessions[0]?.facts).toContain('Report Mac B While Disabled');

            // 4. Canonical deleteSession removes report + foreign-Home churn stays at 0 + re-seed recovers cleanly
            commits = 0;
            await act(async () => {
                storage.getState().deleteSession('report-b', 'home-b');
            });
            expect(commits).toBeGreaterThanOrEqual(1);
            expect(latestWork?.projection.sessions).toHaveLength(0);

            deliveryCounter.reset();
            commits = 0;
            await act(async () => {
                storage.getState().applyMachines([
                    makeMachine('m-a-report', 'Foreign After Delete', true, {
                        seq: 40,
                        metadataVersion: 40,
                    }),
                ], false, { sourceServerId: 'srv_home_a' });
                publishHomeSessionRows('srv_home_a', [
                    leadA,
                    makeSession('report-a', 'srv_home_a', 'm-a-report', 'Foreign Report After Delete', 'lead-a', {
                        seq: 40,
                        metadataVersion: 40,
                    }),
                ]);
            });
            expect(deliveryCounter.all).toBe(0);
            expect(commits).toBe(0);

            await act(async () => {
                publishHomeSessionRows('srv_home_b', [
                    leadB,
                    makeSession('report-b', 'srv_home_b', 'm-b-report', 'Recovered Report B', 'lead-b', {
                        seq: 50,
                        metadataVersion: 50,
                    }),
                ]);
            });
            expect(commits).toBeGreaterThanOrEqual(1);
            expect(latestWork?.projection.sessions).toHaveLength(1);
            expect(latestWork?.projection.sessions[0]?.open).toEqual({ kind: 'session', sessionId: 'report-b' });
            expect(latestWork?.projection.sessions[0]?.title).toBe('Recovered Report B');
        } finally {
            await screen.unmount();
        }
    });
});
