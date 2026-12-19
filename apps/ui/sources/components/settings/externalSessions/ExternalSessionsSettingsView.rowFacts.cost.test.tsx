import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';

import { renderSettingsView as renderSettingsScreen } from '@/dev/testkit/harness/settingsViewHarness';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createModalModuleMock, flushHookEffects, standardCleanup } from '@/dev/testkit';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const modalMock = createModalModuleMock();
vi.mock('@/modal', () => modalMock.module);
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({
        original: await importOriginal<Record<string, unknown>>(),
        renderItems: true,
    }).module;
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

function createFollowCapabilityProjection() {
    return PluginProjectionV2Schema.parse({
        v: 2,
        generation: 1,
        installedPackagesById: {
            'test.follow': {
                id: 'test.follow',
                displayName: 'Follow fixture',
                version: '1.0.0',
                enabled: true,
                source: { kind: 'npm', locator: 'test.follow' },
            },
        },
        agentsById: {
            claude: {
                id: 'claude',
                externalSessions: {
                    agent: { pluginId: 'test.follow', localId: 'claude' },
                    generation: 1,
                    operations: {
                        listCandidates: true,
                        resolveLinkIdentity: true,
                        pageTranscript: true,
                        readAfterTranscript: true,
                    },
                    sources: [{
                        sourceKind: 'claudeConfig',
                        schema: {
                            fields: [
                                { name: 'kind', kind: 'literal', value: 'claudeConfig' },
                                { name: 'configDir', kind: 'string', min: 1 },
                            ],
                        },
                        key: { segments: [{ kind: 'literal', value: 'claudeConfig' }] },
                        instances: [{ kind: 'default', constants: { configDir: '/tmp/claude' } }],
                    }],
                },
            },
        },
    });
}

const account = createProviderSettingsAccountHarness();
installDisconnectedServerSocketBoundary((socket) => {
    socket.connect = vi.fn<typeof socket.connect>(() => {
        socket.connected = true;
        for (const listener of socket.listeners('connect')) listener();
        return socket;
    });
    socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event: string, value: unknown) => {
        if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
        if (!value || typeof value !== 'object' || !('method' in value) || typeof value.method !== 'string') {
            throw new Error('Malformed External Sessions Socket request');
        }
        const separator = value.method.indexOf(':');
        const method = value.method.slice(separator + 1);
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return {
                ok: true,
                result: {
                    protocolVersion: 1,
                    projection: createFollowCapabilityProjection(),
                },
            };
        }
        throw new Error(`Unexpected External Sessions Socket request: ${method}`);
    });
});

function scopeIdOf(serverId: string): string {
    return resolveServerProfileScopeIdForIdentifier(serverId);
}

function createLinkedSession(params: Readonly<{
    id: string;
    machineId: string;
    title: string;
    policy?: 'attached_only' | 'background_follow';
    status?: 'disabled' | 'paused' | 'reacquiring' | 'active' | 'error';
}>): Session {
    return createSessionFixture({
        id: params.id,
        serverId: account.serverId || 'server-1',
        seq: 1,
        createdAt: 10,
        updatedAt: 20,
        active: true,
        activeAt: 20,
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        metadata: {
            path: '/tmp/project',
            host: params.machineId,
            machineId: params.machineId,
            summary: {
                text: params.title,
                updatedAt: 20,
            },
            externalSessionV1: {
                v: 1,
                agentId: 'claude',
                machineId: params.machineId,
                remoteSessionId: `remote-${params.id}`,
                source: {
                    kind: 'claudeConfig',
                    configDir: '/tmp/claude',
                },
                followPolicyV1: {
                    v: 1,
                    policy: params.policy ?? 'background_follow',
                    updatedAtMs: 10,
                },
                followStatusV1: {
                    v: 1,
                    status: params.status ?? 'active',
                    updatedAtMs: 11,
                },
            },
        },
    });
}

function createOrdinarySession(params: Readonly<{
    id: string;
    title: string;
}>): Session {
    return createSessionFixture({
        id: params.id,
        serverId: account.serverId || 'server-1',
        seq: 1,
        createdAt: 10,
        updatedAt: 15,
        active: true,
        activeAt: 15,
        metadataVersion: 1,
        thinking: false,
        presence: 'online',
        metadata: {
            ...createSessionFixture().metadata!,
            name: params.title,
        },
    });
}

