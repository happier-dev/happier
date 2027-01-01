import { describe, expect, it, vi } from 'vitest';

const { alert } = vi.hoisted(() => ({ alert: vi.fn() }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { alert } }).module;
});

import { HappyError } from '@/utils/errors/errors';
import { t } from '@/text';
import { alertApprovalFailure, assertApprovalExecutionSucceeded, presentApprovalFailure, presentRecordedApprovalFailure } from './useApprovalDecisionHandler';

describe('approval decision execution outcome', () => {
    it('presents an unconfirmed managed Delete through the shared Action failure presenter', async () => {
        const { ActionFailureCauseV1Schema, projectUnexpectedActionFailureV1 } = await import('@happier-dev/protocol/actions/actionExecutionResult');
        const { presentActionExecutionFailure } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
        const failure = { ...projectUnexpectedActionFailureV1(null, 'delete-request'),
            failureCause: ActionFailureCauseV1Schema.parse({ phase: 'managed.controller.admit_control', errorClass: 'ManagedMachineControllerError',
                errorCode: 'managed_controller_request_failed', httpStatus: 200 }) };
        const presentation = presentActionExecutionFailure(failure);
        expect(presentation.reason).not.toBe(t('approvals.decisionError'));
        alert.mockClear();
        alertApprovalFailure(new HappyError('private transport diagnostic', false,
            { code: failure.errorCode, failureCause: failure.failureCause }));
        expect(alert).toHaveBeenLastCalledWith(t('toolView.pending.unknownTitle'),
            t('toolView.pending.unknownDescription'), expect.any(Array));
    });
    it.each([
        { name: 'while the Machine is away', code: 'target_unavailable' as const, diagnostic: {
            reason: 'machine_offline' as const, requiredFact: 'machine_online' as const, remedy: 'reconnect_machine' as const },
            says: () => t('errors.machineNotAnswering') },
        { name: 'when the Machine refused before it began', code: 'action_not_admitted' as const, diagnostic: undefined,
            says: () => `${t('ui.pluginUi.actionFailed')} ${t('errors.tryAgain')}` },
    ])('says that nothing changed and the same answer can be given again $name', async ({ code, diagnostic, says }) => {
        const { projectExternalActionHttpError, projectExternalActionHttpFailureV1 } = await import('@happier-dev/protocol/actions/externalActionHttpError');
        const { requireActionSuccess: requireSuccess } = await import('@/sync/ops/actions/actionResult');
        const requireActionSuccess: typeof requireSuccess = requireSuccess;
        // What the App receives from the Home for a press that never ran.
        const failure = projectExternalActionHttpFailureV1(projectExternalActionHttpError(code, 'press', undefined, undefined, undefined, diagnostic).payload);
        alert.mockClear();
        try { requireActionSuccess(failure); } catch (error) { alertApprovalFailure(error); }
        expect(alert).toHaveBeenCalledTimes(1);
        expect(alert.mock.calls[0]?.[1]).toBe(says());
    });
    it('tells a window that cannot finish the Ask where to approve it, without a bare code', () => {
        const failure = { ok: false, errorCode: 'approval_origin_unavailable', error: 'approval_origin_unavailable',
            details: { reason: 'live_invocation_unavailable' }, effectAttempted: false };
        expect(presentRecordedApprovalFailure(failure).reason).toBe(t('approvals.approveWhereAsked'));
        expect(presentApprovalFailure(failure).reason).toBe(t('approvals.approveWhereAsked'));
    });
    it('says the Session is stopped when Home confirms the approved effect never ran', async () => {
        const { requireActionSuccess } = await import('@/sync/ops/actions/actionResult');
        alert.mockClear();
        try {
            requireActionSuccess({ ok: false, errorCode: 'session_not_running',
                error: 'session_not_running', effectAttempted: false });
        } catch (error) {
            alertApprovalFailure(error);
        }
        expect(alert).toHaveBeenCalledTimes(1);
        expect(alert.mock.calls[0]?.[1]).toBe(t('errors.sessionNotRunning'));
    });
    it('says that the saved item an Ask needs isn’t the person’s to use', () => {
        // The App looked for the saved item before it sent the answer, so nothing ran.
        const refused = presentApprovalFailure(new HappyError('collection_unavailable', false, { code: 'collection_unavailable' }));
        expect(refused).toEqual({ reason: t('plugins.database.failure.collection_unavailable'), code: 'collection_unavailable' });
    });
    it('keeps confirmed execution cancellation quiet without treating the cancelled effect as success', () => {
        let cancelled: unknown;
        try {
            assertApprovalExecutionSucceeded({ executedAtMs: 1, ok: false, errorCode: 'cancelled', error: 'cancelled' });
        } catch (error) { cancelled = error; }
        expect(cancelled).toBeInstanceOf(HappyError);
        expect(cancelled).toMatchObject({ code: 'cancelled' });
        alert.mockClear();
        alertApprovalFailure(cancelled);
        expect(alert).not.toHaveBeenCalled();
    });
    it('keeps unconfirmed cancellation and unknown execution outcomes visible', () => {
        alert.mockClear();
        alertApprovalFailure(new HappyError('cancelled', false, { code: 'cancelled' }));
        expect(alert).toHaveBeenCalledTimes(1);

        let unknownOutcome: unknown;
        try {
            assertApprovalExecutionSucceeded({ executedAtMs: 1, ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' });
        } catch (error) { unknownOutcome = error; }
        alert.mockClear();
        alertApprovalFailure(unknownOutcome);
        expect(alert).toHaveBeenCalledTimes(1);
    });
    it.each(['database_transaction_timeout', 'unavailable'])('shows an uncertain %s decision next step and discloses its cause without private payloads', errorCode => {
        alert.mockClear();
        alertApprovalFailure(new HappyError('private transport text', false, { code: 'unavailable',
            failureCause: { phase: 'approval.request.decide', errorClass: 'HttpStatusError',
                errorCode, httpStatus: 503 },
            details: { reason: 'database_transaction_timeout', token: 'PRIVATE_TOKEN', payload: { text: 'PRIVATE_DRAFT' } },
        }));
        const [, message, buttons] = alert.mock.calls[0]!;
        expect(message).toBe(t('errors.scmOutcomeUnknown'));
        const details = (buttons as Array<{ text: string; onPress?: () => void }>).find(button => button.text === t('approvals.technicalDetails'));
        details!.onPress!();
        const disclosed = String(alert.mock.calls[1]![1]).split('\n');
        expect(disclosed).toEqual(expect.arrayContaining([
            `${t('common.error')}: unavailable`,
            `${t('approvals.failureTechnicalLabels.phase')}: approval.request.decide`,
            `${t('approvals.failureTechnicalLabels.errorClass')}: HttpStatusError`,
            `${t('approvals.failureTechnicalLabels.causeCode')}: ${errorCode}`,
            `${t('approvals.failureTechnicalLabels.httpStatus')}: 503`,
        ]));
        expect(JSON.stringify(alert.mock.calls)).not.toMatch(/PRIVATE_TOKEN|PRIVATE_DRAFT|private transport text/);
    });
    it('gives the same recovery for a disconnected approval origin in the alert and receipt', () => {
        const execution = {
            executedAtMs: 1, ok: false, effectAttempted: false,
            errorCode: 'approval_origin_unavailable', error: 'approval_origin_unavailable',
            failureCause: { phase: 'approval.origin.decide', errorClass: 'RpcError',
                errorCode: 'target_unavailable', nativeErrorReason: 'unregistered', httpStatus: null },
        };
        const presented = presentRecordedApprovalFailure(execution);
        expect(presented.code).toBe(execution.errorCode);
        expect(presented.reason).not.toBe(t('approvals.failureNoReason'));
        alert.mockClear();
        try {
            assertApprovalExecutionSucceeded(execution);
        } catch (error) {
            alertApprovalFailure(error);
        }
        expect(alert.mock.calls[0]?.[1]).toBe(presented.reason);
    });

    it("shows an accepted approval's failed work as that work's failure, not as the person's sign-in", () => {
        const execution = { executedAtMs: 1, ok: false as const, errorCode: 'present_user_required', error: 'present_user_required' };
        alert.mockClear();
        try {
            assertApprovalExecutionSucceeded(execution);
        } catch (error) {
            alertApprovalFailure(error);
        }
        expect(alert.mock.calls[0]?.[1]).toBe(t('settingsActions.reasons.presentUserRequired'));
        // The sign-in sentence stays for a decision this sign-in could not make.
        expect(presentApprovalFailure(new HappyError('refused', false, { code: 'present_user_required' })).reason)
            .toBe(t('approvals.decisionAuthorityError'));
    });

    it('surfaces a recorded execution failure instead of accepting the decision as success', () => {
        const execution = {
            executedAtMs: 1,
            ok: false as const,
            errorCode: 'target_unavailable',
            error: 'Filesystem target is unavailable',
        };
        expect(() => assertApprovalExecutionSucceeded(execution)).toThrowError(HappyError);
        try {
            assertApprovalExecutionSucceeded(execution);
        } catch (error) {
            expect(error).toMatchObject({ code: 'target_unavailable', message: 'Filesystem target is unavailable' });
        }
    });

    it.each(['target_changed', 'action_request_input_conflict'])('keeps a recorded %s failure available in the alert Technical details', errorCode => {
        // RU2 R52: a confidential entry failure must retain its typed cause in the alert too.
        let recorded: unknown;
        try {
            assertApprovalExecutionSucceeded({ executedAtMs: 1, ok: false, errorCode, error: errorCode });
        } catch (error) { recorded = error; }
        alert.mockClear();
        alertApprovalFailure(recorded);
        expect(alert).toHaveBeenCalledTimes(1);
        const [, recordedMessage, recordedButtons] = alert.mock.calls[0]!;
        expect(recordedMessage).not.toContain(errorCode);
        const recordedDetails = (recordedButtons as Array<{ text: string; onPress?: () => void }> | undefined)
            ?.find(button => button.text === t('approvals.technicalDetails'));
        expect(recordedDetails).toBeTruthy();
        recordedDetails!.onPress!();
        expect(alert.mock.calls[1]![1]).toBe(`${t('common.error')}: ${errorCode}`);

        // A decision that couldn't be saved has no page Details: its code waits behind one button.
        alert.mockClear();
        alertApprovalFailure(new HappyError('private transport detail', false, { code: 'approval_origin_unavailable' }));
        const [, message, buttons] = alert.mock.calls[0]!;
        expect(message).toBe(t('approvals.decisionError'));
        const details = (buttons as Array<{ text: string; onPress?: () => void }>).find(button => button.text === t('approvals.technicalDetails'));
        expect(details).toBeTruthy();
        details!.onPress!();
        expect(alert.mock.calls[1]![1]).toBe(`${t('common.error')}: approval_origin_unavailable`);
    });
    it('names an approved clone refused for agent isolation instead of saying no reason was recorded', () => {
        // Recorded #151 projects.open execution (request replay151-eg-clone): typed refusal, no prose.
        const presented = presentRecordedApprovalFailure({ errorCode: 'agent_isolation_unavailable', error: 'agent_isolation_unavailable',
            details: { kind: 'refused', code: 'agent_isolation_unavailable', effectAttempted: false,
                failureCause: { phase: 'projects.open', errorClass: 'Error', errorCode: 'agent_isolation_unavailable', httpStatus: null } },
            failureCause: { phase: 'projects.open', errorClass: 'Error', errorCode: 'agent_isolation_unavailable', httpStatus: null } });
        expect(presented).toEqual({ reason: t('errors.agentIsolationUnavailable'), code: 'agent_isolation_unavailable' });
    });
});
