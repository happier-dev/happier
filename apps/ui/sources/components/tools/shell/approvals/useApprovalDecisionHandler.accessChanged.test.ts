import { describe, expect, it, vi } from 'vitest';

const { alert } = vi.hoisted(() => ({ alert: vi.fn() }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { alert } }).module;
});

import { HappyError } from '@/utils/errors/errors';
import { t } from '@/text';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { alertApprovalFailure, assertApprovalExecutionSucceeded, presentRecordedApprovalFailure, presentApprovalFailure } from './useApprovalDecisionHandler';

// Pressing Allow on an Ask for another person's Machine after the owner changed the grantee's access: the Home refuses
// with access_denied (grant removed) or credential_scope_denied (role lowered). The person is told what changed and
// what to do, under a title that names what failed.
describe('an approval refused because the person\u2019s access to the Machine changed', () => {
    it.each(['access_denied', 'credential_scope_denied'])('says so, and what to do, for %s', code => {
        expect(presentApprovalFailure({ ok: false, errorCode: code, error: code, effectAttempted: false }).reason)
            .toBe(t('approvals.accessChanged'));
        alert.mockClear();
        alertApprovalFailure(new HappyError(code, false, { code, effectAttempted: false }));
        expect(alert).toHaveBeenLastCalledWith(t('approvals.couldntRun'), t('approvals.accessChanged'), expect.any(Array));
    });
    it('says so when the daemon reports the lowered access as a stale approval, naming the typed cause', () => {
        const stale = { ok: false, errorCode: 'approval_stale', error: 'approval_stale', details: { reason: 'credential_changed' },
            failureCause: { phase: 'execution_authorization', errorClass: 'Error', errorCode: 'credential_scope_denied', httpStatus: 403 } };
        expect(presentApprovalFailure(stale).reason).toBe(t('approvals.accessChanged'));
        alertApprovalFailure(stale);
        expect(alert).toHaveBeenLastCalledWith(t('approvals.couldntRun'), t('approvals.accessChanged'), expect.anything());
        // A stale approval for another reason keeps its own sentence.
        expect(presentApprovalFailure({ ...stale, details: { reason: 'session_changed' }, failureCause: undefined }).reason)
            .not.toBe(t('approvals.accessChanged'));
    });
    it('leaves another refusal code with its own text', () => {
        expect(presentApprovalFailure({ ok: false, errorCode: 'machine_manage_required', error: 'machine_manage_required' }).reason)
            .not.toBe(t('approvals.accessChanged'));
    });
});

// The Home refuses the approved change because the person may only view the item it changes.
describe('an approval refused because the person may only view the item', () => {
    const refusal = { ok: false as const, errorCode: 'artifact_view_only', error: 'artifact_view_only' };
    const alertFrom = (run: () => void) => {
        alert.mockClear();
        try { run(); } catch (error) { alertApprovalFailure(error); }
    };
    it('says what they can do while the request is still open', () => {
        alertFrom(() => { requireActionSuccess(refusal); });
        expect(alert).toHaveBeenCalledExactlyOnceWith(t('approvals.couldntRun'), t('approvals.itemViewOnly'), expect.any(Array));
    });
    it('does not offer to decline a request that is already settled', () => {
        alertFrom(() => { assertApprovalExecutionSucceeded({ ...refusal, executedAtMs: 1 }); });
        expect(alert).toHaveBeenCalledExactlyOnceWith(t('approvals.couldntRun'), t('errors.itemViewOnly'), expect.any(Array));
        expect(presentRecordedApprovalFailure(refusal).reason).toBe(t('errors.itemViewOnly'));
    });
});