function withUpdatedMetadata(
    session: Session,
    update: (current: NonNullable<Session['metadata']>) => NonNullable<Session['metadata']>,
    extra?: Partial<Session>,
): Session {
    const baseMetadata = (readSessionOwnerMetadataView(session) ?? session.metadata)!;
    const nextMetadata = update(baseMetadata);
    return {
        ...session,
        ...extra,
        metadataVersion: (session.metadataVersion ?? 1) + 1,
        metadata: nextMetadata,
        ...(session.ownerMetadataView !== undefined ? { ownerMetadataView: nextMetadata } : {}),
    };
}

async function publishSessionFixtures(sessions: readonly Session[]) {
    const [{ sync }, { storage }] = await Promise.all([
        import('@/sync/sync'),
        import('@/sync/domains/state/storage'),
    ]);
    for (const session of sessions) session.serverId = account.serverId;
    const sessionHttp = createSessionMetadataHttpBoundary(() =>
        Object.fromEntries(sessions.map((session) => [session.id, session])));
    for (const path of [
        '/v2/sessions',
        '/v2/sessions/active',
        '/v2/session-organization',
        ...sessions.map((session) => `/v2/sessions/${encodeURIComponent(session.id)}`),
    ]) {
        account.home.answer(account.serverId, `GET ${path}`, {
            select: async (_input, request) => {
                const response = sessionHttp.handle(request.url, request.init);
                if (!response) throw new Error('Expected External Sessions Session listing route');
                return { status: response.status, body: await response.json() };
            },
        });
    }
    await sync.refreshSessions({ awaitSessionListHydration: true });
    for (const session of sessions) {
        await sync.ensureSessionVisibleForMessageRoute(session.id, {
            serverId: account.serverId,
            forceRefresh: true,
            hydrateMessages: false,
        });
    }
    await waitForHomeGovernance(() => {
        expect(Object.keys(storage.getState().sessions).sort()).toEqual(
            sessions.map((session) => session.id).sort(),
        );
    });
}

async function warmMachineProjection(machineId: string) {
    const projection = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
    const result = await projection.loadDaemonMergedProjectionCacheEntry({
        sections: 'complete',
        machineId,
        serverId: scopeIdOf(account.serverId),
    });
    expect(result).toMatchObject({ kind: 'ready' });
}

async function settleExternalSessionsView(readCommits: () => number) {
    let stableTurns = 0;
    let lastCommits = readCommits();
    let lastRequestCount = account.home.requests.length;
    for (let attempt = 0; attempt < 25 && stableTurns < 3; attempt += 1) {
        await act(async () => {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
        });
        await flushHookEffects();
        const currentCommits = readCommits();
        const currentRequestCount = account.home.requests.length;
        if (currentCommits === lastCommits && currentRequestCount === lastRequestCount) {
            stableTurns += 1;
        } else {
            lastCommits = currentCommits;
            lastRequestCount = currentRequestCount;
            stableTurns = 0;
        }
    }
}

await import('./ExternalSessionsSettingsView');

