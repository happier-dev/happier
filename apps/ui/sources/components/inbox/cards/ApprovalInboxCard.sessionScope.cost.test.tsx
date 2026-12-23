import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { installApprovalCommonModuleMocks } from '../../approvals/approvalsTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installApprovalCommonModuleMocks({ text: () => vi.importActual('@/text') });
vi.mock('@expo/vector-icons', async () =>
    (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock(),
);

const { storage } = await import('@/sync/domains/state/storageStore');
const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
const {
    removeServerProfile,
    setServerProfileIdentityForUrl,
    upsertServerProfile,
} = await import('@/sync/domains/server/serverProfiles');
const { ApprovalInboxCard } = await import('./ApprovalInboxCard');

const initialState = storage.getState();
let serverIdB = '';

beforeEach(async () => {
    storage.setState(initialState, true);
    await upsertServerProfile({ serverUrl: 'https://approval-card-cost-home-b.example.test', name: 'Home B' });
    const profile = await setServerProfileIdentityForUrl(
        'https://approval-card-cost-home-b.example.test',
        'srv_approval_card_cost_home_b',
    );
    if (!profile) throw new Error('Expected Home B server profile');
    serverIdB = profile.id;
});

afterEach(async () => {
    await standardCleanup();
    storage.setState(initialState, true);
    if (serverIdB) {
        await removeServerProfile(serverIdB);
        serverIdB = '';
    }
});

describe('ApprovalInboxCard legacy session scope cost contract', () => {
    it('keeps mounted ApprovalInboxCard at 0 commits on unqualified session streaming churn while preserving rename, scope/home switch, and removal/re-seed recovery controls', async () => {
        const session1 = createSessionFixture({
            id: 'session-1',
            seq: 1,
            activeAt: 100,
            updatedAt: 100,
            metadataVersion: 1,
            metadata: {
                ...createSessionFixture().metadata!,
                name: 'Alpha Session',
            },
        });
        const session2 = createSessionFixture({
            id: 'session-2',
            seq: 1,
            activeAt: 120,
            updatedAt: 120,
            metadataVersion: 1,
            metadata: {
                ...createSessionFixture().metadata!,
                name: 'Beta Session',
            },
        });
        const secondaryHomeSession = createSessionFixture({
            id: 'session-1',
            serverId: serverIdB,
            seq: 1,
            activeAt: 150,
            updatedAt: 150,
            metadataVersion: 1,
            metadata: {
                ...createSessionFixture().metadata!,
                name: 'Secondary Home Session',
            },
        });

        await act(async () => {
            storage.setState({
                sessions: {
                    [session1.id]: session1,
                    [session2.id]: session2,
                },
                sessionListRowsByServerId: {
                    [serverIdB]: {
                        [secondaryHomeSession.id]: buildSessionListRenderableFromSession(secondaryHomeSession),
                    },
                },
                concurrentSessionListCacheByServerId: {
                    [serverIdB]: {
                        serverName: null,
                        listObservation: { phase: 'ready', lastSuccessAt: 1 },
                    },
                },
            });
        });

        const legacyArtifact1: DecryptedArtifact = {
            id: 'artifact-legacy-1',
            title: 'Approve answering the user',
            headerVersion: 1,
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            isDecrypted: true,
            header: {
                title: 'Approve answering the user',
                actionId: 'session.user_action.answer',
                sessionId: 'session-1',
            },
        };
        const homeBArtifact: DecryptedArtifact = {
            id: 'artifact-home-b-1',
            title: 'Approve answering the user',
            headerVersion: 1,
            seq: 2,
            createdAt: 2,
            updatedAt: 2,
            isDecrypted: true,
            header: {
                title: 'Approve answering the user',
                actionId: 'session.user_action.answer',
                sessionId: 'session-1',
                serverId: serverIdB,
            },
        };
        const legacyArtifact2: DecryptedArtifact = {
            id: 'artifact-legacy-2',
            title: 'Approve answering the user',
            headerVersion: 1,
            seq: 3,
            createdAt: 3,
            updatedAt: 3,
            isDecrypted: true,
            header: {
                title: 'Approve answering the user',
                actionId: 'session.user_action.answer',
                sessionId: 'session-2',
            },
        };

        let commits = 0;
        const onRender = () => {
            commits += 1;
        };
        const screen = await renderScreen(
            <React.Profiler id="approval-inbox-card" onRender={onRender}>
                <ApprovalInboxCard
                    artifact={legacyArtifact1}
                    nowMs={1_000}
                    onPress={() => undefined}
                />
            </React.Profiler>,
        );
        try {
            expect(screen.getTextContent()).toContain('Alpha Session');

            // 1. Unrelated store mutations (streaming heartbeats on target + sibling churn) -> 0 commits.
            commits = 0;
            for (let step = 1; step <= 12; step += 1) {
                await act(async () => {
                    storage.setState({
                        sessions: {
                            ...storage.getState().sessions,
                            [session1.id]: {
                                ...session1,
                                seq: 1 + step,
                                activeAt: 100 + step * 1_000,
                                updatedAt: 100 + step * 1_000,
                                thinking: step % 2 === 1,
                                thinkingAt: 100 + step * 1_000,
                            },
                            [session2.id]: {
                                ...session2,
                                seq: 1 + step,
                                activeAt: 120 + step * 1_000,
                                updatedAt: 120 + step * 1_000,
                                thinking: step % 2 === 0,
                            },
                        },
                    });
                });
            }
            expect(commits).toBe(0);

            // 2. Changed-row positive control -> renaming target session updates mounted card immediately.
            await act(async () => {
                storage.setState({
                    sessions: {
                        ...storage.getState().sessions,
                        [session1.id]: {
                            ...session1,
                            seq: 30,
                            activeAt: 30_000,
                            updatedAt: 30_000,
                            metadataVersion: 2,
                            metadata: {
                                ...session1.metadata!,
                                name: 'Renamed Session',
                            },
                        },
                    },
                });
            });
            expect(commits).toBeGreaterThan(0);
            expect(screen.getTextContent()).toContain('Renamed Session');

            // 3. Scope / Home switch control -> switch to Home B, verify no stale name & 0 commits on legacy churn,
            // then switch to legacy session-2 and verify 0 commits on streaming churn of both session-2 and retired session-1.
            await screen.update(
                <React.Profiler id="approval-inbox-card" onRender={onRender}>
                    <ApprovalInboxCard
                        artifact={homeBArtifact}
                        nowMs={1_000}
                        onPress={() => undefined}
                    />
                </React.Profiler>,
            );
            expect(screen.getTextContent()).toContain('Secondary Home Session');
            expect(screen.getTextContent()).not.toContain('Renamed Session');

            commits = 0;
            for (let step = 1; step <= 6; step += 1) {
                await act(async () => {
                    storage.setState({
                        sessions: {
                            ...storage.getState().sessions,
                            [session1.id]: {
                                ...storage.getState().sessions[session1.id]!,
                                seq: 40 + step,
                                activeAt: 40_000 + step * 1_000,
                                updatedAt: 40_000 + step * 1_000,
                                thinking: step % 2 === 1,
                            },
                        },
                    });
                });
            }
            expect(commits).toBe(0);

            await screen.update(
                <React.Profiler id="approval-inbox-card" onRender={onRender}>
                    <ApprovalInboxCard
                        artifact={legacyArtifact2}
                        nowMs={1_000}
                        onPress={() => undefined}
                    />
                </React.Profiler>,
            );
            expect(screen.getTextContent()).toContain('Beta Session');
            expect(screen.getTextContent()).not.toContain('Secondary Home Session');
            expect(screen.getTextContent()).not.toContain('Renamed Session');

            commits = 0;
            for (let step = 1; step <= 6; step += 1) {
                await act(async () => {
                    storage.setState({
                        sessions: {
                            ...storage.getState().sessions,
                            [session1.id]: {
                                ...storage.getState().sessions[session1.id]!,
                                seq: 60 + step,
                                activeAt: 60_000 + step * 1_000,
                                updatedAt: 60_000 + step * 1_000,
                                thinking: step % 2 === 1,
                            },
                            [session2.id]: {
                                ...session2,
                                seq: 60 + step,
                                activeAt: 60_000 + step * 1_000,
                                updatedAt: 60_000 + step * 1_000,
                                thinking: step % 2 === 1,
                                thinkingAt: 60_000 + step * 1_000,
                            },
                        },
                    });
                });
            }
            expect(commits).toBe(0);

            // 4. Removal / re-seed recovery control -> deleting session-2 clears its title; re-seeding restores updated title and stays quiet on churn.
            await act(async () => {
                const { [session2.id]: _removed, ...remaining } = storage.getState().sessions;
                storage.setState({ sessions: remaining });
            });
            expect(screen.getTextContent()).not.toContain('Beta Session');

            const recoveredSession2 = {
                ...session2,
                seq: 90,
                activeAt: 90_000,
                updatedAt: 90_000,
                metadataVersion: 3,
                metadata: {
                    ...session2.metadata!,
                    name: 'Recovered Beta Session',
                },
            };
            await act(async () => {
                storage.setState({
                    sessions: {
                        ...storage.getState().sessions,
                        [session2.id]: recoveredSession2,
                    },
                });
            });
            expect(screen.getTextContent()).toContain('Recovered Beta Session');

            commits = 0;
            for (let step = 1; step <= 6; step += 1) {
                await act(async () => {
                    storage.setState({
                        sessions: {
                            ...storage.getState().sessions,
                            [session2.id]: {
                                ...recoveredSession2,
                                seq: 90 + step,
                                activeAt: 90_000 + step * 1_000,
                                updatedAt: 90_000 + step * 1_000,
                                thinking: step % 2 === 1,
                                thinkingAt: 90_000 + step * 1_000,
                            },
                        },
                    });
                });
            }
            expect(commits).toBe(0);
        } finally {
            await screen.unmount();
        }
    });
});
