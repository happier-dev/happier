import { describe, expect, it } from 'vitest';

import { t } from '@/text';
import { resolveTerminalAdmissionErrorCode, resolveTerminalErrorCopy, resolveTerminalFailureMessage } from './terminalErrorCopy';

describe('terminal error copy', () => {
    it('uses the shell-unavailable copy for an unclassified fetch failure', () => {
        expect(resolveTerminalFailureMessage({ ok: false, errorCode: 'action_failed', error: 'Failed to fetch' }))
            .toBe(t('machines.terminals.unavailable'));
    });

    it('names the step a receiving daemon refused the Shell check at, never "Request failed."', () => {
        // The producer's shape: refuseExternalActionEnvelope(envelope, reason) in the daemon's external Action owner.
        const refused = (nativeErrorReason: string) => resolveTerminalFailureMessage({ ok: false,
            errorCode: 'invalid_encrypted_envelope', error: 'invalid_encrypted_envelope',
            failureCause: { phase: 'external_action.envelope_admission', errorClass: 'Error',
                errorCode: 'invalid_encrypted_envelope', httpStatus: null, nativeErrorReason } });
        expect(refused('requester_prepare_refused')).toBe(t('errors.envelopeRefusal.requester'));
        expect(refused('authorization_machine')).toBe(t('errors.envelopeRefusal.authorization'));
        expect(refused('strict_open_terminal_session_admission')).toBe(t('errors.envelopeRefusal.authorization'));
        expect(refused('strict_open_ciphertext_open')).toBe(t('errors.envelopeRefusal.open'));
        expect(refused('reviewed_input_root_cancelled')).toBe(t('errors.envelopeRefusal.open'));
        expect(refused('host_resource_watch_unsupported')).toBe(t('errors.machineOperationUnsupported'));
        // A reason this Machine's daemon named but this app does not know keeps the shared failed-Action sentence.
        expect(refused('a_newer_reason')).toBe(t('ui.pluginUi.actionFailed'));
        for (const reason of ['requester_prepare_refused', 'a_newer_reason']) expect(refused(reason)).not.toBe(t('common.requestFailed'));
    });

    it('presents an operation-scoped daemon update result through the terminal envelope', () => {
        const code = resolveTerminalAdmissionErrorCode({
            errorCode: 'terminal_invalid_request', error: 'cli_update_required',
        });
        expect(code).toBe('cli_update_required');
        expect(resolveTerminalErrorCopy(code)).toEqual({ bodyKey: 'deps.ui.notAvailableUpdateCli' });
    });

    it('says that an ended Session must be resumed before its Shell opens', () => {
        const code = resolveTerminalAdmissionErrorCode({ errorCode: 'terminal_invalid_request', error: 'session_not_running' });
        expect(resolveTerminalErrorCopy(code)).toEqual({ bodyKey: 'terminalEmbedded.errors.sessionNotRunning' });
    });

    it('carries a recognized Project preparation refusal through the generic terminal envelope', () => {
        const code = resolveTerminalAdmissionErrorCode({
            errorCode: 'terminal_invalid_request',
            error: 'project_requester_credentials_unavailable',
        });

        expect(code).toBe('project_requester_credentials_unavailable');
        expect(resolveTerminalErrorCopy(code)).toEqual({
            bodyKey: 'terminalEmbedded.errors.projectRequesterCredentialsUnavailable',
        });
    });

    it('keeps the admitted envelope code when its detail is not a known user-facing cause', () => {
        expect(resolveTerminalAdmissionErrorCode({
            errorCode: 'terminal_invalid_request',
            error: 'private daemon detail',
        })).toBe('terminal_invalid_request');
    });
});
