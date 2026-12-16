import { describe, expect, it } from 'vitest';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationRunCause';

import { t } from '@/text';

import { formatWorkflowApprovalReason } from './workflowApprovalReasonWords';

const profiles = [{ id: 'custom:careful', name: 'Careful' }];
const occurredAt = 1_800_000_000_000;
// The Run's own recorded cause, as the server writes it for a pull request trigger (a conversation with its trigger).
const pullRequest = AutomationRunCauseSchema.parse({ kind: 'conversation', triggerId: 'trigger-1', occurrenceKey: '0IOh28L_w40UwLLSnTFvsxJ3cCYhzcMw5wtLlTiupfs', occurredAt });
const channelMessage = AutomationRunCauseSchema.parse({ kind: 'conversation', occurrenceKey: '0IOh28L_w40UwLLSnTFvsxJ3cCYhzcMw5wtLlTiupfs', occurredAt });
// A Session whose pull request changed: the server records the Session event, not the code host.
const pullRequestUpdate = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'sessionLifecycle',
    triggerId: '11111111-1111-4111-8111-111111111111', triggerRevision: 1, occurrenceKey: '0IOh28L_w40UwLLSnTFvsxJ3cCYhzcMw5wtLlTiupfs', occurredAt,
    evidence: { event: 'sessionPrUpdated', sourceSessionId: 'session-1', policy: { kind: 'currentTurn' } } });
const outside = { approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, approvalProfileSource: 'outside_start' } as const;
const reason = (key: string, params?: Record<string, string>) => t(`workflows.triggers.guided.profile.applies.${key}` as never, params as never);

describe('why a Workflow request asks', () => {
    it('says nothing when the Run did not record that its profile made it ask', () => {
        expect(formatWorkflowApprovalReason({ origin: { approvalProfileId: 'custom:careful' }, cause: pullRequest, profiles })).toBeNull();
    });

    it.each([['step', 'askStep'], ['workflow', 'askWorkflow'], ['trigger', 'askTrigger']] as const)(
        'names the profile and where it was chosen (%s)', (approvalProfileSource, key) => {
            expect(formatWorkflowApprovalReason({ origin: { approvalProfileId: 'custom:careful', approvalProfileSource }, cause: undefined, profiles }))
                .toBe(reason(key, { profile: 'Careful' }));
        });

    it.each([['step', 'askStepUnnamed'], ['workflow', 'askWorkflowUnnamed'], ['trigger', 'askTriggerUnnamed']] as const)(
        'still says where the choice was made when its profile has no readable name (%s)', (approvalProfileSource, key) => {
            expect(formatWorkflowApprovalReason({ origin: { approvalProfileId: 'custom:deleted', approvalProfileSource }, cause: undefined, profiles })).toBe(reason(key));
        });

    it('names External / Restricted when a person chose it by hand', () => {
        expect(formatWorkflowApprovalReason({ origin: { ...outside, approvalProfileSource: 'workflow' }, cause: undefined, profiles: [] }))
            .toBe(reason('askWorkflow', { profile: 'External / Restricted' }));
    });

    it('names what started the Run from outside, and stays general when that has no readable name', () => {
        expect(formatWorkflowApprovalReason({ origin: outside, cause: pullRequest, profiles })).toBe(reason('askOutside', { source: 'GitHub' }));
        expect(formatWorkflowApprovalReason({ origin: outside, cause: channelMessage, profiles })).toBe(reason('askOutsideChannel'));
        expect(formatWorkflowApprovalReason({ origin: outside, cause: pullRequestUpdate, profiles })).toBe(reason('askOutsidePullRequestUpdate'));
        expect(formatWorkflowApprovalReason({ origin: outside, cause: undefined, profiles })).toBe(reason('askOutsideUnnamed'));
    });
});
