import { describe, expect, it } from 'vitest';

import { resolvePermissionRequestWait, resolveSessionComposerNotice, resolveSessionViewConnectionStatus } from './resolveSessionViewConnectionStatus';
import { canResumeOrContinueSessionWithOptions } from '@/agents/runtime/resumeCapabilities';
import { getInactiveSessionUiState } from '@/components/sessions/model/inactiveSessionUi';
import { resolvePendingActivationBanner } from '@/components/sessions/pending/resolvePendingActivationBanner';
import { writeSessionExplicitStopV1ToMetadata, resolveSessionAutoResumeAdmissionV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { getSessionStatus } from '@/utils/sessions/sessionUtils';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { t } from '@/text';

const baseInput = {
    connectedServicesRestartState: null,
    restartingText: 'restarting connected service',
    switchFailedText: 'switch failed',
    inactiveStatusText: null,
    sessionStatusResuming: false,
    sessionStatusState: 'ready',
    sessionStatusText: 'ready',
    sessionStatusColor: 'status-color',
    sessionStatusDotColor: 'dot-color',
    sessionStatusPulsing: false,
} as const;

describe('resolveSessionViewConnectionStatus', () => {
    it('says that a Run needs a setup answer even without a transcript permission card', () => {
        const now = Date.now();
        const session = { ...createSessionFixture({ active: true, activeAt: now, presence: 'online',
            runtimeActivityState: 'active', runtimeActivityActiveCount: 1, runtimeActivityObservedAt: now,
        }), openApprovalObservedAt: now, waitingForRunSetupAnswer: true };
        const status = getSessionStatus(session, now);
        const line = resolveSessionViewConnectionStatus({ ...baseInput,
            sessionStatusState: status.state, sessionStatusText: status.statusText,
            sessionStatusColor: status.statusColor, sessionStatusDotColor: status.statusDotColor,
            sessionStatusPulsing: status.isPulsing === true, permissionRequest: 'none',
            waitingForRunSetupAnswer: status.waitingForRunSetupAnswer,
        });
        expect(line).toEqual({ text: t('sessionAgentActivity.setupWait.you'), color: status.statusColor,
            dotColor: status.statusDotColor, isPulsing: false });
    });

    it('says an answer’s earlier rights only in the ordinary working words’ place', () => {
        const earlierRights = { text: 'Codex keeps the earlier rights.', canStop: true };
        const working = { ...baseInput, sessionStatusState: 'thinking' as const, sessionStatusText: 'Working…', turnStartedAtMs: 5_000, earlierRights };
        expect(resolveSessionViewConnectionStatus(working)).toMatchObject({ text: earlierRights.text, turnAction: 'stop', wrapText: true,
            working: { word: earlierRights.text, sinceMs: null } });
        expect(resolveSessionViewConnectionStatus({ ...working, earlierRights: { ...earlierRights, canStop: false } })?.turnAction).toBeUndefined();
        for (const urgent of [
            { accountSignedOut: { text: 'signed out', detail: '', color: 'attention' } },
            { sessionStatusState: 'permission_required' as const, permissionRequest: 'card' as const },
            { sessionStatusResuming: true },
        ]) {
            const line = resolveSessionViewConnectionStatus({ ...working, ...urgent });
            expect(line?.text).not.toBe(earlierRights.text);
            expect(line?.turnAction).toBeUndefined();
        }
    });

    it('yields the status sentence to the blocking tray, start failure, and footer in order', () => {
        const notices = { blockingQuestionTrayShown: true, startFailureNoticeShown: true, footerNoticeShown: true };
        const blocking = resolveSessionComposerNotice(notices);
        expect(blocking).toBe('blocking_question');
        expect(resolveSessionViewConnectionStatus({ ...baseInput, composerNotice: blocking })).toBeNull();
        const startFailure = resolveSessionComposerNotice({ ...notices, blockingQuestionTrayShown: false });
        expect(startFailure).toBe('start_failure');
        expect(resolveSessionViewConnectionStatus({ ...baseInput, composerNotice: startFailure })).toBeNull();
        const footer = resolveSessionComposerNotice({ ...notices, blockingQuestionTrayShown: false, startFailureNoticeShown: false });
        expect(footer).toBe('footer');
        expect(resolveSessionViewConnectionStatus({ ...baseInput, composerNotice: footer })).toBeNull();
        expect(resolveSessionViewConnectionStatus({ ...baseInput, sessionStatusState: 'failed', sessionStatusText: 'Lead failed' })?.text)
            .toBe('Lead failed');
    });
    it.each([false, true])('keeps the withdrawal explanation while using existing resume availability (%s)', available => {
        const status = resolveSessionViewConnectionStatus({ ...baseInput, endedReasonText: 'withdrawal explanation',
            inactiveResumeAvailable: available,
            pendingQueue: { line: { text: 'queued', action: 'resume', color: 'quiet' }, countText: null } });
        expect(status?.text).toBe('withdrawal explanation');
        expect(status?.inactiveAction).toBe(available ? 'resume' : undefined);
        expect(status?.pendingQueueAction).toBeUndefined();
    });

    it('says a failed last turn beside the work that goes on, never instead of it', () => {
        const working = { ...baseInput, sessionStatusState: 'background_active', sessionStatusText: 'Working in background',
            sessionStatusPulsing: true, lastTurnFailureText: 'Last turn failed: not signed in' } as const;
        expect(resolveSessionViewConnectionStatus({ ...working, pendingQueue: { line: null, countText: '1 queued' } }))
            .toMatchObject({ text: 'Working in background · Last turn failed: not signed in · 1 queued', isPulsing: true });
        expect(resolveSessionViewConnectionStatus({ ...working, sessionStatusState: 'failed', sessionStatusText: 'Error' })?.text).toBe('Error');
    });

    it('lets what matters more speak before what a message to a colleague’s stopped Session does', () => {
        const peer = { ...baseInput, sessionStatusState: 'disconnected', sessionStatusText: 'stopped', inactiveStatusText: 'inactive',
            peerWake: { running: false, effect: 'wakes', payer: 'team pays' } } as const;
        expect(resolveSessionViewConnectionStatus({ ...peer, pendingQueue: { line: null, countText: '1 queued' } }))
            .toMatchObject({ text: 'wakes · team pays · 1 queued', wrapText: true, isPulsing: false });
        expect(resolveSessionViewConnectionStatus({ ...peer, machineOfflineText: 'computer offline' }))
            .toMatchObject({ text: 'wakes · team pays', detail: 'computer offline' });
        expect(resolveSessionViewConnectionStatus({ ...peer, sessionStatusState: 'failed', sessionStatusText: 'Lead failed' })?.text)
            .not.toContain('wakes');
        expect(resolveSessionViewConnectionStatus({ ...peer, pendingQueue: { line: { text: 'waits for Alice', action: null, color: 'quiet' }, countText: null } })?.text)
            .toBe('waits for Alice');
        expect(resolveSessionViewConnectionStatus({ ...baseInput, peerWake: { running: true, effect: 'running', payer: 'team pays' } }))
            .toMatchObject({ text: 'ready · team pays' });
        expect(resolveSessionViewConnectionStatus({ ...baseInput, peerWake: { running: true, effect: 'running', payer: null } })?.text).toBe('ready');
        expect(resolveSessionViewConnectionStatus({ ...baseInput, sessionStatusState: 'unknown', peerWake: { running: true, effect: 'running', payer: 'team pays' } })?.text)
            .toBe('running · team pays');
    });

    it('says a signed-out Account before any other cause, with Sign in as the one way forward', () => {
        const line = resolveSessionViewConnectionStatus({
            ...baseInput,
            accountSignedOut: { text: 'signed out', detail: 'sign in again', color: 'attention' },
            providerBinding: { text: 'binding changed', action: 'restart', color: 'attention' },
            pendingQueue: { line: { text: 'queued', action: 'resume', color: 'q' }, countText: '1 queued' },
        });
        expect(line).toEqual({ text: 'signed out', detail: 'sign in again', color: 'attention', dotColor: 'attention',
            isPulsing: false, accountAction: 'sign_in' });
    });

    it.each([
        { state: 'person stopped', active: false, reachable: true, canWrite: true, resumable: true, expected: 'resume' },
        { state: 'active', active: true, reachable: true, canWrite: true, resumable: true, expected: undefined },
        { state: 'not resumable', active: false, reachable: true, canWrite: true, resumable: false, expected: undefined },
        { state: 'machine unreachable', active: false, reachable: false, canWrite: true, resumable: true, expected: undefined },
        { state: 'read only', active: false, reachable: true, canWrite: false, resumable: true, expected: undefined },
    ])('selects the existing person Resume for an empty stopped queue, preserving $state eligibility', (scenario) => {
        const metadata = writeSessionExplicitStopV1ToMetadata(
            { flavor: scenario.resumable ? 'codex' : 'unknown-agent',
                ...(scenario.resumable ? { codexSessionId: 'native-session-1' } : {}) },
            { v: 1, cause: 'explicit_stop', requestId: 'person-stop-1', requestedAtMs: 1000 },
        );
        // The persisted CLI/UI Stop shape still holds automatic starts. Recovery selection must
        // offer the existing person action without clearing it or fabricating queued input.
        expect(resolveSessionAutoResumeAdmissionV1({ metadata, machineAvailable: true, authorityAvailable: true }))
            .toBe('held_by_person');
        const isResumable = canResumeOrContinueSessionWithOptions(metadata);
        expect(isResumable).toBe(scenario.resumable);
        const inactive = getInactiveSessionUiState({
            isSessionActive: scenario.active, isResumable, isMachineOnline: scenario.reachable,
        });
        const pending = resolvePendingActivationBanner({
            active: scenario.active, activeAt: 0, machineReachable: scenario.reachable,
            canWrite: scenario.canWrite, pendingMessages: [],
        });
        expect(pending).toBeNull();
        const recoveryEligibility = {
            inactiveResumeAvailable: !scenario.active && isResumable && scenario.reachable && scenario.canWrite,
        };
        const status = resolveSessionViewConnectionStatus({
            ...baseInput,
            ...recoveryEligibility,
            sessionStatusState: scenario.active ? 'ready' : 'disconnected',
            sessionUnservable: !scenario.active,
            inactiveStatusText: inactive.inactiveStatusTextKey,
            pendingQueue: { line: null, countText: null },
        });
        expect(status).toMatchObject({ text: inactive.inactiveStatusTextKey ?? 'ready' });
        if (scenario.expected) expect(status).toHaveProperty('inactiveAction', scenario.expected);
        else expect(status).not.toHaveProperty('inactiveAction');
        expect(metadata.sessionExplicitStopV1.requestId).toBe('person-stop-1');
    });

    it.each(['disconnected', 'stopped'] as const)('offers Keep stopped on reopening an eligible %s Session', (sessionStatusState) => {
        const ownerMetadata = { flavor: 'codex', codexSessionId: 'native-session-1' };
        const heldMetadata = writeSessionExplicitStopV1ToMetadata(ownerMetadata,
            { v: 1, cause: 'explicit_stop', requestId: 'retried-stop', requestedAtMs: 2000 });
        const stopped = {
            ...baseInput,
            inactiveResumeAvailable: true,
            inactiveStatusText: 'Stopped',
            sessionStatusState,
            sessionStatusText: 'Stopped',
            sessionUnservable: true,
        } as const;
        const reopenWith = (ownerMetadataView: unknown, archivedAt: number | null = null) =>
            resolveSessionViewConnectionStatus({
                ...stopped,
                inactiveStop: {
                    session: { metadataLayoutVersion: 1, metadata: ownerMetadata, ownerMetadataView, archivedAt },
                    wakeOnMessageText: 'Next message can restart the Session',
                    canStop: true,
                },
            });

        expect(reopenWith(ownerMetadata)).toMatchObject({
            text: 'Next message can restart the Session',
            inactiveAction: 'stop',
        });
        expect(reopenWith(heldMetadata)).toMatchObject({ text: 'Next message can restart the Session', inactiveAction: 'resume' });
        expect(reopenWith(null)).toMatchObject({ text: 'Stopped', inactiveAction: 'resume' });
        expect(reopenWith({ ...ownerMetadata, sessionExplicitStopV1: false }))
            .toMatchObject({ text: 'Stopped', inactiveAction: 'resume' });
        expect(reopenWith(ownerMetadata, 1500)).toMatchObject({ text: 'Stopped', inactiveAction: 'resume' });
    });

    it.each(['restarting', 'pending_confirmation'] as const)(
        'prioritizes non-terminal connected-service restart state %s as the main status',
        (status) => {
            expect(resolveSessionViewConnectionStatus({
                ...baseInput,
                inactiveResumeAvailable: true,
                connectedServicesRestartState: {
                    status,
                    attemptId: 'manual-auth-switch:1',
                    reason: 'manual_auth_switch',
                    startedAtMs: 1_000,
                },
            })).toEqual({
                text: 'restarting connected service',
                color: 'status-color',
                dotColor: 'dot-color',
                isPulsing: true,
            });
        },
    );

    it('shows failed restart state only when positive failure evidence reaches the shared state', () => {
        expect(resolveSessionViewConnectionStatus({
            ...baseInput,
            inactiveResumeAvailable: true,
            connectedServicesRestartState: {
                status: 'failed',
                attemptId: 'manual-auth-switch:1',
                reason: 'manual_auth_switch',
                startedAtMs: 1_000,
            },
            inactiveStatusText: 'inactive',
        })).toEqual({
            text: 'switch failed',
            color: 'status-color',
            dotColor: 'dot-color',
            isPulsing: false,
        });
    });

    it('lets the canonical resuming lifecycle override the otherwise inactive session copy', () => {
        expect(resolveSessionViewConnectionStatus({
            ...baseInput,
            inactiveStatusText: 'inactive',
            inactiveResumeAvailable: true,
            sessionStatusResuming: true,
            sessionStatusText: 'resuming',
            sessionStatusPulsing: true,
        })).toEqual({
            text: 'resuming',
            color: 'status-color',
            dotColor: 'dot-color',
            isPulsing: true,
        });
    });

    it('says nothing while the runtime state is still unknown: an "unknown" line is not a status', () => {
        expect(resolveSessionViewConnectionStatus({
            ...baseInput,
            sessionStatusState: 'unknown',
            sessionStatusText: 'unknown',
        })).toBeNull();
    });

    it('still speaks for an unknown runtime when there is a real fact to state', () => {
        expect(resolveSessionViewConnectionStatus({
            ...baseInput,
            sessionStatusState: 'unknown',
            sessionStatusText: 'unknown',
            inactiveStatusText: 'inactive',
        })?.text).toBe('inactive');
        expect(resolveSessionViewConnectionStatus({
            ...baseInput,
            sessionStatusState: 'unknown',
            sessionStatusText: 'unknown',
            connectedServicesRestartState: {
                status: 'restarting',
                attemptId: 'manual-auth-switch:1',
                reason: 'manual_auth_switch',
                startedAtMs: 1_000,
            },
        })?.text).toBe('restarting connected service');
    });

    describe('one line, highest-priority cause wins', () => {
        const providerBinding = {
            text: 'Provider settings changed',
            detail: 'This session is still using the Gateway · Work configuration it started with.',
            action: 'restart',
            color: 'attention-color',
        } as const;
        const restarting = {
            status: 'restarting',
            attemptId: 'manual-auth-switch:1',
            reason: 'manual_auth_switch',
            startedAtMs: 1_000,
        } as const;

        it('states a Provider binding change over the ordinary and inactive status, with its detail and action', () => {
            expect(resolveSessionViewConnectionStatus({
                ...baseInput,
                inactiveStatusText: 'inactive',
                inactiveResumeAvailable: true,
                providerBinding,
            })).toEqual({
                text: 'Provider settings changed',
                detail: 'This session is still using the Gateway · Work configuration it started with.',
                color: 'attention-color',
                dotColor: 'attention-color',
                isPulsing: false,
                providerBindingAction: 'restart',
            });
        });

        it('speaks for a Provider binding before the runtime has been observed', () => {
            expect(resolveSessionViewConnectionStatus({
                ...baseInput,
                sessionStatusState: 'unknown',
                sessionStatusText: 'unknown',
                providerBinding,
            })?.text).toBe('Provider settings changed');
        });

        it('keeps the line without an action when the binding offers none the viewer can take', () => {
            const status = resolveSessionViewConnectionStatus({
                ...baseInput,
                providerBinding: { ...providerBinding, action: null },
            });
            expect(status?.text).toBe('Provider settings changed');
            expect(status?.providerBindingAction).toBeUndefined();
        });

        it('yields to a session the machine or runtime cannot serve: that cause comes first', () => {
            expect(resolveSessionViewConnectionStatus({
                ...baseInput,
                sessionStatusState: 'disconnected',
                sessionStatusText: 'machine offline',
                sessionUnservable: true,
                providerBinding,
            })).toEqual({
                text: 'machine offline',
                color: 'status-color',
                dotColor: 'dot-color',
                isPulsing: false,
            });
        });

        it('keeps failed-turn news and queued input visible alongside specific Provider recovery', () => {
            const status = resolveSessionViewConnectionStatus({
                ...baseInput,
                sessionStatusState: 'failed',
                sessionStatusText: 'Error',
                sessionUnservable: true,
                providerBinding,
                pendingQueue: { line: null, countText: '1 queued' },
            });
            expect(status).toMatchObject({
                text: 'Error · 1 queued',
                providerBindingAction: 'restart',
                detail: providerBinding.detail,
            });
        });

        it('says why the turn failed when the shared credential refused it, never only that it failed', () => {
            const refusal = { text: 'A shared credential refused this request · Tokens · 0 remaining', wrapText: true, wrapAction: true,
                statesFailure: true, action: 'choose-model', color: 'attention-color' } as const;
            const expected = { text: refusal.text, wrapText: true, wrapAction: true, providerBindingAction: 'choose-model' };
            expect(resolveSessionViewConnectionStatus({ ...baseInput, providerBinding: refusal })).toMatchObject(expected);
            const failed = { ...baseInput, sessionStatusState: 'failed', sessionStatusText: 'Error', sessionUnservable: true, providerBinding: refusal } as const;
            expect(resolveSessionViewConnectionStatus(failed)).toMatchObject(expected);
            expect(resolveSessionViewConnectionStatus({ ...failed, pendingQueue: { line: null, countText: '1 queued' } })?.text)
                .toBe(`${refusal.text} · 1 queued`);
        });

        it.each(['permission_required', 'action_required'] as const)(
            'keeps a request visible alongside binding recovery (%s)',
            (state) => {
                const status = resolveSessionViewConnectionStatus({
                    ...baseInput,
                    inactiveResumeAvailable: true,
                    sessionStatusState: state,
                    sessionStatusText: 'Permission required',
                    providerBinding,
                    pendingQueue: { line: null, countText: '1 queued' },
                });
                expect(status?.text).toBe('Permission required · 1 queued');
                expect(status?.providerBindingAction).toBe('restart');
                expect(status).not.toHaveProperty('inactiveAction');
            },
        );

        it.each(['failed', 'permission_required', 'action_required', 'usage_limited', 'stopped'] as const)(
            'keeps canonical %s news ahead of generic inactive copy',
            (state) => {
                const status = resolveSessionViewConnectionStatus({
                    ...baseInput,
                    sessionStatusState: state,
                    sessionStatusText: 'canonical status',
                    sessionUnservable: state === 'failed',
                    inactiveStatusText: 'Inactive (machine offline)',
                    inactiveDetail: 'Machine offline',
                    inactiveResumeAvailable: true,
                });
                expect(status?.text).toBe('canonical status');
                expect(status).not.toHaveProperty('detail');
                if (state === 'permission_required' || state === 'action_required') {
                    expect(status).not.toHaveProperty('inactiveAction');
                }
            },
        );

        it('yields to resuming, a restart in progress and a failed switch', () => {
            expect(resolveSessionViewConnectionStatus({
                ...baseInput,
                sessionStatusResuming: true,
                sessionStatusText: 'resuming',
                providerBinding,
            })?.text).toBe('resuming');
            expect(resolveSessionViewConnectionStatus({
                ...baseInput,
                connectedServicesRestartState: restarting,
                providerBinding,
            })?.text).toBe('restarting connected service');
            expect(resolveSessionViewConnectionStatus({
                ...baseInput,
                connectedServicesRestartState: { ...restarting, status: 'failed' },
                providerBinding,
            })?.text).toBe('switch failed');
        });

        describe('the pending queue', () => {
            const queuedLine = {
                text: 'Message queued',
                detail: 'This inactive session has queued input. Resume it when you are ready.',
                action: 'resume',
                color: 'quiet-color',
            } as const;

            it('states a queued message waiting on an inactive session as the line, with its one action', () => {
                expect(resolveSessionViewConnectionStatus({
                    ...baseInput,
                    inactiveStatusText: 'Inactive (resumable)',
                    inactiveResumeAvailable: true,
                    pendingQueue: { line: queuedLine, countText: '1 queued' },
                })).toEqual({
                    text: 'Message queued',
                    detail: 'This inactive session has queued input. Resume it when you are ready.',
                    color: 'quiet-color',
                    dotColor: 'quiet-color',
                    isPulsing: false,
                    pendingQueueAction: 'resume',
                });
            });

            it('outranks a machine that cannot serve the session, because the queued line already names it', () => {
                const status = resolveSessionViewConnectionStatus({
                    ...baseInput,
                    sessionStatusState: 'disconnected',
                    sessionStatusText: 'machine offline',
                    sessionUnservable: true,
                    providerBinding,
                    pendingQueue: { line: { ...queuedLine, text: 'Machine offline · message queued', action: 'process_when_online' }, countText: null },
                });
                expect(status?.text).toBe('Machine offline · message queued');
                expect(status?.pendingQueueAction).toBe('process_when_online');
                expect(status?.providerBindingAction).toBeUndefined();
            });

            it('yields to resuming, a restart and the guard\'s warning, and outranks its stopped line', () => {
                const pendingQueue = { line: queuedLine, countText: null };
                expect(resolveSessionViewConnectionStatus({
                    ...baseInput, sessionStatusResuming: true, sessionStatusText: 'resuming', pendingQueue,
                })?.text).toBe('resuming');
                expect(resolveSessionViewConnectionStatus({
                    ...baseInput, connectedServicesRestartState: restarting, pendingQueue,
                })?.text).toBe('restarting connected service');
                const inks = { attentionColor: 'attention-color', quietColor: 'quiet-color' };
                expect(resolveSessionViewConnectionStatus({
                    ...baseInput,
                    pendingQueue,
                    guard: { state: { kind: 'warning', text: 'Stopping soon', countdownTo: 1_000, action: 'keep_running' }, ...inks },
                })?.text).toBe('Stopping soon');
                // The stopped line promises that a message wakes the Session: one that still waits must keep its recovery.
                expect(resolveSessionViewConnectionStatus({
                    ...baseInput,
                    pendingQueue,
                    guard: { state: { kind: 'stopped', text: 'Stopped by the machine guard', placeholder: 'Send to wake it' }, ...inks },
                })).toMatchObject({ text: 'Message queued', pendingQueueAction: 'resume' });
            });

            it('shows the Home reply recovery step with the sign-in action', () => {
                const cloudSignInAction = {
                    label: 'Open account',
                    detail: 'Select Allow under Cloud Sessions.',
                    onPress: () => {},
                };
                expect(resolveSessionViewConnectionStatus({
                    ...baseInput,
                    sessionStatusState: 'thinking',
                    sessionStatusText: 'Cursor needs sign-in',
                    cloudSignInAction,
                })).toMatchObject({
                    text: 'Cursor needs sign-in',
                    detail: cloudSignInAction.detail,
                    action: { onPress: cloudSignInAction.onPress },
                });
            });

            it('adds the queue size to an ordinary status instead of a separate header', () => {
                expect(resolveSessionViewConnectionStatus({
                    ...baseInput,
                    sessionStatusState: 'thinking',
                    sessionStatusText: 'Thinking',
                    sessionStatusPulsing: true,
                    pendingQueue: { line: null, countText: '2 queued' },
                })).toEqual({
                    text: 'Thinking · 2 queued',
                    working: { word: 'Thinking', sinceMs: null },
                    color: 'status-color',
                    dotColor: 'dot-color',
                    isPulsing: true,
                });
            });

            it('says since when the Agent works, from the turn\'s own start, and only while it works', () => {
                const working = { ...baseInput, sessionStatusState: 'thinking' as const, sessionStatusText: 'Working…', turnStartedAtMs: 5_000 };
                expect(resolveSessionViewConnectionStatus({ ...working, pendingQueue: { line: null, countText: '2 queued' } }))
                    .toMatchObject({ text: 'Working · 2 queued', working: { word: 'Working', sinceMs: 5_000 } });
                // No known start: the word keeps its ellipsis and nothing counts.
                expect(resolveSessionViewConnectionStatus({ ...working, turnStartedAtMs: null }))
                    .toMatchObject({ text: 'Working…', working: { word: 'Working…', sinceMs: null } });
                expect(resolveSessionViewConnectionStatus({ ...working, sessionStatusState: 'permission_required', sessionStatusText: 'Permission required' })?.working)
                    .toBeUndefined();
                expect(resolveSessionViewConnectionStatus({ ...working, connectedServicesRestartState: {
                    status: 'restarting', attemptId: 'manual-auth-switch:1', reason: 'manual_auth_switch', startedAtMs: 1_000 } })?.working).toBeUndefined();
            });

            it('carries the inactive cause\'s explanation as the line\'s detail instead of a card', () => {
                expect(resolveSessionViewConnectionStatus({
                    ...baseInput,
                    sessionStatusState: 'disconnected',
                    sessionStatusText: 'machine offline',
                    inactiveStatusText: 'Inactive (machine offline)',
                    inactiveDetail: '“Studio” is offline, so Happier can’t resume this session yet.',
                    sessionUnservable: true,
                })).toEqual({
                    text: 'Inactive (machine offline)',
                    detail: '“Studio” is offline, so Happier can’t resume this session yet.',
                    color: 'status-color',
                    dotColor: 'dot-color',
                    isPulsing: false,
                });
            });

            it('lets resuming speak alone: the resume is what delivers the queue', () => {
                expect(resolveSessionViewConnectionStatus({
                    ...baseInput,
                    sessionStatusResuming: true,
                    sessionStatusText: 'resuming',
                    pendingQueue: { line: null, countText: '1 queued' },
                })?.text).toBe('resuming');
            });

            it('never appends the size to a cause that already owns the line', () => {
                expect(resolveSessionViewConnectionStatus({
                    ...baseInput,
                    providerBinding,
                    pendingQueue: { line: null, countText: '2 queued' },
                })?.text).toBe('Provider settings changed');
            });

            it('states the queue alone while the runtime has not been observed yet', () => {
                expect(resolveSessionViewConnectionStatus({
                    ...baseInput,
                    sessionStatusState: 'unknown',
                    sessionStatusText: 'unknown',
                    pendingQueue: { line: null, countText: '1 queued' },
                })?.text).toBe('1 queued');
            });
        });

        it('yields to the machine guard', () => {
            expect(resolveSessionViewConnectionStatus({
                ...baseInput,
                providerBinding,
                inactiveResumeAvailable: true,
                guard: {
                    state: { kind: 'stopped', text: 'Stopped by the machine guard', placeholder: 'Send to wake it' },
                    attentionColor: 'attention-color',
                    quietColor: 'quiet-color',
                },
            })?.text).toBe('Stopped by the machine guard');
        });
    });

    it('leaves the usage limit to its recovery card while that card is shown', () => {
        const usageLimited = { ...baseInput, sessionStatusState: 'usage_limited', sessionStatusText: 'Usage limit reached' } as const;
        expect(resolveSessionViewConnectionStatus({ ...usageLimited, usageLimitRecoveryCardShown: true })).toBeNull();
        expect(resolveSessionViewConnectionStatus({ ...usageLimited, usageLimitRecoveryCardShown: true,
            pendingQueue: { line: null, countText: '1 queued' } })?.text).toBe('1 queued');
        // Hidden behind its badge, the card no longer says it, so the line does.
        expect(resolveSessionViewConnectionStatus({ ...usageLimited, usageLimitRecoveryCardShown: false })?.text)
            .toBe('Usage limit reached');
    });

    it('says that the machine is away, quietly, while the status still names a request whose answer the Home keeps', () => {
        const answered = resolvePermissionRequestWait({ statusSaysPermission: true, presentedRequestCount: 0, requestsAnswered: true, machineReachable: false });
        for (const sessionStatusState of ['permission_required', 'action_required'] as const) {
            const asking = { ...baseInput, sessionStatusState, sessionStatusText: 'Permission required', sessionStatusColor: 'amber', sessionStatusDotColor: 'amber',
                guard: { state: null, attentionColor: 'amber', quietColor: 'grey' }, permissionRequest: answered } as const;
            expect(resolveSessionViewConnectionStatus({ ...asking, machineOfflineText: 'Box is offline' })).toMatchObject({ text: 'Box is offline', color: 'grey', dotColor: 'grey' });
            // The machine answers again and takes the answer: nothing to say.
            expect(resolveSessionViewConnectionStatus(asking)).toBeNull();
        }
        // Another request is still open: the line speaks for it.
        expect(resolvePermissionRequestWait({ statusSaysPermission: true, presentedRequestCount: 0, openRequestCount: 1, machineReachable: false })).toBe('unreachable');
    });

    it('says a waiting permission request once: its card, a reason when it cannot be answered here, nothing when none waits', () => {
        const asking = { ...baseInput, sessionStatusState: 'permission_required', sessionStatusText: 'Permission required',
            permissionUnreachableLine: { text: 'Permission required · machine offline', detail: 'answer it when the machine is back' } } as const;
        // The approval card says it: the line yields (only a queue count remains).
        const card = resolvePermissionRequestWait({ statusSaysPermission: true, presentedRequestCount: 1, machineReachable: false });
        expect(card).toBe('card');
        expect(resolveSessionViewConnectionStatus({ ...asking, permissionRequest: card })).toBeNull();
        expect(resolveSessionViewConnectionStatus({ ...asking, permissionRequest: card,
            pendingQueue: { line: null, countText: '1 queued' } })?.text).toBe('1 queued');
        // Status says a request waits, no card can show it and the machine is offline: the line gives the reason.
        const unreachable = resolvePermissionRequestWait({ statusSaysPermission: true, presentedRequestCount: 0, machineReachable: false });
        expect(unreachable).toBe('unreachable');
        expect(resolveSessionViewConnectionStatus({ ...asking, permissionRequest: unreachable })).toMatchObject({
            text: 'Permission required · machine offline', detail: 'answer it when the machine is back' });
        // The Session went quiet with its machine: its status no longer says it, the open request does.
        const quiet = resolvePermissionRequestWait({ statusSaysPermission: false, openRequestCount: 1, presentedRequestCount: 0, machineReachable: false });
        expect(quiet).toBe('unreachable');
        expect(resolveSessionViewConnectionStatus({ ...asking, sessionStatusState: 'disconnected', sessionStatusText: 'Offline',
            inactiveStatusText: 'Inactive (machine offline)', permissionRequest: quiet })).toMatchObject({
            text: 'Permission required · machine offline', detail: 'answer it when the machine is back' });
        expect(resolvePermissionRequestWait({ statusSaysPermission: false, openRequestCount: 1, presentedRequestCount: 0, machineReachable: true })).toBe('none');
        // Reachable and nothing pending: no request waits, so no permission line.
        const none = resolvePermissionRequestWait({ statusSaysPermission: true, presentedRequestCount: 0, machineReachable: true });
        expect(none).toBe('none');
        expect(resolveSessionViewConnectionStatus({ ...asking, permissionRequest: none })).toBeNull();
        expect(resolvePermissionRequestWait({ statusSaysPermission: false, presentedRequestCount: 0, machineReachable: false })).toBe('none');
        // Somebody else's to answer: the line says so, even while the machine is offline ("answer it here" would be wrong).
        const owner = resolvePermissionRequestWait({ statusSaysPermission: true, presentedRequestCount: 0, machineReachable: false, waitsForOwner: true });
        expect(resolveSessionViewConnectionStatus({ ...asking, sessionStatusText: 'Waiting for the owner', permissionRequest: owner })?.text)
            .toBe('Waiting for the owner');
    });

    it('offers no second Resume on the status line while the usage-limit card shows', () => {
        const online = { ...baseInput, sessionStatusState: 'ready' as const, sessionStatusText: 'Online', inactiveResumeAvailable: true };
        expect(resolveSessionViewConnectionStatus(online)?.inactiveAction).toBe('resume');
        const withCard = resolveSessionViewConnectionStatus({ ...online, usageLimitRecoveryCardShown: true });
        expect(withCard?.text).toBe('Online');
        expect(withCard?.inactiveAction).toBeUndefined();
    });

    it('leaves a usage limit to its recovery card even when queued input is blocked behind it', () => {
        const blocked = { ...baseInput, sessionStatusState: 'action_required', inactiveStatusText: null,
            pendingQueue: { line: { text: 'Runtime configuration is blocking delivery', action: 'choose_account', color: 'attention' },
                countText: '1 queued' } } as const;
        expect(resolveSessionViewConnectionStatus(blocked)?.text).toBe('Runtime configuration is blocking delivery');
        expect(resolveSessionViewConnectionStatus({ ...blocked, usageLimitRecoveryCardShown: true })).toMatchObject({ text: '1 queued' });
        expect(resolveSessionViewConnectionStatus({ ...blocked, usageLimitRecoveryCardShown: true })).not.toHaveProperty('pendingQueueAction');
    });

    it('leaves a refused start to its "Couldn\'t start" notice: no second Inactive line or Resume', () => {
        const inactive = { ...baseInput, sessionStatusState: 'disconnected', inactiveStatusText: 'Inactive (resumable)',
            inactiveResumeAvailable: true } as const;
        expect(resolveSessionViewConnectionStatus(inactive)).toMatchObject({ text: 'Inactive (resumable)', inactiveAction: 'resume' });
        expect(resolveSessionViewConnectionStatus({ ...inactive, composerNotice: 'start_failure' })).toBeNull();
        expect(resolveSessionViewConnectionStatus({ ...inactive, composerNotice: 'start_failure',
            pendingQueue: { line: null, countText: '1 queued' } })).toMatchObject({ text: '1 queued' });
    });

    it('lets a refused start\'s notice keep its one cause and Retry over a queue line that would resume the same Session', () => {
        // DESIGN-ACCEPT-152 #38: the notice said the cause with Retry while the line said "Stopped by you · Resume" (PF1: one handler).
        const stopped = { ...baseInput, sessionStatusState: 'disconnected', inactiveStatusText: 'Inactive (resumable)',
            inactiveResumeAvailable: true, composerNotice: 'start_failure',
            pendingQueue: { line: { text: 'Stopped by you', action: 'resume', color: 'status-color' }, countText: '1 queued' } } as const;
        expect(resolveSessionViewConnectionStatus(stopped)).toEqual({ text: '1 queued', color: 'status-color', dotColor: 'dot-color', isPulsing: false });
        // A different cause with its own recovery still speaks.
        const account = { ...stopped, pendingQueue: { line: { text: 'Choose an account', action: 'choose_account', color: 'attention' }, countText: '1 queued' } } as const;
        expect(resolveSessionViewConnectionStatus(account)).toMatchObject({ text: 'Choose an account', pendingQueueAction: 'choose_account' });
    });

    it('leaves a starting launch to its first message: no second "Starting session…" line, Resume or Ask Happier', () => {
        // QA-SESSION-1109 D18: the first bubble and the line both said "Starting session…".
        const starting = { ...baseInput, sessionStatusState: 'disconnected', inactiveStatusText: 'Inactive (resumable)',
            inactiveResumeAvailable: true, launchOutcomeShown: true } as const;
        expect(resolveSessionViewConnectionStatus(starting)).toBeNull();
        expect(resolveSessionViewConnectionStatus({ ...starting, pendingQueue: { line: null, countText: '1 queued' } }))
            .toEqual({ text: '1 queued', color: 'status-color', dotColor: 'dot-color', isPulsing: false });
    });

    it('says Stopped with Resume, not Ready, after the person stopped a Session whose last turn was done', () => {
        const stopped = { ...baseInput, stoppedByPersonText: 'Stopped', inactiveResumeAvailable: true } as const;
        expect(resolveSessionViewConnectionStatus(stopped)).toMatchObject({ text: 'Stopped', inactiveAction: 'resume' });
        expect(resolveSessionViewConnectionStatus({ ...stopped, sessionStatusState: 'failed', sessionStatusText: 'Error' })?.text).toBe('Error');
        // An offline computer is the reason that counts while it lasts.
        expect(resolveSessionViewConnectionStatus({ ...stopped, inactiveResumeAvailable: false, machineOfflineText: 'Laptop offline' })?.text).toBe('Laptop offline');
    });

    it('does not say Ready while an approval ask waits in its card, and keeps the queue count', () => {
        // DESIGN-ACCEPT-152 fix 17 (#1, #14, #21, #31): "Ready" read beside a waiting Take-a-screenshot ask.
        const waiting = { ...baseInput, sessionStatusText: 'Ready', approvalAskWaiting: true };
        expect(resolveSessionViewConnectionStatus(waiting)).toBeNull();
        expect(resolveSessionViewConnectionStatus({ ...waiting, pendingQueue: { line: null, countText: '1 queued' } }))
            .toEqual({ text: '1 queued', color: 'status-color', dotColor: 'dot-color', isPulsing: false });
        // A working, failed or stopped Session still says so; only the all-clear word stands down.
        expect(resolveSessionViewConnectionStatus({ ...waiting, sessionStatusState: 'thinking', sessionStatusText: 'Thinking' })?.text)
            .toBe('Thinking');
        expect(resolveSessionViewConnectionStatus({ ...baseInput, sessionStatusText: 'Ready' })?.text).toBe('Ready');
    });
});
