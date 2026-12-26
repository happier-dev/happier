import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_STATUS_LABEL_KEYS_V1 } from '@happier-dev/protocol/sessions/awareness/presentationV1';

import {
    createRootLayoutFeaturesResponse,
    createSessionFixture,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import { resolveVoiceAttemptControl } from '@/components/voice/attempt/resolveVoiceAttemptControl';
import type { VoiceAttemptControlProjection } from '@/components/voice/attempt/useVoiceAttemptControl';
import type { VoiceSurfaceViewModel } from '@/components/voice/surface/useVoiceSurfaceModel';
import { getServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { sessionRuntimeObservations } from '@/sync/domains/session/sessionRuntimeObservation';
import { getStorage, storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

import { VoiceGlance } from './VoiceGlance';

const initialStorageState = getStorage().getState();
const SERVER_A = 'server-a';
const SERVER_B = 'server-b';
const SESSION_A = 'voice-glance-handoff-a';
const SESSION_B = 'voice-glance-handoff-b';

function buildAttempt(): VoiceAttemptControlProjection {
    const control = resolveVoiceAttemptControl({
        surfaceState: 'speaking',
        tone: 'active',
        status: 'connected',
        sessionId: 'voice-1',
        canStop: true,
        muted: false,
        capturing: true,
        startAdmitted: true,
        hasRecovery: false,
    });
    return {
        ...control,
        statusWord: 'Speaking',
        statusLabel: 'Speaking',
        elapsedStartedAt: null,
        canHoldToTalk: false,
        beginHoldToTalk: () => null,
        targetSessionAddress: null,
        openConversationSessionAddress: null,
        canOpenConversation: false,
        primaryActionLabel: 'End Voice',
        primaryActionHint: null,
        recoveryLabel: null,
        recoveryIcon: null,
        micStateLabel: 'Microphone active',
        captionLabel: '',
        onPrimaryAction: vi.fn(),
        onToggle: vi.fn(),
        onToggleMute: vi.fn(),
        onRecover: vi.fn(),
        openConversationSessionId: null,
        onOpenConversation: vi.fn(),
    };
}

function buildSurface(
    delegatedWork: NonNullable<VoiceSurfaceViewModel['delegatedWork']>,
): VoiceSurfaceViewModel {
    return {
        attemptControl: buildAttempt(),
        activityFeedEnabled: false,
        canBargeIn: true,
        canCancelTurn: false,
        canOpenConversation: false,
        controlsDisabled: false,
        controlsLoading: false,
        delegatedWork,
        expanded: false,
        isMicCaptureActive: true,
        micStateLabel: 'Microphone active',
        mode: 'speaking',
        muteLabel: 'Mute microphone',
        providerLabel: 'OpenAI Realtime',
        startStopLabel: 'End Voice',
        status: 'connected',
        subtitle: null,
        targetLabel: null,
        toggleActivityLabel: 'Toggle voice activity',
        transcriptEntries: [],
        variant: 'sidebar',
        visibleTranscriptEntries: [],
        onBargeIn: vi.fn(),
        onCancelTurn: vi.fn(),
        onOpenConversation: vi.fn(),
        onOpenDelegatedSession: vi.fn(),
        onToggleExpanded: vi.fn(),
    };
}

describe('VoiceGlanceHandoff scoped session subscription (mounted React.Profiler)', () => {
    beforeEach(() => {
        getStorage().setState(initialStorageState, true);
        sessionRuntimeObservations.clear();
        resetServerFeaturesClientForTests();
        setRuntimeFetch(async (input) => new URL(String(input)).pathname === '/v1/features'
            ? Response.json(createRootLayoutFeaturesResponse())
            : new Response(null, { status: 404 }));
    });

    afterEach(() => {
        standardCleanup();
        resetRuntimeFetch();
        resetServerFeaturesClientForTests();
        sessionRuntimeObservations.clear();
        getStorage().setState(initialStorageState, true);
    });

    it('proves all 4 controls: 0 commits on streaming ticks, real status/title updates, target switch detach, and deleteSession/re-seed recovery', async () => {
        // The composer reads the active Home's features on mount. Settle that read before profiling handoff updates.
        expect((await getServerFeaturesSnapshot()).status).toBe('ready');
        const now = Date.now();
        storage.setState((state) => ({
            ...state,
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
                    thinking: true,
                    thinkingAt: now,
                    draft: '',
                    metadata: {
                        path: '/repo-a',
                        host: 'box-a',
                        flavor: 'claude',
                        name: 'Release Audit',
                        summary: { text: 'Release Audit', updatedAt: now },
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
                    draft: '',
                    metadata: {
                        path: '/repo-b',
                        host: 'box-b',
                        flavor: 'codex',
                        name: 'Billing Audit',
                    },
                }),
            },
        }));

        const modelA = buildSurface({
            sessionId: SESSION_A,
            serverId: SERVER_A,
            statusText: 'Fallback A',
            thinking: true,
        });
        const modelB = buildSurface({
            sessionId: SESSION_B,
            serverId: SERVER_B,
            statusText: 'Fallback B',
            thinking: false,
        });

        let commits = 0;
        const screen = await renderScreen(
            <React.Profiler id="voice-glance-handoff-probe" onRender={() => { commits += 1; }}>
                <VoiceGlance model={modelA} presentation="companion" />
            </React.Profiler>,
        );

        try {
            const workingLabel = t(SESSION_STATUS_LABEL_KEYS_V1.thinking);
            const waitingLabel = t(SESSION_STATUS_LABEL_KEYS_V1.waiting);
            const permissionLabel = t(SESSION_STATUS_LABEL_KEYS_V1.permission_required);

            expect(screen.findByTestId('voice-glance-handoff')?.props.accessibilityLabel)
                .toBe(`Release Audit, ${workingLabel}`);
            const baselineCommits = commits;

            // Control 1: Streaming ticks (seq, draft, updatedAt, activeAt while online, meaningfulActivityAt, non-display metadata churn) -> 0 commits.
            for (let index = 2; index <= 6; index += 1) {
                await act(async () => {
                    const prevA = storage.getState().sessions[SESSION_A]!;
                    const prevB = storage.getState().sessions[SESSION_B]!;
                    storage.setState((state) => ({
                        sessions: {
                            ...state.sessions,
                            [SESSION_A]: {
                                ...prevA,
                                seq: index,
                                draft: `handoff draft ${index}`,
                                updatedAt: now + index * 100,
                                activeAt: now + index * 100,
                                meaningfulActivityAt: now + index * 100,
                                metadata: {
                                    ...prevA.metadata!,
                                    host: `box-a-${index}`,
                                    summary: { text: 'Release Audit', updatedAt: now + index * 100 },
                                },
                            },
                            [SESSION_B]: {
                                ...prevB,
                                seq: index + 10,
                                updatedAt: now + index * 200,
                            },
                        },
                    }));
                });
            }

            expect(commits).toBe(baselineCommits);
            expect(screen.findByTestId('voice-glance-handoff')?.props.accessibilityLabel)
                .toBe(`Release Audit, ${workingLabel}`);

            // Control 2: Real status and title transitions trigger >= 1 commit with exact updated output.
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

            expect(commits).toBeGreaterThanOrEqual(baselineCommits + 1);
            expect(screen.findByTestId('voice-glance-handoff')?.props.accessibilityLabel)
                .toBe(`Release Audit, ${waitingLabel}`);

            const commitsAfterIdle = commits;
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
                                    'handoff-perm-1': {
                                        tool: 'Bash',
                                        kind: 'permission',
                                        arguments: { command: 'yarn test' },
                                        createdAt: reqAt,
                                    },
                                },
                                completedRequests: null,
                            },
                        },
                    },
                }));
            });

            expect(commits).toBeGreaterThanOrEqual(commitsAfterIdle + 1);
            expect(screen.findByTestId('voice-glance-handoff')?.props.accessibilityLabel)
                .toBe(`Release Audit, ${permissionLabel}`);

            const commitsAfterPermission = commits;
            await act(async () => {
                const prevA = storage.getState().sessions[SESSION_A]!;
                storage.setState((state) => ({
                    sessions: {
                        ...state.sessions,
                        [SESSION_A]: {
                            ...prevA,
                            metadata: {
                                ...prevA.metadata!,
                                name: 'Renamed Release Audit',
                                summary: { text: 'Renamed Release Audit', updatedAt: Date.now() },
                            },
                        },
                    },
                }));
            });

            expect(commits).toBeGreaterThanOrEqual(commitsAfterPermission + 1);
            expect(screen.findByTestId('voice-glance-handoff')?.props.accessibilityLabel)
                .toBe(`Renamed Release Audit, ${permissionLabel}`);

            // Control 3: Target session switch via screen.update detaches cleanly from old SESSION_A (0 commits on old session changes).
            await screen.update(
                <React.Profiler id="voice-glance-handoff-probe" onRender={() => { commits += 1; }}>
                    <VoiceGlance model={modelB} presentation="companion" />
                </React.Profiler>,
            );
            expect(screen.findByTestId('voice-glance-handoff')?.props.accessibilityLabel)
                .toBe(`Billing Audit, ${waitingLabel}`);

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
                                name: 'Old Session Rename Ignored',
                                summary: { text: 'Old Session Rename Ignored', updatedAt: Date.now() },
                            },
                        },
                    },
                }));
            });

            expect(commits).toBe(commitsAfterSwitch);
            expect(screen.findByTestId('voice-glance-handoff')?.props.accessibilityLabel)
                .toBe(`Billing Audit, ${waitingLabel}`);

            // Control 4: Removal via canonical deleteSession & re-seed recovery.
            await act(async () => {
                storage.getState().deleteSession(SESSION_B, SERVER_B);
            });
            expect(screen.findByTestId('voice-glance-handoff')?.props.accessibilityLabel)
                .toBe('Fallback B');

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
                            flavor: 'codex',
                            name: 'Reseeded Billing Audit',
                        },
                    }),
                ]);
            });
            expect(screen.findByTestId('voice-glance-handoff')?.props.accessibilityLabel)
                .toBe(`Reseeded Billing Audit, ${workingLabel}`);

            const commitsAfterReseed = commits;
            for (let index = 31; index <= 33; index += 1) {
                await act(async () => {
                    const prevB = storage.getState().sessions[SESSION_B]!;
                    storage.setState((state) => ({
                        sessions: {
                            ...state.sessions,
                            [SESSION_B]: {
                                ...prevB,
                                seq: index,
                                draft: `reseed draft ${index}`,
                                updatedAt: Date.now() + index,
                                activeAt: Date.now() + index,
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