describe('ExternalSessionsSettingsView row-facts cost contract', () => {
    beforeEach(async () => {
        modalMock.spies.alert.mockClear();
        modalMock.spies.alertAsync.mockClear();
        const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
        clearDaemonMergedProjectionCacheForTests();
    });

    afterEach(async () => {
        const { setScreenSharingPrivacyActive } = await import('@/desktop/capture/useNativeRecordingActive');
        setScreenSharingPrivacyActive(false);
        await standardCleanup();
        await account.reset();
    });

    it('keeps ExternalSessionsSettingsView at 0 commits on ordinary session churn and linked streaming heartbeats while preserving changed-row, account-switch, and recovery controls', async () => {
        const machine1 = createMachineFixture({
            id: 'machine-1',
            active: true,
            activeAt: Date.now(),
            metadata: {
                ...createMachineFixture().metadata!,
                displayName: 'Studio Mac',
            },
        });
        const machine2 = createMachineFixture({
            id: 'machine-2',
            active: true,
            activeAt: Date.now(),
            metadata: {
                ...createMachineFixture().metadata!,
                displayName: 'Build Box',
            },
        });
        const baseSettings = {
            externalSessionsSettingsV1: { v: 1 as const, keepPassivelyFollowingAfterRestart: false },
        };

        const preferences = await import('@/sync/domains/machines/administration/selectionPreferences');
        await account.restore({
            accountId: 'account-1',
            serverIdentityId: 'srv_external_settings_cost',
            machines: [machine1],
            settings: baseSettings,
        });
        await account.selectMachine(
            account.serverId,
            'machine-1',
            preferences.MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.externalSessions,
        );
        await warmMachineProjection('machine-1');
        await publishSessionFixtures([
            createLinkedSession({
                id: 'linked-cost-1',
                machineId: 'machine-1',
                title: 'Linked Claude session',
                policy: 'background_follow',
                status: 'active',
            }),
            createOrdinarySession({
                id: 'ordinary-cost-1',
                title: 'Ordinary session',
            }),
        ]);

        const [{ ExternalSessionsSettingsView }, { storage }, { setScreenSharingPrivacyActive }] = await Promise.all([
            import('./ExternalSessionsSettingsView'),
            import('@/sync/domains/state/storage'),
            import('@/desktop/capture/useNativeRecordingActive'),
        ]);

        let commits = 0;
        const screen = await renderSettingsScreen(
            <React.Profiler id="external-sessions-settings" onRender={() => { commits += 1; }}>
                <ExternalSessionsSettingsView />
            </React.Profiler>,
        );
        try {
            await flushHookEffects();
            expect(screen.findRow('settings-external-sessions-follow-item-linked-cost-1')).toBeTruthy();
            expect(screen.getTextContent()).toContain('Linked Claude session');
            await settleExternalSessionsView(() => commits);

            // 1. Unrelated store mutations (ordinary session churn + linked streaming heartbeats) -> 0 re-renders.
            commits = 0;
            for (let step = 1; step <= 10; step += 1) {
                await act(async () => {
                    const liveLinked = storage.getState().sessions['linked-cost-1']!;
                    const liveOrdinary = storage.getState().sessions['ordinary-cost-1']!;
                    storage.getState().applySessions([
                        withUpdatedMetadata(
                            liveOrdinary,
                            (current) => ({ ...current, name: `Ordinary renamed ${step}` }),
                            {
                                updatedAt: 100 + step * 10,
                                activeAt: 100 + step * 10,
                                thinking: step % 2 === 1,
                                seq: 1 + step,
                            },
                        ),
                        {
                            ...liveLinked,
                            thinking: step % 2 === 1,
                            activeAt: 200 + step * 10,
                            updatedAt: 200 + step * 10,
                            seq: 1 + step,
                        },
                    ]);
                });
            }
            expect(commits).toBe(0);

            // 2. Changed-row positive control -> linked metadata rename + status change + recording privacy updates immediately.
            await act(async () => {
                const liveLinked = storage.getState().sessions['linked-cost-1']!;
                storage.getState().applySessions([
                    withUpdatedMetadata(
                        liveLinked,
                        (current) => ({
                            ...current,
                            summary: { text: 'Renamed linked Claude session', updatedAt: 1000 },
                            externalSessionV1: {
                                ...(current.externalSessionV1 as Record<string, unknown>),
                                followStatusV1: {
                                    v: 1,
                                    status: 'paused',
                                    updatedAtMs: 1001,
                                },
                            },
                        }),
                        { seq: 50 },
                    ),
                ]);
            });
            expect(commits).toBeGreaterThan(0);
            expect(screen.getTextContent()).toContain('Renamed linked Claude session');
            expect(screen.findRow('settings-external-sessions-follow-item-linked-cost-1')?.props.subtitle)
                .toContain('externalSessions.followStatusPaused');

            await act(async () => {
                storage.getState().applySettingsLocal({
                    sessionListHiddenTagIdsWhileRecording: { [account.serverId]: ['private'] },
                });
                storage.getState().setSessionTagAssignmentsOptimistic(account.serverId, 'linked-cost-1', ['private']);
                setScreenSharingPrivacyActive(true);
            });
            expect(screen.getTextContent()).not.toContain('Renamed linked Claude session');
            await act(async () => {
                setScreenSharingPrivacyActive(false);
            });
            expect(screen.getTextContent()).toContain('Renamed linked Claude session');

            // 3. Scope / Account switch control -> switches cleanly to account-2 with zero stale rows and keeps 0 commits on churn.
            await act(async () => {
                await account.restore({
                    accountId: 'account-2',
                    serverIdentityId: 'srv_external_settings_cost',
                    machines: [machine2],
                    settings: baseSettings,
                });
                await account.selectMachine(
                    account.serverId,
                    'machine-2',
                    preferences.MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.externalSessions,
                );
                await warmMachineProjection('machine-2');
                await publishSessionFixtures([
                    createLinkedSession({
                        id: 'linked-cost-2',
                        machineId: 'machine-2',
                        title: 'Account Two Linked Session',
                        policy: 'attached_only',
                        status: 'paused',
                    }),
                    createOrdinarySession({
                        id: 'ordinary-cost-2',
                        title: 'Account Two Ordinary',
                    }),
                ]);
            });
            // Wait until ExternalSessionFollowItem's credential-scope & daemon projection settlement completes
            // (loading === false && disabled === false on an attached_only row) before measuring churn commits.
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(screen.findRow('settings-external-sessions-follow-item-linked-cost-1')).toBeFalsy();
                const row2 = screen.findRow('settings-external-sessions-follow-item-linked-cost-2');
                expect(row2).toBeTruthy();
                expect(row2?.props.loading).toBe(false);
                expect(row2?.props.disabled).toBe(false);
                expect(row2?.props.subtitle).toContain('Build Box');
                expect(screen.getTextContent()).toContain('Account Two Linked Session');
            });
            await settleExternalSessionsView(() => commits);

            commits = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    const liveLinked2 = storage.getState().sessions['linked-cost-2']!;
                    const liveOrdinary2 = storage.getState().sessions['ordinary-cost-2']!;
                    storage.getState().applySessions([
                        withUpdatedMetadata(
                            liveOrdinary2,
                            (current) => ({ ...current, name: `Account Two Ordinary ${step}` }),
                            {
                                updatedAt: 500 + step * 10,
                                activeAt: 500 + step * 10,
                                thinking: step % 2 === 1,
                                seq: 1 + step,
                            },
                        ),
                        {
                            ...liveLinked2,
                            thinking: step % 2 === 1,
                            activeAt: 600 + step * 10,
                            updatedAt: 600 + step * 10,
                            seq: 1 + step,
                        },
                    ]);
                });
            }
            expect(commits).toBe(0);

            // 4. Recovery control -> deleting linked session shows empty state; re-hydrating recovers updated row and stays quiet on churn.
            await act(async () => {
                storage.getState().deleteSession('linked-cost-2', account.serverId);
            });
            await flushHookEffects();
            expect(screen.findRow('settings-external-sessions-follow-item-linked-cost-2')).toBeFalsy();
            expect(screen.findRow('settings-external-sessions-follow-empty')).toBeTruthy();

            await act(async () => {
                await publishSessionFixtures([
                    createLinkedSession({
                        id: 'linked-cost-2',
                        machineId: 'machine-2',
                        title: 'Recovered Account Two Linked Session',
                        policy: 'attached_only',
                        status: 'paused',
                    }),
                    createOrdinarySession({
                        id: 'ordinary-cost-2',
                        title: 'Account Two Ordinary',
                    }),
                ]);
            });
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(screen.findRow('settings-external-sessions-follow-empty')).toBeFalsy();
                const recoveredRow = screen.findRow('settings-external-sessions-follow-item-linked-cost-2');
                expect(recoveredRow).toBeTruthy();
                expect(recoveredRow?.props.loading).toBe(false);
                expect(recoveredRow?.props.disabled).toBe(false);
                expect(recoveredRow?.props.subtitle).toContain('Build Box');
                expect(screen.getTextContent()).toContain('Recovered Account Two Linked Session');
            });
            await settleExternalSessionsView(() => commits);

            commits = 0;
            const recoveryStepCommits: number[] = [];
            for (let step = 1; step <= 5; step += 1) {
                const beforeStep = commits;
                await act(async () => {
                    const recovered = storage.getState().sessions['linked-cost-2']!;
                    storage.getState().applySessions([{
                        ...recovered,
                        thinking: step % 2 === 1,
                        activeAt: 2100 + step * 10,
                        updatedAt: 2100 + step * 10,
                        seq: 80 + step,
                    }]);
                });
                recoveryStepCommits.push(commits - beforeStep);
            }
            expect({ commits, recoveryStepCommits }).toEqual({
                commits: 0,
                recoveryStepCommits: [0, 0, 0, 0, 0],
            });
        } finally {
            setScreenSharingPrivacyActive(false);
            await screen.unmount();
        }
    });
});
