import { describe, expect, it } from 'vitest';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';

import { t } from '@/text';

import { formatWorkflowApprovalReason } from './workflowApprovalReasonWords';

const profiles = [{ id: 'custom:careful', name: 'Careful' }];
const reason = (key: string, params?: Record<string, string>) => t(`workflows.triggers.guided.profile.applies.${key}` as never, params as never);

describe('why a Workflow request asks', () => {
    it('says nothing when the Run did not record that its profile made it ask', () => {
        expect(formatWorkflowApprovalReason({ origin: { approvalProfileId: 'custom:careful' }, profiles })).toBeNull();
    });

    it.each([['step', 'askStep'], ['workflow', 'askWorkflow'], ['trigger', 'askTrigger']] as const)(
        'names the profile and where it was chosen (%s)', (approvalProfileSource, key) => {
            expect(formatWorkflowApprovalReason({ origin: { approvalProfileId: 'custom:careful', approvalProfileSource }, profiles }))
                .toBe(reason(key, { profile: 'Careful' }));
        });

    it.each([['step', 'askStepUnnamed'], ['workflow', 'askWorkflowUnnamed'], ['trigger', 'askTriggerUnnamed']] as const)(
        'still says where the choice was made when its profile has no readable name (%s)', (approvalProfileSource, key) => {
            expect(formatWorkflowApprovalReason({ origin: { approvalProfileId: 'custom:deleted', approvalProfileSource }, profiles })).toBe(reason(key));
        });

    it('names External / Restricted when a person chose it by hand', () => {
        expect(formatWorkflowApprovalReason({ origin: { approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, approvalProfileSource: 'workflow' }, profiles: [] }))
            .toBe(reason('askWorkflow', { profile: 'External / Restricted' }));
    });

    it.each(['trigger', 'outside_start'] as const)('says a trigger asks first in the words of its own choice (%s)', (approvalProfileSource) => {
        expect(formatWorkflowApprovalReason({ origin: { approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, approvalProfileSource }, profiles: [] }))
            .toBe(t('workflows.triggers.guided.profile.stranger.asking'));
    });
});
