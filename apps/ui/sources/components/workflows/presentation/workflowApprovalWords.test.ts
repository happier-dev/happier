import { describe, expect, it } from 'vitest';
import { buildAskMeApprovalProfileIdV1, EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';

import { t } from '@/text';

import { readWorkflowApprovalReading } from './workflowApprovalStarts';
import { formatInheritedWorkflowApproval } from './workflowApprovalWords';

const careful = { id: 'custom:careful', name: 'Careful' };
const profiles = [careful, { id: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, name: 'External / Restricted' }];
const runNow = {};
const asksFirst = { trigger: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID };
const yourSettings = t('workflows.triggers.guided.profile.applies.yourSettings');
const dependsOnStart = t('workflows.triggers.guided.profile.applies.dependsOnStart');
const fromWorkflow = (profile: string) => t('workflows.triggers.guided.profile.applies.fromWorkflow', { profile });
/** Starts from outside ask first; the others get `otherwise`. */
const outsideAsksFirst = (otherwise: string) => t('workflows.triggers.guided.profile.applies.whenOutside', { outside: t('workflows.triggers.guided.profile.applies.asksFirstInline'), otherwise });
const format = (input: Parameters<typeof readWorkflowApprovalReading>[0], machineDefaultName: string | null = null) =>
    formatInheritedWorkflowApproval({ reading: readWorkflowApprovalReading(input), profiles, machineDefaultName });

describe('what a step without its own approval profile says', () => {
    it('says both answers when a trigger asks first and the others follow your settings', () => {
        expect(format({ starts: [runNow, asksFirst] })).toEqual({ label: dependsOnStart,
            note: outsideAsksFirst(yourSettings) });
    });

    it('names the Machine default only when the step really gets one', () => {
        expect(format({ starts: [runNow] })).toEqual({ label: yourSettings });
        expect(format({ starts: [runNow] }, 'Hands off')).toEqual({
            label: t('workflows.triggers.guided.profile.machineDefaultChip', { profile: 'Hands off' }) });
        expect(format({ starts: [runNow, asksFirst] }, 'Hands off')?.note)
            .toBe(outsideAsksFirst('Hands off'));
    });

    it('names where a chosen profile comes from', () => {
        expect(format({ workflow: careful.id, starts: [runNow, { trigger: null }] })).toEqual({ label: fromWorkflow('Careful') });
        expect(format({ workflow: buildAskMeApprovalProfileIdV1(careful.id), starts: [runNow] }))
            .toEqual({ label: fromWorkflow(`${t('leveledSettings.involvement.ask')} · Careful`) });
        // Account settings chosen on the workflow are a real choice, never "nothing chosen".
        expect(format({ workflow: null, starts: [runNow] }, 'Hands off')).toEqual({ label: yourSettings });
    });

    it('says that a trigger asks first although the workflow chose a profile', () => {
        expect(format({ workflow: careful.id, starts: [runNow, asksFirst] })).toEqual({ label: dependsOnStart,
            note: outsideAsksFirst('Careful') });
    });

    it('names External / Restricted when it was chosen, though no stored profile carries that name', () => {
        expect(formatInheritedWorkflowApproval({ profiles: [], machineDefaultName: null,
            reading: readWorkflowApprovalReading({ workflow: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, starts: [runNow] }) }))
            .toEqual({ label: fromWorkflow('External / Restricted') });
    });

    it('says only that it depends when the starts have more than two answers', () => {
        expect(format({ starts: [runNow, asksFirst, { trigger: careful.id }] })).toEqual({ label: dependsOnStart });
    });

    it('follows an existing Session a step writes into when no start gives it a profile', () => {
        expect(format({ writesIntoExistingSession: true, starts: [runNow, { trigger: careful.id }] })).toEqual({ label: t('workflows.triggers.guided.profile.applies.followsSession') });
    });

    it('says nothing when a trigger or a profile name could not be read', () => {
        expect(format({ starts: null })).toBeNull();
        expect(format({ workflow: 'custom:unread', starts: [runNow] })).toBeNull();
    });
});
