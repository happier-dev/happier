import { isExternalRestrictedApprovalProfileIdV1, type ApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { t } from '@/text';

import type { WorkflowApprovalReading } from './workflowApprovalStarts';
import { builtInApprovalProfileTitle } from '@/components/approvals/builtInApprovalProfileTitle';

type Outcome = Extract<WorkflowApprovalReading, { kind: 'one' }>['outcome'];

/** What a step without its own approval profile says: its control's value, and one sentence when a start changes it. */
export type InheritedWorkflowApproval = Readonly<{ label: string; note?: string }>;

/**
 * Words for the Protocol's answer. `machineDefaultName` is the profile the step's Machine gives its new Session, when
 * the step makes one and the Machine has one. Null when there is nothing true to say yet (a profile still unnamed).
 */
export function formatInheritedWorkflowApproval(input: Readonly<{
    reading: WorkflowApprovalReading | null;
    profiles: readonly Pick<ApprovalProfileV1, 'id' | 'name'>[];
    machineDefaultName: string | null;
}>): InheritedWorkflowApproval | null {
    const { reading, machineDefaultName } = input;
    if (reading === null) return null;
    if (reading.kind === 'followsSession') return { label: t('workflows.triggers.guided.profile.applies.followsSession') };
    const dependsOnStart = t('workflows.triggers.guided.profile.applies.dependsOnStart');
    if (reading.kind === 'varies') return { label: dependsOnStart };
    const nameOf = (id: string) => builtInApprovalProfileTitle(id) ?? input.profiles.find((profile) => profile.id === id)?.name ?? null;

    if (reading.kind === 'byStart') {
        const inline = (outcome: Outcome) => outcome.profileId === undefined
            ? machineDefaultName ?? t('workflows.triggers.guided.profile.applies.yourSettings')
            : outcome.profileId === null ? t('workflows.triggers.guided.profile.applies.yourSettings')
                : isExternalRestrictedApprovalProfileIdV1(outcome.profileId)
                    ? t('workflows.triggers.guided.profile.applies.asksFirstInline') : nameOf(outcome.profileId);
        const outside = inline(reading.outside);
        const otherwise = inline(reading.otherwise);
        return outside === null || otherwise === null ? { label: dependsOnStart }
            : { label: dependsOnStart, note: t('workflows.triggers.guided.profile.applies.whenOutside', { outside, otherwise }) };
    }

    const { profileId, from } = reading.outcome;
    if (profileId === undefined && machineDefaultName !== null) {
        return { label: t('workflows.triggers.guided.profile.machineDefaultChip', { profile: machineDefaultName }) };
    }
    if (profileId == null) return { label: t('workflows.triggers.guided.profile.applies.yourSettings') };
    const profile = nameOf(profileId);
    if (profile === null) return null;
    return { label: from === 'workflow' ? t('workflows.triggers.guided.profile.applies.fromWorkflow', { profile }) : profile };
}
