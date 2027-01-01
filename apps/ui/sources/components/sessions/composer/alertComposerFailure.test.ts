import { readActionFailureDetails } from '@/dev/testkit/fixtures/actionFailureDetails';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RestartSessionRunnerResultV1 } from '@happier-dev/protocol/sessions/control/sessionRunnerRestartV1';

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

import { createLeveledSettingStartErrorV1 } from '@happier-dev/protocol/teams/managedDefaults';

import { Modal } from '@/modal';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import { stopSessionAndRunAction, type StopSessionAndRunActionParams } from '@/components/sessions/sessionStopArchiveFlow';
import {
    alertComposerActionResultFailure,
    alertComposerError,
    alertComposerRunnerRestartFailure,
    alertComposerRuntimeStatusUnavailable,
} from './alertComposerFailure';

beforeEach(() => vi.clearAllMocks());

function readDisclosure(text: string): Record<string, unknown> {
    return readActionFailureDetails(text);
}

/** The alert the person sees, and the Technical details it opens when they press it. */
function openedAlert() {
    const [title, message, buttons] = vi.mocked(Modal.alert).mock.calls.at(0) ?? [];
    const technical = buttons?.find((button) => button.text === t('approvals.technicalDetails'));
    vi.mocked(Modal.alert).mockClear();
    technical?.onPress?.();
    const disclosed = vi.mocked(Modal.alert).mock.calls.at(0);
    return {
        title,
        message,
        offersTechnicalDetails: technical !== undefined,
        disclosedTitle: disclosed?.[0],
        // A failure with no further context discloses its bare code.
        disclosed: typeof disclosed?.[1] === 'string' ? readDisclosure(disclosed[1]) : null,
    };
}

