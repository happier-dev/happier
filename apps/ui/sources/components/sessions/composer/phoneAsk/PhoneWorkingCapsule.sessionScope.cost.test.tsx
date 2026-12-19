import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    createMachineFixture,
    createSessionFixture,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { getStorage, storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { PhoneAskSheetProvider, type PhoneAskSheetController } from './phoneAskSheetState';
import { PhoneWorkingCapsule } from './PhoneWorkingCapsule';

const initialStorageState = getStorage().getState();
const SERVER_A = 'server-a';
const SERVER_B = 'server-b';
const SESSION_A = 'phone-working-capsule-a';
const SESSION_B = 'phone-working-capsule-b';

function createSheetController(
    phase: PhoneAskSheetController['phase'],
    finish = vi.fn(),
): PhoneAskSheetController {
    return {
        phase,
        open: vi.fn(),
        close: vi.fn(),
        sent: vi.fn(),
        finish,
    };
}

describe('PhoneWorkingCapsule scoped session subscription (mounted React.Profiler)', () => {
    beforeEach(() => {
        getStorage().setState(initialStorageState, true);
    });

    afterEach(() => {
        standardCleanup();
        getStorage().setState(initialStorageState, true);
    });

    it('proves all 4 controls: 0 commits on streaming ticks, relevant status/agent transitions, target switch detach, and deleteSession/re-seed recovery', async () => {
        const now = Date.now();
        storage.setState((state) => ({
            ...state,
            machines: {
                ...state.machines,
                'machine-a': createMachineFixture({
                    id: 'machine-a',
                    active: true,
                    activeAt: now,
                    presenceProtocolVersion: 1,
                }),
                'machine-b': createMachineFixture({
                    id: 'machine-b',
                    active: true,
                    activeAt: now,
                    presenceProtocolVersion: 1,
                }),
            },
            sessions: {
                ...state.sessions,
                [SESSION_A]: createSessionFixture({
                    id: SESSION_A,
                    serverId: SERVER_A,
                    seq: 1,
                    active: true,
                    presence: 'online',
                    activeAt: now,
                    updatedAt: now,
                    meaningfulActivityAt: now,
                    thinking: true,
                    thinkingAt: now,
                    draft: '',
                    metadata: {
                        path: '/repo-a',
                        host: 'box-a',
                        machineId: 'machine-a',
                        flavor: 'codex',
                        name: 'Mobile File Ask A',
                        summary: { text: 'Initial summary A', updatedAt: now },
                    },
                }),
                [SESSION_B]: createSessionFixture({
                    id: SESSION_B,
                    serverId: SERVER_B,
                    seq: 1,
                    active: true,
                    presence: 'online',
                    activeAt: now,
                    updatedAt: now,
                    thinking: false,
                    thinkingAt: 0,
                    pendingCount: 1,
                    draft: '',
                    metadata: {
                        path: '/repo-b',
                        host: 'box-b',
                        machineId: 'machine-b',
                        flavor: 'claude',
                        name: 'Mobile File Ask B',
                    },
                }),
            },
        }));

        const finish = vi.fn();
        const sheet = createSheetController('working', finish);
        const onView = vi.fn();
        let commits = 0;

        const screen = await renderScreen(
            <PhoneAskSheetProvider value={sheet}>
                <React.Profiler id="phone-working-capsule-probe" onRender={() => { commits += 1; }}>
                    <PhoneWorkingCapsule sessionId={SESSION_A} serverId={SERVER_A} onView={onView} />
                </React.Profiler>
            </PhoneAskSheetProvider>,
        );

        try {
            const codexWorkingText = t('files.track.agentWorking', {
                agent: resolveAgentCatalogTitle('codex'),
            });
            const claudeWorkingText = t('files.track.agentWorking', {
                agent: resolveAgentCatalogTitle('claude'),
            });
            const needsYouText = t('files.track.needsYou');
            const queuedText = t('status.queuedInput');

            expect(screen.findByTestId('phone-ask-working-capsule')).not.toBeNull();
            expect(screen.getTextContent()).toContain(codexWorkingText);

            // Control 1: 6 streaming ticks (seq, draft, updatedAt, activeAt while online, meaningfulActivityAt,
            // metadata.summary churn) + sibling session churn -> 0 commits (clean RED on base).
            const baselineCommits = commits;
            for (let index = 1; index <= 6; index += 1) {
                await act(async () => {
                    const prevA = storage.getState().sessions[SESSION_A]!;
                    const prevB = storage.getState().sessions[SESSION_B]!;
                    const tickAt = now + index * 250;
                    storage.setState((state) => ({
                        sessions: {
                            ...state.sessions,
                            [SESSION_A]: {
                                ...prevA,
                                seq: index + 1,
                                draft: `streaming draft ${index}`,
                                updatedAt: tickAt,
                                activeAt: tickAt,
                                meaningfulActivityAt: tickAt,
                                metadata: {
                                    ...prevA.metadata!,
                                    summary: { text: `Streaming summary ${index}`, updatedAt: tickAt },
                                },
                            },
                            [SESSION_B]: {
                                ...prevB,
                                seq: index + 10,
                                updatedAt: tickAt,
                            },
                        },
                    }));
                });
            }

            expect(commits).toBe(baselineCommits);
            expect(screen.getTextContent()).toContain(codexWorkingText);

            // Control 2: Relevant status and agent identity transitions trigger >= 1 commit each with exact output.
            await act(async () => {
                const prevA = storage.getState().sessions[SESSION_A]!;
                const reqAt = Date.now();
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [SESSION_A]: {
                            ...prevA,
                            pendingPermissionRequestCount: 1,
                            pendingUserActionRequestCount: 0,
                            pendingRequestObservedAt: reqAt,
                            agentState: {
                                requests: {
                                    'phone-ask-perm-1': {
                                        tool: 'Bash',
                                        kind: 'permission',
                                        arguments: { command: 'pnpm test' },
                                        createdAt: reqAt,
                                    },
                                },
                                completedRequests: null,
                            },
                        },
                    },
                }));
            });

            expect(commits).toBeGreaterThanOrEqual(baselineCommits + 1);
            expect(screen.getTextContent()).toContain(needsYouText);

            const commitsAfterNeedsYou = commits;
            await act(async () => {
                const prevA = storage.getState().sessions[SESSION_A]!;
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [SESSION_A]: {
                            ...prevA,
                            pendingPermissionRequestCount: 0,
                            pendingRequestObservedAt: null,
                            agentState: {
                                requests: {},
                                completedRequests: null,
                            },
                            metadata: {
                                ...prevA.metadata!,
                                flavor: 'claude',
                            },
                        },
                    },
                }));
            });

            expect(commits).toBeGreaterThanOrEqual(commitsAfterNeedsYou + 1);
            expect(screen.getTextContent()).toContain(claudeWorkingText);

            const commitsAfterAgentChange = commits;
            await act(async () => {
                const prevA = storage.getState().sessions[SESSION_A]!;
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [SESSION_A]: {
                            ...prevA,
                            thinking: false,
                        },
                    },
                }));
            });

            expect(commits).toBeGreaterThanOrEqual(commitsAfterAgentChange + 1);
            expect(screen.findByTestId('phone-ask-working-capsule')).toBeNull();
            expect(finish).toHaveBeenCalledTimes(1);

            // Control 3: Target switch via screen.update detaches cleanly from old SESSION_A (0 commits on old session edits).
            await screen.update(
                <PhoneAskSheetProvider value={sheet}>
                    <React.Profiler id="phone-working-capsule-probe" onRender={() => { commits += 1; }}>
                        <PhoneWorkingCapsule sessionId={SESSION_B} serverId={SERVER_B} onView={onView} />
                    </React.Profiler>
                </PhoneAskSheetProvider>,
            );

            expect(screen.findByTestId('phone-ask-working-capsule')).not.toBeNull();
            expect(screen.getTextContent()).toContain(queuedText);

            const commitsAfterSwitch = commits;
            await act(async () => {
                const prevOld = storage.getState().sessions[SESSION_A]!;
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [SESSION_A]: {
                            ...prevOld,
                            seq: 99,
                            thinking: true,
                            thinkingAt: Date.now(),
                            metadata: {
                                ...prevOld.metadata!,
                                flavor: 'codex',
                            },
                        },
                    },
                }));
            });

            expect(commits).toBe(commitsAfterSwitch);
            expect(screen.getTextContent()).toContain(queuedText);

            // Control 4: Removal via canonical deleteSession & re-seed recovery via applySessions.
            await act(async () => {
                storage.getState().deleteSession(SESSION_B, SERVER_B);
            });
            expect(screen.findByTestId('phone-ask-working-capsule')).toBeNull();

            await act(async () => {
                const reseededAt = Date.now();
                storage.getState().applySessions([
                    createSessionFixture({
                        id: SESSION_B,
                        serverId: SERVER_B,
                        seq: 30,
                        active: true,
                        presence: 'online',
                        activeAt: reseededAt,
                        updatedAt: reseededAt,
                        thinking: true,
                        thinkingAt: reseededAt,
                        metadata: {
                            path: '/repo-b',
                            host: 'box-b',
                            machineId: 'machine-b',
                            flavor: 'codex',
                            name: 'Reseeded Mobile Ask B',
                        },
                    }),
                ]);
            });

            expect(screen.findByTestId('phone-ask-working-capsule')).not.toBeNull();
            expect(screen.getTextContent()).toContain(codexWorkingText);

            const commitsAfterReseed = commits;
            for (let index = 31; index <= 33; index += 1) {
                await act(async () => {
                    const prevB = storage.getState().sessions[SESSION_B]!;
                    const tickAt = Date.now() + index * 100;
                    storage.setState((state) => ({
                        sessions: {
                            ...state.sessions,
                            [SESSION_B]: {
                                ...prevB,
                                seq: index,
                                draft: `reseed draft ${index}`,
                                updatedAt: tickAt,
                                activeAt: tickAt,
                                meaningfulActivityAt: tickAt,
                            },
                        },
                    }));
                });
            }
            expect(commits).toBe(commitsAfterReseed);
        } finally {
            await screen.unmount();
        }
    });
});
