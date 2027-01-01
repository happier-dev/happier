import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key: string, params?: Record<string, unknown>) => params?.provider ? `${key}: ${params.provider}` : key,
}));

import { readPresentationNotices, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { publishWorkflowTriggerPostWriteFailure } from './workflowPostWriteNotice';

const removed = { automationId: 'check-1', deleted: true } as const;

describe('the note after a trigger write that went through', () => {
    afterEach(() => { retirePresentationNotice(); });

    it.each([
        ['the deleted GitLab trigger', 'push', 'GitLab'],
        ['every trigger of a deleted set', null, 'GitLab and GitHub'],
    ] as const)('says where the webhook of %s may still be', (_case, triggerId, provider) => {
        const eventTrigger = (id: string, forge: string) => ({ id, kind: 'pluginEvent', eventRef: { pluginId: `happier.scm.forge.${forge}`, localId: 'push' } });
        publishWorkflowTriggerPostWriteFailure({
            ...removed, postWriteFailure: { ok: false, errorCode: 'removal_unconfirmed', error: 'removal_unconfirmed' },
        }, { set: { triggers: [eventTrigger('push', 'gitlab'), eventTrigger('other', 'github')] as never }, triggerId });

        expect(readPresentationNotices()).toEqual([expect.objectContaining({
            severity: 'warning', code: 'removal_unconfirmed',
            message: `workflows.triggers.section.triggerDeleted workflows.triggers.section.webhookMayRemain: ${provider}`,
        })]);
    });

    it('does not say that a changed trigger was deleted', () => {
        publishWorkflowTriggerPostWriteFailure({
            ...removed, postWriteFailure: { ok: false, errorCode: 'removal_unconfirmed', error: 'removal_unconfirmed' },
        });
        expect(readPresentationNotices()[0]?.message).toBe('workflows.triggers.section.webhookMayRemain: GitHub or GitLab');
    });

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
