import { describe, expect, it } from 'vitest';
import { buildAskMeApprovalProfileIdV1, EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';

import { t } from '@/text';

import { formatWorkflowApprovalReason } from './workflowApprovalReasonWords';

const profiles = [{ id: 'custom:careful', name: 'Careful' }];

describe('why a Workflow request asks', () => {
    it('says nothing when the Run did not record that its profile made it ask', () => {
        expect(formatWorkflowApprovalReason({ origin: { approvalProfileId: 'custom:careful' }, profiles })).toBeNull();
    });

    it.each([
        ['step', t('workflows.triggers.guided.profile.applies.askStep', { profile: 'Careful' })],
        ['workflow', t('workflows.triggers.guided.profile.applies.askWorkflow', { profile: 'Careful' })],
        ['trigger', t('workflows.triggers.guided.profile.applies.askTrigger', { profile: 'Careful' })],
    ] as const)(
        'names the profile and where it was chosen (%s)', (approvalProfileSource, words) => {
            expect(formatWorkflowApprovalReason({ origin: { approvalProfileId: 'custom:careful', approvalProfileSource }, profiles }))
                .toBe(words);
        });

    it.each([
        ['step', t('workflows.triggers.guided.profile.applies.askStepUnnamed')],
        ['workflow', t('workflows.triggers.guided.profile.applies.askWorkflowUnnamed')],
        ['trigger', t('workflows.triggers.guided.profile.applies.askTriggerUnnamed')],
    ] as const)(
        'still says where the choice was made when its profile has no readable name (%s)', (approvalProfileSource, words) => {
            expect(formatWorkflowApprovalReason({ origin: { approvalProfileId: 'custom:deleted', approvalProfileSource }, profiles })).toBe(words);
        });

    it('names the saved profile Ask me stands on', () => {
        expect(formatWorkflowApprovalReason({ origin: { approvalProfileId: buildAskMeApprovalProfileIdV1('custom:careful'), approvalProfileSource: 'workflow' }, profiles }))
            .toBe(t('workflows.triggers.guided.profile.applies.askWorkflow', { profile: `${t('leveledSettings.involvement.ask')} · Careful` }));
    });

    it('names External / Restricted when a person chose it by hand', () => {
        expect(formatWorkflowApprovalReason({ origin: { approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, approvalProfileSource: 'workflow' }, profiles: [] }))
            .toBe(t('workflows.triggers.guided.profile.applies.askWorkflow', { profile: 'External / Restricted' }));
    });

    it.each(['trigger', 'outside_start'] as const)('says a trigger asks first in the words of its own choice (%s)', (approvalProfileSource) => {
        expect(formatWorkflowApprovalReason({ origin: { approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, approvalProfileSource }, profiles: [] }))
            .toBe(t('workflows.triggers.guided.profile.stranger.asking'));
    });
});