describe('the composer failure presenter', () => {
    it('presents the typed owner-only refusal for a plan change', () => {
        const phase = 'rpc.handler.permission.native_choice';
        const errorCode = 'policy_denied_field';
        alertComposerError(new HappyError('permission_response_invalid', false, {
            code: 'permission_response_invalid',
            failureCause: { phase, errorClass: 'RpcError', errorCode, httpStatus: null },
        }));
        expect(openedAlert()).toMatchObject({
            message: 'tools.exitPlanMode.planChangeOwnerOnly',
            disclosed: { code: 'permission_response_invalid', phase, causeCode: errorCode },
        });
    });

    it.each([
        ['settings_repair_required', 'leveledSettings.unread.update', { status: 'repair_required' as const }],
        ['permission_denied', 'leveledSettings.unread.reach', { status: 'unavailable' as const,
            failure: { ok: false as const, errorCode: 'permission_denied', error: 'permission_denied', effectAttempted: false } }],
    ])('names the Fixed setting that can’t be read when it refuses a Send (%s)', (errorCode, helps, issue) => {
        const refusal = createLeveledSettingStartErrorV1({ ...issue, source: 'team', lock: { organization: 'Engineering' }, groupConflict: false }, 'coordinationBigWork');
        const details = 'details' in refusal ? refusal.details : undefined;
        const reason = `${t('leveledSettings.unread.fixed', { setting: t('leveledSettings.bigWork.title'), name: 'Engineering' })} ${t(helps as 'leveledSettings.unread.update')}`;
        alertComposerError(new HappyError(errorCode, false, { code: errorCode, details }));
        expect(openedAlert()).toMatchObject({ message: reason, disclosed: { code: errorCode } });
        vi.mocked(Modal.alert).mockClear();
        alertComposerActionResultFailure({ ok: false, errorCode, error: errorCode, details });
        expect(openedAlert().message).toBe(reason);
    });

    it('gives the reason of a refused Ask to one Session', () => {
        alertComposerActionResultFailure({ ok: true, result: { status: 'rejected', localId: 'ask', code: 'session_input_target_unavailable' } });
        expect(openedAlert().message).toBe(t('session.pendingMessages.admissionRejected.targetUnavailable'));
    });

    it('lets the person retry a replacement Send that ended before dispatch', () => {
        const retry = vi.fn();
        const result = { type: 'send_failed', errorCode: 'session_input_target_unavailable', details: { retryable: true } };
        alertComposerActionResultFailure(result, { sessionMachineMissing: false, retrySend: retry });
        const [, reason, buttons] = vi.mocked(Modal.alert).mock.lastCall ?? [];
        expect(reason).toBe(t('session.pendingMessages.admissionRejected.targetUnavailable'));
        const onPress = buttons?.find(button => button.text === t('common.retry'))?.onPress;
        expect(onPress).toBeTypeOf('function');
        expect(retry).not.toHaveBeenCalled();
        onPress?.();
        expect(retry).toHaveBeenCalledOnce();
    });

    it.each([
        ['agent_cli_missing', () => t('session.collaboration.readiness.cause.agentNotInstalled', { agent: undefined })],
        ['provider_not_enabled_on_machine', () => t('settingsProviders.errors.notEnabledOnMachineTitle')],
        ['AGENT_RESUME_PROVIDER_STATE_MISSING', () => t('workflows.problem.conversationUnavailable')],
    ] as const)('shows the typed startup reason on a refused Send (%s)', (errorCode, reason) => {
        alertComposerActionResultFailure({ type: 'send_failed', errorCode: 'session_input_target_unavailable',
            failureCause: { phase: 'session.message.requester_resume', errorClass: 'Error', errorCode, httpStatus: null },
        });
        expect(openedAlert()).toMatchObject({
            message: expect.stringContaining(reason()),
            disclosed: { code: 'session_input_target_unavailable', causeCode: errorCode },
        });
    });

    it('names the missing executable when replacement startup refuses Send directly', () => {
        alertComposerActionResultFailure({ type: 'send_failed', errorCode: 'agent_cli_missing' });
        expect(openedAlert()).toMatchObject({
            message: t('session.collaboration.readiness.cause.agentNotInstalled', { agent: undefined }),
            disclosed: { code: 'agent_cli_missing' },
        });
    });

    it('shows a Cloud provider refusal when the active turn could not be stopped', () => {
        const code = 'cursor_cloud_target_unavailable';
        const reason = 'The Cloud Agent could not be found.';
        alertComposerError(new HappyError(reason, false, {
            code,
            failureCause: { phase: 'session.turn.cancel', errorClass: 'HttpStatusError', errorCode: code, nativeErrorCode: code, httpStatus: 404 },
        }));
        expect(openedAlert()).toMatchObject({ title: t('session.abortFailed.title'), message: reason });
    });

    it('explains why a linked session Send was refused before reaching its Agent', () => {
        alertComposerActionResultFailure({
            type: 'rejected',
            errorCode: 'PENDING_QUEUE_SUPPORT_UNKNOWN',
            errorMessage: 'The pending queue could not be confirmed for this session. Try again after the session refreshes or send this message immediately.',
        });

        expect(openedAlert()).toMatchObject({
            message: t('session.pendingMessages.queueSupportUnknown'),
            offersTechnicalDetails: true,
            disclosed: { code: 'PENDING_QUEUE_SUPPORT_UNKNOWN' },
        });
    });

    it('retries the same Stop after a Machine refusal only while the original Session is current', async () => {
        const requestId = 'stop-session-refusal';
        let current = true;
        const stopSession = vi.fn<StopSessionAndRunActionParams['stopSession']>(async () => ({ success: false, code: 'RPC_FORBIDDEN', message: 'Forbidden', requestId,
            failureCause: { phase: 'rpc.admission.machine', errorClass: 'RpcError', errorCode: 'machine_unavailable', httpStatus: 403 },
            effectAttempted: false }));
        const stop = async (): Promise<void> => {
            try {
                await stopSessionAndRunAction({ stopSession, stopErrorMessage: 'Stop failed' });
            } catch (error) {
                alertComposerError(error, { onRetry: () => { void stop(); }, shouldContinue: () => current });
            }
        };
        await stop();
        const retry = vi.mocked(Modal.alert).mock.lastCall?.[2]?.find(button => button.text === t('common.retry'))?.onPress;
        expect(openedAlert()).toMatchObject({
            title: t('errors.daemonUnavailableTitle'),
            message: [
                `${t('errors.sessionStopNotApplied')} ${t('errors.daemonUnavailableBody')}`,
                t('errors.machineStatusUnknown'),
            ].join('\n\n'),
            disclosed: { code: 'RPC_FORBIDDEN', causeCode: 'machine_unavailable', requestId, effectAttempted: 'false' },
        });
        expect(retry).toBeTypeOf('function');
        retry?.();
        await vi.waitFor(() => expect(stopSession).toHaveBeenCalledTimes(2));
        current = false;
        retry?.();
        expect(stopSession).toHaveBeenCalledTimes(2);
    });

    it('points to Keep stopped in the open Session when Stop succeeded and its hold could not be saved', async () => {
        const code = 'session_metadata_update_failed';
        await stopSessionAndRunAction({
            stopSession: async () => ({ success: false, code, holdFailure: code, stopped: true }),
            stopErrorMessage: 'Stop failed',
        }).catch(alertComposerError);

        expect(openedAlert()).toMatchObject({
            title: t('sessionInfo.stopSessionHoldFailedTitle'),
            message: 'sessionInfo.stopSessionHoldFailedInSession',
            disclosed: { code },
        });
    });

    it.each(['approval_canceled', 'approval_rejected'])('stays quiet when the person declined the confirmation (%s)', code => {
        // A choice the person made is not a failure: nothing ran and nothing is wrong.
        alertComposerError(new HappyError(code, false, { code }));
        alertComposerActionResultFailure({ ok: false, errorCode: code, error: code });
        expect(Modal.alert).not.toHaveBeenCalled();
    });

    it('explains how a viewer can get permission to send', () => {
        const code = 'session_access_forbidden';
        alertComposerActionResultFailure({ ok: false, errorCode: code, error: code });
        expect(openedAlert()).toMatchObject({
            message: t('session.pendingMessages.admissionRejected.steerAccessRequired'),
            disclosed: { code },
        });
    });

    it.each([
        ['runner_not_active', 'runnerUnavailableBody'],
        ['unsupported_daemon', 'updateDaemonBody'],
        ['partial_failure', 'statusFailedBody'],
    ] as const)('offers recovery for %s and preserves the transport code', (status, key) => {
        alertComposerRunnerRestartFailure({ ok: false, status, sessionId: 'session-1',
            diagnostics: status === 'partial_failure' ? { errorCode: 'RPC_TRANSPORT_UNAVAILABLE' } : undefined });
        const alert = openedAlert();
        expect(alert.message).toBe(t(`session.staleRunner.banner.${key}`));
        if (status === 'partial_failure') expect(alert.disclosed).toMatchObject({ code: 'RPC_TRANSPORT_UNAVAILABLE' });
    });
    it('keeps the Action code and its safe details behind Technical details when Send throws', () => {
        alertComposerError(new HappyError('invalid_parameters', false, {
            code: 'invalid_parameters',
            details: {
                reasonCode: 'missing_machine_target',
                retryable: false,
                // Anything that is not a closed reason code never reaches the screen.
                token: 'abcdef0123456789',
                fields: [{ path: 'input.secret', message: 'free prose from the producer' }],
                error: 'free prose from the producer',
            },
        }));
        const alert = openedAlert();
        expect(alert.title).toBe(t('common.error'));
        expect(alert.message).toBe(t('common.requestFailed'));
        expect(alert.offersTechnicalDetails).toBe(true);
        expect(alert.disclosedTitle).toBe(t('approvals.technicalDetails'));
        // Technical details are text: a flag reads as its word.
        expect(alert.disclosed).toEqual({ code: 'invalid_parameters', reasonCode: 'missing_machine_target', retryable: 'false' });
    });

    it.each(['thrown', 'settled'] as const)('shows the Machine availability reason for a %s refusal', (delivery) => {
        const code = 'target_unavailable';
        const details = { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' };
        if (delivery === 'thrown') alertComposerError(new HappyError(code, false, { code, details }));
        else alertComposerActionResultFailure({ type: 'send_failed', errorCode: code, errorMessage: code, details });
        expect(openedAlert()).toMatchObject({
            message: t('errors.machineNotAnswering'),
            disclosed: { code: 'target_unavailable', reason: 'machine_offline' },
        });
    });

    it.each(['thrown', 'settled'] as const)('presents withdrawn Machine access with the Home references for %s Send', delivery => {
        const errorCode = 'credential_scope_denied';
        const requestId = 'send-after-withdrawal';
        const failureCause = { phase: 'session.authorization.mint', errorClass: 'HttpStatusError',
            errorCode: 'access_removed', httpStatus: 403 } as const;
        if (delivery === 'thrown') alertComposerError(new HappyError(errorCode, false, { code: errorCode, requestId, failureCause }));
        else alertComposerActionResultFailure({ type: 'send_failed', errorCode, requestId, failureCause });
        expect(openedAlert()).toMatchObject({
            message: expect.stringContaining(t('session.accessWithdrawnBody', { machine: t('machine.thisMachineInSentence') })),
            offersTechnicalDetails: true,
            disclosed: { code: errorCode, causeCode: 'access_removed', causePhase: failureCause.phase, requestId },
        });
    });

    it.each(['thrown', 'settled'] as const)('says a %s Send needs the sleeping Machine started, with the way to its page', delivery => {
        const openMachine = vi.fn();
        const errorCode = 'target_unavailable';
        const failureCause = { phase: 'machines.managed.wake', errorClass: 'Error', errorCode, nativeErrorReason: 'managed_power_required', httpStatus: null } as const;
        const session = { sessionMachineMissing: false, openMachine };
        if (delivery === 'thrown') alertComposerError(new HappyError(errorCode, false, { code: errorCode, failureCause }), undefined, session);
        else alertComposerActionResultFailure({ type: 'send_failed', errorCode, failureCause }, session);
        const [title, message, buttons] = vi.mocked(Modal.alert).mock.calls.at(0) ?? [];
        expect([title, message]).toEqual([t('managedPower.asleep'), t('managedWake.startBeforeSend')]);
        buttons?.find(button => button.text === t('runs.openMachine'))?.onPress?.();
        expect(openMachine).toHaveBeenCalledTimes(1);
    });

    it('names the withdrawal only when the refused Send\'s computer has left the person\'s list', () => {
        const refused = { type: 'send_failed', errorCode: 'access_denied' };
        alertComposerActionResultFailure(refused, { sessionMachineMissing: true });
        expect(openedAlert()).toMatchObject({
            message: expect.stringContaining(t('session.accessWithdrawnBody', { machine: t('machine.thisMachineInSentence') })),
            disclosed: { code: 'access_denied' },
        });
        for (const [refusal, sessionMachineMissing] of [[refused, false],
            [{ type: 'send_failed', errorCode: 'session_access_denied' }, true]] as const) {
            alertComposerActionResultFailure(refusal, { sessionMachineMissing });
            expect(openedAlert().message).not.toContain(t('session.accessWithdrawnBody', { machine: t('machine.thisMachineInSentence') }));
        }
    });

    it.each(['thrown', 'settled'] as const)('says the computer was deleted when a %s Send is refused for its Session', delivery => {
        const deleted = { sessionMachineMissing: true, sessionMachineDeleted: true };
        for (const errorCode of ['target_unavailable', 'admission_unavailable', 'access_denied']) {
            if (delivery === 'thrown') alertComposerError(new HappyError(errorCode, false, { code: errorCode }), undefined, deleted);
            else alertComposerActionResultFailure({ type: 'send_failed', errorCode }, deleted);
            expect(openedAlert()).toMatchObject({
                title: t('session.machineDeleted'),
                message: `${t('session.machineNoLongerAvailable')} ${t('session.accessWithdrawnContinue')}${t('errors.sentenceEnd')}`,
                disclosed: { code: errorCode },
            });
            vi.mocked(Modal.alert).mockClear();
        }
        // A refusal about something else keeps its own words, and so does a computer that is still there.
        alertComposerActionResultFailure({ type: 'send_failed', errorCode: 'session_input_invalid' }, deleted);
        expect(openedAlert().title).toBe(t('common.error'));
        vi.mocked(Modal.alert).mockClear();
        alertComposerActionResultFailure({ type: 'send_failed', errorCode: 'target_unavailable' }, { sessionMachineMissing: false });
        expect(openedAlert()).toMatchObject({ title: t('common.error'), message: t('errors.actionTargetUnavailable') });
    });

    it('explains withdrawal for a typed Machine refusal only when the computer is missing', () => {
        const refused = { type: 'send_failed', errorCode: 'access_denied',
            failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'access_denied', httpStatus: 403 } };
        alertComposerActionResultFailure(refused, { sessionMachineMissing: true });
        expect(openedAlert()).toMatchObject({
            message: expect.stringContaining(t('session.accessWithdrawnBody', { machine: t('machine.thisMachineInSentence') })),
            disclosed: { code: 'access_denied', causeCode: 'access_denied', causePhase: 'rpc.admission.machine' },
        });

        vi.mocked(Modal.alert).mockClear();
        alertComposerActionResultFailure(refused, { sessionMachineMissing: false });
        expect(openedAlert().message).toBe(t('errors.permissionDenied'));
    });

    it('keeps the generic message for an unrecognized Send refusal', () => {
        alertComposerActionResultFailure({ type: 'send_failed', errorCode: 'unrecognized_send_failure' });
        expect(openedAlert()).toMatchObject({ message: t('common.requestFailed'),
            disclosed: { code: 'unrecognized_send_failure' } });
    });

    it('keeps the readable message of an untyped Send failure and offers no empty details', () => {
        alertComposerError(new Error('Session is archived'));
        const alert = openedAlert();
        expect(alert.message).toBe('Session is archived');
        expect(alert.offersTechnicalDetails).toBe(false);
    });

    it('says why a refused runner restart failed and discloses its status, reason code and safe diagnostics', () => {
        const result: RestartSessionRunnerResultV1 = {
            ok: false,
            status: 'busy',
            sessionId: 'session-1',
            reasonCode: 'turn_in_progress',
            diagnostics: { busySource: 'native_background_work', errorCode: 'socket closed while reading /home/me/key' },
        };
        alertComposerRunnerRestartFailure(result);
        const alert = openedAlert();
        expect(alert.message).toBe(t('session.staleRunner.banner.busyBody'));
        expect(alert.offersTechnicalDetails).toBe(true);
        expect(alert.disclosed).toEqual({
            code: 'turn_in_progress', status: 'busy', reasonCode: 'turn_in_progress', busySource: 'native_background_work',
        });
    });

    it('tells a runner that cannot restart safely to stop and resume, with the status as its code', () => {
        alertComposerRunnerRestartFailure({ ok: false, status: 'restart_admission_unsupported', sessionId: 'session-1' });
        const alert = openedAlert();
        expect(alert.message).toBe(t('session.staleRunner.banner.stopAndResumeBody'));
        expect(alert.disclosed).toEqual({ code: 'restart_admission_unsupported', status: 'restart_admission_unsupported' });
    });

    it('names an unreadable runner status instead of a bare request failure', () => {
        alertComposerRuntimeStatusUnavailable();
        const alert = openedAlert();
        expect(alert.message).toBe(t('session.staleRunner.banner.unavailableBody'));
        expect(alert.disclosed).toEqual({ code: 'runner_status_unavailable' });
    });

    it('keeps the code and safe details of a refused Action result', () => {
        alertComposerActionResultFailure({
            ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters',
            details: { reasonCode: 'session_not_found', fields: [{ path: 'x' }] },
        });
        const alert = openedAlert();
        expect(alert.message).toBe(t('common.requestFailed'));
        expect(alert.disclosed).toEqual({ code: 'invalid_parameters', reasonCode: 'session_not_found' });
    });
});
