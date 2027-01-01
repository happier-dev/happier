import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { SECRET_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { describe, expect, it } from 'vitest';

import { readConfidentialActionInputsApproval, resolveConfidentialFillOutcome, resolveConfidentialInputsOutcome } from './confidentialSecretApprovalModel';
import { t } from '@/text';

describe('Session command secret review', () => {
    it('shows the executor’s unlock repair after trying to use a saved vault reference', () => {
        expect(resolveConfidentialInputsOutcome({
            ok: false,
            errorCode: 'authentication_required',
            details: { sourceFailure: { ok: false, code: 'authentication_required', repair: 'unlock' } },
        }, true)).toMatchObject({ warning: true, detail: expect.stringMatching(/unlock/i) });
    });
    it('projects the admitted purpose and command delivery from the value-free request', () => {
        const actionId = SECRET_REQUEST_ACTION_ID_V1;
        const actionArgs = { purpose: 'Read the deployment log', delivery: { kind: 'session_commands', variable: 'DEPLOY_TOKEN' } };
        const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent', sessionId: 'session-1' }, requestedSurface: 'agent',
            actionId, summary: 'Different summary', actionArgs,
            preview: { actionId, confidentialInputs: { kind: 'action_inputs', paths: ['value'] } },
            executionOriginV1: { v: 1, authority: 'present_user', surface: 'agent', caller: { kind: 'host' },
                serverId: 'server-1', sessionId: 'session-1', machineId: 'machine-1',
                target: { kind: 'session', sessionId: 'session-1' }, actionId, requestId: 'request-1' } });

        expect(readConfidentialActionInputsApproval(request)).toMatchObject({
            request: actionArgs,
            commandDelivery: { purpose: actionArgs.purpose, variable: actionArgs.delivery.variable },
        });
    });
});

describe('a secret that was not entered because its computer is not proved', () => {
    it('names the step that helps, for another person’s computer and for one’s own', () => {
        const outcome = (code: 'run_start_recipient_unavailable' | 'installation_key_unbound') =>
            resolveConfidentialFillOutcome({ status: 'refused', code });
        expect(outcome('run_start_recipient_unavailable').detail).toBe(t('approvals.confidential.runRecipientUnknownBody'));
        expect(outcome('installation_key_unbound').detail).toBe(t('deploymentRecovery.remedy.installation_key_unbound'));
    });
});
