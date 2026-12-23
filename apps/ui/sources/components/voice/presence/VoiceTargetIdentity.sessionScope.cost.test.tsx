import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { getStorage, storage } from '@/sync/domains/state/storage';

import { VoiceTargetIdentity } from './VoiceTargetIdentity';

const initialStorageState = getStorage().getState();
const SERVER_A = 'server-a';
const SERVER_B = 'server-b';
const SESSION_A = 'voice-target-identity-session';
const SESSION_B = 'voice-target-identity-session-b';

describe('VoiceTargetIdentity scoped session identity (mounted React.Profiler)', () => {
    beforeEach(() => {
        getStorage().setState(initialStorageState, true);
    });

    afterEach(() => {
        standardCleanup();
        getStorage().setState(initialStorageState, true);
    });

    it('proves all 4 controls: 0 commits on streaming/heartbeat ticks, positive rename, Home/scope switch, and removal/re-seed recovery', async () => {
        storage.setState((state) => ({
            sessions: {
                ...state.sessions,
                [SESSION_A]: createSessionFixture({
                    id: SESSION_A,
                    serverId: SERVER_A,
                    seq: 1,
                    active: true,
                    activeAt: 1_000,
                    updatedAt: 1_000,
                    thinking: false,
                    thinkingAt: 0,
                    metadata: {
                        ...createSessionFixture().metadata!,
                        path: '/repo',
                        host: 'box-1',
                        name: 'Release Audit',
                    },
                }),
                [SESSION_B]: createSessionFixture({
                    id: SESSION_B,
                    serverId: SERVER_B,
                    seq: 1,
                    active: true,
                    activeAt: 2_000,
                    updatedAt: 2_000,
                    thinking: false,
                    thinkingAt: 0,
                    metadata: {
                        ...createSessionFixture().metadata!,
                        path: '/repo-b',
                        host: 'box-2',
                        name: 'Home B Audit',
                    },
                }),
            },
        }));

        let commits = 0;
        const addressA = { serverId: SERVER_A, sessionId: SESSION_A };
        const addressB = { serverId: SERVER_B, sessionId: SESSION_B };
        const screen = await renderScreen(
            <React.Profiler id="voice-target-identity" onRender={() => { commits += 1; }}>
                <VoiceTargetIdentity address={addressA} size="pill" />
            </React.Profiler>,
        );

        try {
            expect(screen.findByTestId('voice-target-identity')?.props.accessibilityLabel).toBe('Release Audit');
            const baselineCommits = commits;

            // Control 1: Unrelated streaming, thinking, heartbeat, and sibling-session writes cause 0 commits.
            for (let index = 2; index <= 6; index += 1) {
                await act(async () => {
                    const prev = storage.getState().sessions[SESSION_A]!;
                    const prevOther = storage.getState().sessions[SESSION_B]!;
                    storage.setState((state) => ({
                        sessions: {
                            ...state.sessions,
                            [SESSION_A]: {
                                ...prev,
                                seq: index,
                                activeAt: index * 1_000,
                                updatedAt: index * 1_000,
                                thinking: index % 2 === 0,
                                thinkingAt: index % 2 === 0 ? index * 1_000 : 0,
                            },
                            [SESSION_B]: {
                                ...prevOther,
                                seq: index + 10,
                                activeAt: index * 2_000,
                            },
                        },
                    }));
                });
            }

            expect(commits).toBe(baselineCommits);

            // Control 2: Changed-row positive update (real rename updates rendered target identity in +1 commit).
            await act(async () => {
                const prev = storage.getState().sessions[SESSION_A]!;
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [SESSION_A]: {
                            ...prev,
                            metadata: {
                                ...prev.metadata!,
                                name: 'Renamed Release Audit',
                            },
                        },
                    },
                }));
            });

            expect(commits).toBe(baselineCommits + 1);
            expect(screen.findByTestId('voice-target-identity')?.props.accessibilityLabel).toBe('Renamed Release Audit');

            // Control 3: Scope / Home switch updates identity to SERVER_B / SESSION_B and detaches from old SESSION_A.
            await screen.update(
                <React.Profiler id="voice-target-identity" onRender={() => { commits += 1; }}>
                    <VoiceTargetIdentity address={addressB} size="pill" />
                </React.Profiler>,
            );
            expect(screen.findByTestId('voice-target-identity')?.props.accessibilityLabel).toBe('Home B Audit');

            const commitsAfterSwitch = commits;
            await act(async () => {
                const prevOld = storage.getState().sessions[SESSION_A]!;
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [SESSION_A]: {
                            ...prevOld,
                            metadata: { ...prevOld.metadata!, name: 'Old Home Rename Ignored' },
                        },
                    },
                }));
            });
            expect(commits).toBe(commitsAfterSwitch);
            expect(screen.findByTestId('voice-target-identity')?.props.accessibilityLabel).toBe('Home B Audit');

            // Control 4: Removal / re-seed recovery.
            await act(async () => {
                storage.setState((state) => {
                    const nextSessions = { ...state.sessions };
                    delete nextSessions[SESSION_B];
                    return { sessions: nextSessions };
                });
            });
            expect(screen.findByTestId('voice-target-identity')).toBeNull();

            await act(async () => {
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [SESSION_B]: createSessionFixture({
                            id: SESSION_B,
                            serverId: SERVER_B,
                            seq: 20,
                            active: true,
                            metadata: {
                                ...createSessionFixture().metadata!,
                                path: '/repo-b',
                                host: 'box-2',
                                name: 'Reseeded Home B Audit',
                            },
                        }),
                    },
                }));
            });
            expect(screen.findByTestId('voice-target-identity')?.props.accessibilityLabel).toBe('Reseeded Home B Audit');
        } finally {
            await screen.unmount();
        }
    });
});
