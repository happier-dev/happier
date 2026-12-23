import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
    createMachineFixture,
    createSessionFixture,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import { publishMachineActivityForTest } from '@/dev/testkit/harness/machinePresence';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import {
    captureMachinePresenceObservation,
    clearMachineRequestReachabilityForTest,
} from '@/sync/domains/machines/reachability/machineReachability';
import { voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';
import { getAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { createLocalConversationVoiceAdapter } from '@/voice/adapters/localConversation/localConversationAdapter';
import { useVoiceTargetStore } from '@/voice/runtime/voiceTargetStore';
import { registerVoiceAdapters } from '@/voice/session/voiceAdapterRegistry';
import { resetVoiceSessionStoreForTests } from '@/voice/session/voiceSessionStore';

await loadSyncSingletonForTests();

const { getStorage, storage } = await import('@/sync/domains/state/storage');
const { useAccountVoiceFollowReadiness } = await import('./useAccountVoiceFollowReadiness');

const initialStorageState = getStorage().getState();
const SESSION_ID = 'follow-readiness-session';
const MACHINE_ID = 'follow-readiness-machine';

describe('useAccountVoiceFollowReadiness scoped session and machine subscriptions (mounted React.Profiler)', () => {
    beforeEach(() => {
        getStorage().setState(initialStorageState, true);
        resetVoiceSessionStoreForTests();
        registerVoiceAdapters([]);
        clearMachineRequestReachabilityForTest();
        useVoiceTargetStore.setState({ autoTargetMachineByScope: {} });
    });

    afterEach(() => {
        standardCleanup();
        registerVoiceAdapters([]);
        resetVoiceSessionStoreForTests();
        clearMachineRequestReachabilityForTest();
        getStorage().setState(initialStorageState, true);
    });

    it('proves all 4 controls: 0 commits on session/machine heartbeats, positive capability & encryption updates, Home/scope switch, and removal/re-seed recovery', async () => {
        const serverId = getAppliedActiveServerSnapshot().serverId;
        const scope = { serverId, accountId: 'account-follow-cost' };
        const machine = createMachineFixture({
            id: MACHINE_ID,
            active: true,
            activeAt: Date.now(),
            seq: 1,
            daemonStateVersion: 1,
            operationProtocolCapabilities: {
                sessionFollow: { contextV1: true },
            },
        });
        publishMachineActivityForTest([machine]);
        captureMachinePresenceObservation(scope)([MACHINE_ID]);
        registerVoiceAdapters([{
            ...createLocalConversationVoiceAdapter(),
            resolveContextChannel: () => ({
                hostAuthoredContext: 'session_context',
                sendContextualUpdate: () => {},
                sendTextMessage: () => {},
            }),
        }]);

        storage.setState((state) => ({
            profileScope: scope,
            settingsScope: scope,
            settings: {
                ...state.settings,
                voice: voiceSettingsParse({
                    providerId: 'local_conversation',
                    executionMachine: { mode: 'fixed', machineId: MACHINE_ID },
                    providers: {
                        local_conversation: { schemaVersion: 1, config: { conversationMode: 'agent' } },
                    },
                }),
            },
            sessions: {
                ...state.sessions,
                [SESSION_ID]: createSessionFixture({
                    id: SESSION_ID,
                    serverId,
                    seq: 1,
                    active: true,
                    activeAt: 1_000,
                    updatedAt: 1_000,
                    thinking: false,
                    encryptionMode: 'plain',
                }),
            },
            machines: {
                ...state.machines,
                [MACHINE_ID]: machine,
            },
            machineListByServerId: {
                ...state.machineListByServerId,
                [serverId]: [machine],
            },
            machineListStatusByServerId: {
                ...state.machineListStatusByServerId,
                [serverId]: 'idle',
            },
        }));

        const observed: { current: ReturnType<typeof useAccountVoiceFollowReadiness> | null } = { current: null };
        let commits = 0;
        function Probe() {
            observed.current = useAccountVoiceFollowReadiness({
                sessionId: SESSION_ID,
                serverId,
                initialSnapshotPending: false,
            });
            return null;
        }
        const screen = await renderScreen(
            <React.Profiler id="voice-follow-readiness-probe" onRender={() => { commits += 1; }}>
                <Probe />
            </React.Profiler>,
        );

        try {
            expect(observed.current).toBe('eligible');
            const baselineCommits = commits;

            // Control 1: Session liveness/streaming ticks and machine heartbeats with unchanged follow capability cause 0 commits.
            for (let index = 2; index <= 6; index += 1) {
                await act(async () => {
                    const prevSession = storage.getState().sessions[SESSION_ID]!;
                    const prevMachine = storage.getState().machines[MACHINE_ID]!;
                    const nextMachine = {
                        ...prevMachine,
                        seq: index,
                        activeAt: Date.now() + index * 1_000,
                        daemonStateVersion: index,
                        operationProtocolCapabilities: {
                            sessionFollow: { contextV1: true as const },
                        },
                    };
                    storage.setState((state) => ({
                        sessions: {
                            ...state.sessions,
                            [SESSION_ID]: {
                                ...prevSession,
                                seq: index,
                                activeAt: index * 1_000,
                                updatedAt: index * 1_000,
                                thinking: index % 2 === 0,
                            },
                        },
                        machines: {
                            ...state.machines,
                            [MACHINE_ID]: nextMachine,
                        },
                        machineListByServerId: {
                            ...state.machineListByServerId,
                            [serverId]: [nextMachine],
                        },
                    }));
                });
            }

            expect(commits).toBe(baselineCommits);
            expect(observed.current).toBe('eligible');

            // Control 2: Changed-row positive updates (capability loss -> runtime_unsupported; e2ee without key -> waiting_encrypted).
            await act(async () => {
                const prevMachine = storage.getState().machines[MACHINE_ID]!;
                const unsupportedMachine = {
                    ...prevMachine,
                    seq: 20,
                    operationProtocolCapabilities: null,
                };
                storage.setState((state) => ({
                    machines: {
                        ...state.machines,
                        [MACHINE_ID]: unsupportedMachine,
                    },
                    machineListByServerId: {
                        ...state.machineListByServerId,
                        [serverId]: [unsupportedMachine],
                    },
                }));
            });

            expect(observed.current).toBe('runtime_unsupported');
            expect(commits).toBe(baselineCommits + 1);

            await act(async () => {
                const prevSession = storage.getState().sessions[SESSION_ID]!;
                const prevMachine = storage.getState().machines[MACHINE_ID]!;
                const restoredMachine = {
                    ...prevMachine,
                    seq: 21,
                    operationProtocolCapabilities: {
                        sessionFollow: { contextV1: true as const },
                    },
                };
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [SESSION_ID]: {
                            ...prevSession,
                            encryptionMode: 'e2ee',
                        },
                    },
                    machines: {
                        ...state.machines,
                        [MACHINE_ID]: restoredMachine,
                    },
                    machineListByServerId: {
                        ...state.machineListByServerId,
                        [serverId]: [restoredMachine],
                    },
                }));
            });

            expect(observed.current).toBe('waiting_encrypted');

            // Restore plain mode back to eligible before scope switch and removal controls.
            await act(async () => {
                const prevSession = storage.getState().sessions[SESSION_ID]!;
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [SESSION_ID]: {
                            ...prevSession,
                            encryptionMode: 'plain',
                        },
                    },
                }));
            });
            expect(observed.current).toBe('eligible');

            // Control 3: Scope / Home switch transitions readiness to waiting_for_runtime and recovers when returning to Home.
            await act(async () => {
                storage.setState({
                    profileScope: { serverId: 'other-home', accountId: 'account-other' },
                });
            });
            expect(observed.current).toBe('waiting_for_runtime');

            await act(async () => {
                storage.setState({ profileScope: scope });
            });
            expect(observed.current).toBe('eligible');

            // Control 4: Removal / re-seed recovery (session removed -> waiting_for_runtime; re-seeded -> eligible).
            await act(async () => {
                storage.setState((state) => {
                    const nextSessions = { ...state.sessions };
                    delete nextSessions[SESSION_ID];
                    return { sessions: nextSessions };
                });
            });
            expect(observed.current).toBe('waiting_for_runtime');

            await act(async () => {
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [SESSION_ID]: createSessionFixture({
                            id: SESSION_ID,
                            serverId,
                            seq: 30,
                            active: true,
                            encryptionMode: 'plain',
                        }),
                    },
                }));
            });
            expect(observed.current).toBe('eligible');
        } finally {
            await screen.unmount();
        }
    });
});
