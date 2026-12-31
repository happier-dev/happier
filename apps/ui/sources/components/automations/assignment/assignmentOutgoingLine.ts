import type { IconName } from '@/components/ui/icons/Icon';
import { getPermissionModeOptionsForAgentType, type AssignmentStartOutgoing } from '@/sync/domains/permissions/permissionModeOptions';
import { t } from '@/text';

export type AssignmentOutgoing = AssignmentStartOutgoing & Readonly<{ agentId: string }>;
export type AssignmentOutgoingLine = Readonly<{ icon: IconName; title: string; note?: string }>;

/** Names what the start does before something goes out. Where the mode promises nothing, it is only the mode's own name. */
export function presentAssignmentOutgoing({ agentId, mode, kind }: AssignmentOutgoing): AssignmentOutgoingLine | undefined {
    if (kind === 'asks') return { icon: 'shield-check', title: t('assignmentStart.asksFirst'), note: t('assignmentStart.asksFirstNote') };
    if (kind === 'never') return { icon: 'lightning', title: t('assignmentStart.neverAsks'), note: t('assignmentStart.neverAsksNote') };
    const option = getPermissionModeOptionsForAgentType(agentId).find(entry => entry.value === mode);
    if (!option) return undefined;
    const note = kind === 'sometimes' ? t('assignmentStart.sometimesAsks') : kind === 'ownDefault' ? option.description : undefined;
    return { icon: option.icon as IconName, title: option.label, ...(note ? { note } : {}) };
}
