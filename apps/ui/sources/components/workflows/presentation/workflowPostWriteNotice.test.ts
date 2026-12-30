import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key: string) => key }));

import { readPresentationNotices, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { publishWorkflowTriggerPostWriteFailure } from './workflowPostWriteNotice';

const removed = { automationId: 'check-1', deleted: true } as const;

describe('the note after a trigger write that went through', () => {
    afterEach(() => { retirePresentationNotice(); });

    it('says once that an earlier permission stays, and nothing when it was taken back', () => {
        publishWorkflowTriggerPostWriteFailure(removed);
        expect(readPresentationNotices()).toEqual([]);

        publishWorkflowTriggerPostWriteFailure({ ...removed, brokerPermissionWithdrawal: 'not_withdrawn' });
        publishWorkflowTriggerPostWriteFailure({ ...removed, automationId: 'check-2', brokerPermissionWithdrawal: 'not_withdrawn' });
        expect(readPresentationNotices()).toEqual([expect.objectContaining({
            severity: 'info', message: 'workflows.triggers.section.brokerPermissionNotWithdrawn',
        })]);
    });
});
