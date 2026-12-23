import { describe, expect, it, vi } from 'vitest';

const { alert } = vi.hoisted(() => ({ alert: vi.fn() }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { alert } }).module;
});

import { HappyError } from '@/utils/errors/errors';
import { t } from '@/text';
import { alertApprovalFailure, presentApprovalFailure } from './useApprovalDecisionHandler';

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
    it('leaves another refusal code with its own text', () => {
        expect(presentApprovalFailure({ ok: false, errorCode: 'machine_manage_required', error: 'machine_manage_required' }).reason)
            .not.toBe(t('approvals.accessChanged'));
    });
});
