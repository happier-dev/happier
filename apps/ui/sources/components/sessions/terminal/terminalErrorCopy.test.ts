import { describe, expect, it } from 'vitest';

import { t } from '@/text';
import { resolveTerminalAdmissionErrorCode, resolveTerminalErrorCopy, resolveTerminalFailureMessage } from './terminalErrorCopy';

describe('terminal error copy', () => {
    it('uses the shell-unavailable copy for an unclassified fetch failure', () => {
        expect(resolveTerminalFailureMessage({ ok: false, errorCode: 'action_failed', error: 'Failed to fetch' }))
            .toBe(t('machines.terminals.unavailable'));
    });

    it('presents an operation-scoped daemon update result through the terminal envelope', () => {
        const code = resolveTerminalAdmissionErrorCode({
            errorCode: 'terminal_invalid_request', error: 'cli_update_required',
        });
        expect(code).toBe('cli_update_required');
        expect(resolveTerminalErrorCopy(code)).toEqual({ bodyKey: 'deps.ui.notAvailableUpdateCli' });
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
