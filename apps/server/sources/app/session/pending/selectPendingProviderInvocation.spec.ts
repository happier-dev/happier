import { describe, expect, it, vi } from 'vitest';

import { isUnavailablePendingProviderPredecessor, readPendingSteerCustody, selectPendingProviderInvocation } from './selectPendingProviderInvocation';

const row = (localId: string, kind: 'enqueue' | 'steer_if_active' | 'steer_now' | 'send_now', position: number) => ({
    localId,
    position,
    requestedAction: { v: 1 as const, kind },
});

describe('selectPendingProviderInvocation', () => {
    const personReceipt = { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'account-1',
        sessionRelationship: 'owner', verifiedPresentUser: true };
    const reportReceipt = { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'account-1', sessionRelationship: 'owner', followDeliveryV1: {
        v: 1, delivery: 'wake', event: { kind: 'finished' },
        original: { sourceSessionId: 'helper-1', sourceTurn: { id: 'turn-1', status: 'completed' } },
    } };
    const report = { ...row('report', 'enqueue', 1), autonomousExchangeCause: 'agent_session', inputAdmissionReceipt: reportReceipt };
    const person = { ...row('person', 'enqueue', 3), messageRole: 'user', inputAdmissionReceipt: personReceipt };
    const selectFifo = (rows: Parameters<typeof selectPendingProviderInvocation>[0]['rows'], allowPersonBeforeReports = true) => selectPendingProviderInvocation({
        rows, foregroundState: 'ready', deliveryTiming: 'after_foreground_ready', readRuntimeActivity: () => 'idle', allowPersonBeforeReports,
    });

    describe.each([
        { recipient: 'Session', allowPersonBeforeReports: true },
        { recipient: 'Run', allowPersonBeforeReports: false },
    ])('idle $recipient with a check-in hold', ({ allowPersonBeforeReports }) => {
        const held = { ...row('held', 'enqueue', 1), deliveryState: 'blocked',
            deliveryBlockedReason: 'autonomous_check_in', autonomousExchangeCause: 'agent_session' };
        const machineReceipt = { v: 1, issuer: 'authenticatedMachine',
            admittedTarget: { homeId: 'home', accountId: 'account-1', sessionId: 'session', machineId: 'machine', installationId: 'installation' } };
        const direct = (id: string, position: number) => ({
            ...row(id, 'enqueue', position), messageRole: 'user', inputAdmissionReceipt: machineReceipt,
        });
        const select = (...later: Parameters<typeof selectPendingProviderInvocation>[0]['rows']) =>
            selectFifo([held, ...later], allowPersonBeforeReports);

        it('claims a machine-carried person message without verifiedPresentUser', () => {
            expect(select(direct('person', 2))).toEqual({ localId: 'person', providerAction: 'send' });
        });

        it('claims a returned answer that keeps Follow context', () => {
            expect(select({ ...direct('answer', 2), autonomousExchangeCause: 'returned_answer',
                inputAdmissionReceipt: { ...machineReceipt, followDeliveryV1: reportReceipt.followDeliveryV1 } }))
                .toEqual({ localId: 'answer', providerAction: 'send' });
        });

        it('leaves a causally settled agent message waiting even with a direct receipt', () => {
            expect(select({ ...direct('agent', 2), autonomousExchangeCause: 'agent_session', inputAdmissionReceipt: personReceipt }))
                .toEqual({ deferredReason: 'waiting_for_predecessor' });
        });

        it('claims a Workflow or Automation step with its direct machine receipt', () => {
            expect(select(direct('workflow-step', 2))).toEqual({ localId: 'workflow-step', providerAction: 'send' });
        });

        it('keeps two held exchanges and quiet Follow context waiting while admitting the next direct input', () => {
            const anotherHold = { ...held, localId: 'another-exchange', position: 2 };
            const quiet = { ...direct('quiet-context', 3),
                inputAdmissionReceipt: { ...machineReceipt,
                    followDeliveryV1: { ...reportReceipt.followDeliveryV1, delivery: 'next_turn' } } };
            const fileNote = { ...direct('file-note', 4),
                inputAdmissionReceipt: { ...machineReceipt, nextTurnNote: 'file_review_note.v1' } };
            expect(select(anotherHold, quiet, fileNote)).toEqual({ deferredReason: 'waiting_for_predecessor' });
            expect(select(anotherHold, quiet, fileNote, direct('later-person', 5)))
                .toEqual({ localId: 'later-person', providerAction: 'send' });
        });
    });

    it('sends the first person input ahead of an unclaimed prefix of Follow reports', () => {
        const workflowReport = { ...row('workflow-report', 'enqueue', 2), autonomousExchangeCause: null,
            inputAdmissionReceipt: { ...reportReceipt, followDeliveryV1: { ...reportReceipt.followDeliveryV1,
                original: { source: { kind: 'workflow_run', runId: 'workflow-run-1' }, revision: 1 } } } };
        expect(selectFifo([{ ...person, localId: 'second-person', position: 4 }, workflowReport, person, report]))
            .toEqual({ localId: 'person', providerAction: 'send' });
        expect(selectFifo([workflowReport, report])).toEqual({ localId: 'report', providerAction: 'send' });
        expect(selectFifo([report, workflowReport, person], false)).toEqual({ localId: 'report', providerAction: 'send' });
    });

    it('sends a machine-admitted person input before helper finishes and quiet Follow context', () => {
        const quiet = { ...row('quiet', 'enqueue', 2), inputAdmissionReceipt: { ...reportReceipt, followDeliveryV1: {
            v: 1, delivery: 'next_turn', event: { kind: 'person_wrote' },
            original: { sourceSessionId: 'helper-1', sourceMessage: { localId: 'original', seq: 1 } },
        } } };
        const machineAdmittedPerson = { ...person, inputAdmissionReceipt: { ...personReceipt, issuer: 'authenticatedMachine',
            admittedTarget: { homeId: 'home', accountId: 'account-1', sessionId: 'session', machineId: 'machine', installationId: 'installation' },
        } };
        expect(selectFifo([report, quiet, machineAdmittedPerson]))
            .toEqual({ localId: 'person', providerAction: 'send' });
        expect(selectFifo([quiet, machineAdmittedPerson])).toEqual({ localId: 'quiet', providerAction: 'send' });
    });

    it.each([
        { ...row('agent-question', 'enqueue', 2), messageRole: 'user', autonomousExchangeCause: 'agent_session',
            inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' } },
        { ...report, localId: 'already-claimed', position: 2, deliveryState: 'delivering', providerAction: 'send' },
        { ...report, localId: 'blocked-report', position: 2, deliveryState: 'blocked', deliveryBlockedReason: 'autonomous_check_in' },
        { ...row('reaction', 'enqueue', 2), messageRole: 'user', inputAdmissionReceipt: { ...personReceipt, eventKind: 'reaction' } },
    ])('keeps the person behind a report followed by $localId', predecessor => {
        expect(selectFifo([report, predecessor, person])).toEqual({ localId: 'report', providerAction: 'send' });
    });

    it.each([
        ['provider_rejected_before_acceptance', 'input_stopped_before_read'],
        ['delivery_outcome_uncertain', 'input_stopped_delivery_uncertain'],
        ['delivery_outcome_uncertain', 'input_delivery_unconfirmed'],
    ])('selects later input according to the predecessor outcome (%s, %s)', (reason, code) => {
        const stopped = {
            ...row('earlier', 'steer_if_active', 1),
            deliveryState: 'blocked',
            deliveryBlockedReason: reason,
            deliveryFailure: { code },
            providerAction: 'steer',
            inputAdmissionReceipt: null,
            autonomousExchangeCause: null,
        };
        const next = row('later', 'enqueue', 2);
        const select = (runId: string | null) => selectPendingProviderInvocation({
            rows: isUnavailablePendingProviderPredecessor(runId, stopped) ? [next] : [stopped, next],
            foregroundState: 'ready',
            deliveryTiming: 'after_foreground_ready',
            readRuntimeActivity: () => 'idle',
        });
        const expected = code === 'input_delivery_unconfirmed'
            ? { deferredReason: 'waiting_for_predecessor' }
            : { localId: 'later', providerAction: 'send' };
        expect(select(null)).toEqual(expected);
        expect(select('run-1')).toEqual(expected);
    });

    it('steers only a compatible waiting head after earlier steering settles', () => {
        const held = { ...row('held', 'enqueue', 1), deliveryState: 'delivering', providerAction: 'steer' };
        const first = row('first', 'enqueue', 2);
        const second = row('second', 'enqueue', 3);
        const options = {
            foregroundState: 'active_steerable' as const,
            deliveryTiming: 'after_foreground_ready' as const,
            readRuntimeActivity: () => 'active' as const,
            steerPipelineOpen: true,
        };
        const withTogether = { ...options, canSteerWaitingInput: (candidate: { localId: string }) => candidate.localId !== 'first' };
        expect(selectPendingProviderInvocation({ ...withTogether, rows: [second, held, first] }))
            .toEqual({ deferredReason: 'waiting_for_predecessor' });
        expect(selectPendingProviderInvocation({ ...withTogether, rows: [second, held] }))
            .toEqual({ deferredReason: 'waiting_for_predecessor' });
        expect(selectPendingProviderInvocation({ ...withTogether, rows: [second], steerPipelineOpen: false }))
            .toEqual({ localId: 'second', providerAction: 'steer' });
        expect(selectPendingProviderInvocation({ ...options, rows: [second, held] }))
            .toEqual({ deferredReason: 'waiting_for_predecessor' });
        expect(selectPendingProviderInvocation({ ...withTogether, rows: [second], steerPipelineOpen: false,
            explicitActionsOnly: 'waiting_for_quota_reset' })).toEqual({ deferredReason: 'waiting_for_quota_reset' });
        expect(selectPendingProviderInvocation({ ...withTogether, rows: [{ ...first, deliveryBlockedReason: 'conditional_steer_unavailable' }, second],
            steerPipelineOpen: false, canSteerWaitingInput: () => true }))
            .toEqual({ deferredReason: 'waiting_for_foreground_turn' });
        expect(selectPendingProviderInvocation({ ...withTogether, rows: [second], steerPipelineOpen: false,
            foregroundState: 'active_unsteerable' })).toEqual({ deferredReason: 'waiting_for_foreground_turn' });
    });

    it('claims explicit Run recovery ahead of unclaimed blocked input only while ready', () => {
        const recovery = { localId: 'recovery', position: 2, requestedAction: { v: 2, kind: 'recover_execution_run' } };
        const readRuntimeActivity = vi.fn(() => 'active' as const);
        const blocked = { ...row('old', 'enqueue', 1), deliveryState: 'blocked', deliveryBlockedReason: 'session_input_target_unavailable' };
        expect(selectPendingProviderInvocation({ rows: [blocked, recovery], foregroundState: 'ready',
            deliveryTiming: 'after_runtime_idle', readRuntimeActivity })).toEqual({ localId: 'recovery', providerAction: 'send' });
        expect(readRuntimeActivity).not.toHaveBeenCalled();
        for (const foregroundState of ['active_steerable', 'active_unsteerable'] as const) {
            expect(selectPendingProviderInvocation({ rows: [recovery], foregroundState,
                deliveryTiming: 'after_foreground_ready', readRuntimeActivity })).toEqual({ deferredReason: 'waiting_for_foreground_turn' });
        }
        expect(selectPendingProviderInvocation({ rows: [{ ...blocked, deliveryState: 'delivering' }, recovery],
            foregroundState: 'ready', deliveryTiming: 'after_foreground_ready', readRuntimeActivity }))
            .toEqual({ deferredReason: 'waiting_for_predecessor' });
    });

    it('pipelines a further steer behind unresolved steer claims only while the turn is steerable', () => {
        const select = (rows: Parameters<typeof selectPendingProviderInvocation>[0]['rows'],
            foregroundState: 'ready' | 'active_steerable' = 'active_steerable') => selectPendingProviderInvocation({
            rows, foregroundState, deliveryTiming: 'after_foreground_ready', readRuntimeActivity: () => 'idle',
            steerPipelineOpen: readPendingSteerCustody(rows, foregroundState, ['held-steer', 'held-send']).steerPipelineOpen,
        });
        const heldSteer = { ...row('held-steer', 'steer_if_active', 1), deliveryState: 'delivering', providerAction: 'steer' };
        const heldSend = { ...row('held-send', 'enqueue', 1), deliveryState: 'delivering', providerAction: 'send' };

        // The provider queues steers natively and injects them together at its next input boundary.
        expect(select([heldSteer, row('next-steer', 'steer_if_active', 2)]))
            .toEqual({ localId: 'next-steer', providerAction: 'steer' });
        expect(select([heldSteer, row('steer-now', 'steer_now', 2)]))
            .toEqual({ localId: 'steer-now', providerAction: 'steer' });
        // Anything but a steer, an unresolved non-steer claim, or a ready turn keeps one invocation at a time.
        for (const rows of [
            [heldSteer, row('interrupt', 'send_now', 2)],
            [heldSteer, row('queued', 'enqueue', 2)],
            [heldSend, row('next-steer', 'steer_if_active', 2)],
        ]) {
            expect(select(rows)).toEqual({ deferredReason: 'waiting_for_predecessor' });
        }
        expect(select([heldSteer, row('next-steer', 'steer_if_active', 2)], 'ready'))
            .toEqual({ deferredReason: 'waiting_for_predecessor' });
    });

    it.each(['enqueue', 'send_now'] as const)('selects a retained annotated %s action through the stored owner', kind => {
        expect(selectPendingProviderInvocation({
            rows: [{ ...row('retained', kind, 1), requestedAction: { v: 1, kind, retired: true } }],
            foregroundState: 'ready', deliveryTiming: 'after_foreground_ready', readRuntimeActivity: () => 'idle',
        })).toEqual({ localId: 'retained', providerAction: 'send' });
    });

    it('withholds a reset-bound FIFO item before claiming provider custody', () => {
        expect(selectPendingProviderInvocation({
            rows: [{ localId: 'held', position: 1, requestedAction: {
                v: 1, kind: 'reset_start', reset: {
                        source: { bindingKind: 'account', ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai' }, accountId: 'account' } },
                    recordId: 'paug_v1_abcdefgh', meterId: 'weekly',
                    witness: { id: 'history-entry', observedAtMs: 1000 },
                },
            } }],
            foregroundState: 'ready', deliveryTiming: 'after_foreground_ready', readRuntimeActivity: () => 'idle',
        })).toEqual({ deferredReason: 'waiting_for_quota_reset' });
    });

    it('reads Runtime Activity only after the FIFO action requires idle admission', () => {
        const readRuntimeActivity = vi.fn(() => 'idle' as const);
        const select = (kind: 'enqueue' | 'send_now') => selectPendingProviderInvocation({
            rows: [row('x', kind, 1)],
            foregroundState: 'ready',
            deliveryTiming: 'after_runtime_idle',
            readRuntimeActivity,
        });

        expect(select('send_now')).toEqual({ localId: 'x', providerAction: 'send' });
        expect(readRuntimeActivity).not.toHaveBeenCalled();

        expect(select('enqueue')).toEqual({ localId: 'x', providerAction: 'send' });
        expect(readRuntimeActivity).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['send_now', 'active_unsteerable', { localId: 'selected', providerAction: 'interrupt_and_send' }],
        ['steer_now', 'active_steerable', { localId: 'selected', providerAction: 'steer' }],
    ] as const)('selects the exact later %s row while its ordinary FIFO neighbor remains queued', (
        kind,
        foregroundState,
        expected,
    ) => {
        expect(selectPendingProviderInvocation({
            rows: [row('fifo', 'enqueue', 1), row('selected', kind, 2)],
            foregroundState,
            deliveryTiming: 'after_runtime_idle',
            readRuntimeActivity: () => 'active',
        })).toEqual(expected);
    });

    it('keeps the second enqueued input out of the first input’s turn even if both waited together', () => {
        const first = row('first', 'steer_if_active', 1);
        const second = row('second', 'enqueue', 2);
        const select = (
            rows: Array<typeof first>,
            foregroundState: 'ready' | 'active_steerable',
            activity: 'idle' | 'active',
        ) => selectPendingProviderInvocation({
            rows, foregroundState, deliveryTiming: 'after_runtime_idle', readRuntimeActivity: () => activity,
        });

        expect(select([first, second], 'ready', 'idle')).toEqual({ localId: 'first', providerAction: 'send' });
        expect(select([second], 'active_steerable', 'active')).toEqual({ deferredReason: 'waiting_for_foreground_turn' });
        expect(select([second], 'ready', 'active')).toEqual({ deferredReason: 'waiting_for_runtime_activity' });
        expect(select([second], 'ready', 'idle')).toEqual({ localId: 'second', providerAction: 'send' });
    });

    it('sends waiting Run inputs in order and lets a new send-now interrupt a working turn', () => {
        const first = row('first', 'send_now', 1);
        const second = row('second', 'send_now', 2);
        const fresh = row('fresh', 'send_now', 3);
        const select = (
            rows: Array<typeof first>,
            foregroundState: 'ready' | 'active_unsteerable',
            waitingSendNowLocalIds: ReadonlySet<string> = new Set(),
        ) => selectPendingProviderInvocation({
            rows,
            foregroundState,
            deliveryTiming: 'after_runtime_idle',
            readRuntimeActivity: () => foregroundState === 'ready' ? 'idle' : 'active',
            waitingSendNowLocalIds,
        });

        const waiting = new Set([second.localId]);
        expect(select([first, second], 'ready')).toEqual({ localId: 'first', providerAction: 'send' });
        expect(select([second], 'active_unsteerable', waiting)).toEqual({ deferredReason: 'waiting_for_foreground_turn' });
        expect(select([second], 'ready', waiting)).toEqual({ localId: 'second', providerAction: 'send' });
        expect(select([second, fresh], 'active_unsteerable', waiting)).toEqual({ localId: 'fresh', providerAction: 'interrupt_and_send' });
    });

    it('holds a conditional steer behind the foreground FIFO head and preserves background steering', () => {
        const rows = [row('fifo', 'enqueue', 1), row('selected', 'steer_if_active', 2)];
        expect(selectPendingProviderInvocation({
            rows,
            foregroundState: 'active_steerable',
            deliveryTiming: 'after_runtime_idle',
            readRuntimeActivity: () => 'active',
        })).toEqual({ deferredReason: 'waiting_for_foreground_turn' });
        expect(selectPendingProviderInvocation({
            rows,
            foregroundState: 'ready',
            deliveryTiming: 'after_runtime_idle',
            readRuntimeActivity: () => 'active',
        })).toEqual({ localId: 'selected', providerAction: 'send' });
        expect(selectPendingProviderInvocation({
            rows,
            foregroundState: 'ready',
            deliveryTiming: 'after_runtime_idle',
            readRuntimeActivity: () => 'idle',
        })).toEqual({ localId: 'fifo', providerAction: 'send' });
        expect(selectPendingProviderInvocation({
            rows,
            foregroundState: 'ready',
            deliveryTiming: 'after_foreground_ready',
            readRuntimeActivity: () => 'idle',
        })).toEqual({ localId: 'fifo', providerAction: 'send' });
    });

    it('rejects malformed non-null row actions instead of executing them as ordinary enqueue', () => {
        expect(() => selectPendingProviderInvocation({
            rows: [{ localId: 'bad', position: 1, requestedAction: { v: 1, kind: 'interrupt_and_send' } }],
            foregroundState: 'ready',
            deliveryTiming: 'after_foreground_ready',
            readRuntimeActivity: () => 'idle',
        })).toThrow('Malformed non-null Pending requested action');
    });

    it('does not let a malformed later action prevent the valid FIFO head from materializing', () => {
        expect(selectPendingProviderInvocation({
            rows: [
                row('head', 'enqueue', 1),
                { localId: 'later-bad', position: 2, requestedAction: { v: 1, kind: 'future_action' } },
            ],
            foregroundState: 'ready',
            deliveryTiming: 'after_foreground_ready',
            readRuntimeActivity: () => 'idle',
        })).toEqual({ localId: 'head', providerAction: 'send' });
    });

    it.each([
        ['enqueue', 'ready', 'after_foreground_ready', false, { localId: 'x', providerAction: 'send' }],
        ['enqueue', 'ready', 'after_runtime_idle', true, { localId: 'x', providerAction: 'send' }],
        ['enqueue', 'ready', 'after_runtime_idle', false, { deferredReason: 'waiting_for_runtime_activity' }],
        ['enqueue', 'active_steerable', 'after_foreground_ready', true, { deferredReason: 'waiting_for_foreground_turn' }],
        ['steer_if_active', 'active_steerable', 'after_runtime_idle', false, { localId: 'x', providerAction: 'steer' }],
        ['steer_if_active', 'ready', 'after_foreground_ready', false, { localId: 'x', providerAction: 'send' }],
        ['steer_if_active', 'ready', 'after_runtime_idle', false, { localId: 'x', providerAction: 'send' }],
        ['steer_now', 'active_steerable', 'after_runtime_idle', false, { localId: 'x', providerAction: 'steer' }],
        ['steer_now', 'ready', 'after_runtime_idle', false, { localId: 'x', providerAction: 'send' }],
        ['steer_now', 'active_unsteerable', 'after_runtime_idle', false, { localId: 'x', providerAction: 'steer' }],
        ['send_now', 'active_steerable', 'after_runtime_idle', false, { localId: 'x', providerAction: 'interrupt_and_send' }],
        ['send_now', 'active_unsteerable', 'after_runtime_idle', false, { localId: 'x', providerAction: 'interrupt_and_send' }],
        ['send_now', 'ready', 'after_runtime_idle', false, { localId: 'x', providerAction: 'send' }],
    ] as const)(
        '%s with %s foreground, %s timing, and activity-idle=%s resolves at the Pending owner',
        (kind, foregroundState, deliveryTiming, runtimeActivityIdle, expected) => {
            expect(selectPendingProviderInvocation({
                rows: [row('x', kind, 1)],
                foregroundState,
                deliveryTiming,
                readRuntimeActivity: () => runtimeActivityIdle ? 'idle' : 'active',
            })).toEqual(expected);
        },
    );

    it('returns no pending row for an empty queue', () => {
        expect(selectPendingProviderInvocation({
            rows: [],
            foregroundState: 'ready',
            deliveryTiming: 'after_foreground_ready',
            readRuntimeActivity: () => 'idle',
        })).toEqual({ deferredReason: 'no_pending' });
    });

    it('distinguishes active Activity from unknown or unavailable Activity', () => {
        const params = {
            rows: [row('x', 'enqueue', 1)],
            foregroundState: 'ready' as const,
            deliveryTiming: 'after_runtime_idle' as const,
        };
        expect(selectPendingProviderInvocation({ ...params, readRuntimeActivity: () => 'active' }))
            .toEqual({ deferredReason: 'waiting_for_runtime_activity' });
        expect(selectPendingProviderInvocation({ ...params, readRuntimeActivity: () => 'unknown' }))
            .toEqual({ deferredReason: 'runtime_activity_unknown' });
    });

    it('lets an exact later action bypass an unresolved blocked queue predecessor', () => {
        expect(selectPendingProviderInvocation({
            rows: [
                { ...row('uncertain', 'enqueue', 1), deliveryState: 'blocked', deliveryBlockedReason: 'delivery_outcome_uncertain' },
                row('urgent', 'send_now', 2),
            ],
            foregroundState: 'ready',
            deliveryTiming: 'after_foreground_ready',
            readRuntimeActivity: () => 'idle',
        })).toEqual({ localId: 'urgent', providerAction: 'send' });
    });

    it.each(['send_now', 'steer_now'] as const)(
        'keeps a later %s row behind a delivering queue head',
        (kind) => {
            expect(selectPendingProviderInvocation({
                rows: [
                    { ...row('claimed', 'enqueue', 1), deliveryState: 'delivering' },
                    row('urgent', kind, 2),
                ],
                foregroundState: 'active_steerable',
                deliveryTiming: 'after_foreground_ready',
                readRuntimeActivity: () => 'idle',
            })).toEqual({ deferredReason: 'waiting_for_predecessor' });
        },
    );
});
