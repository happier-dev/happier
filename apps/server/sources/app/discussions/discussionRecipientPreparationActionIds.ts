import type { ActionId } from '@happier-dev/protocol/actions/actionIds';

export const DISCUSSION_RECIPIENT_PREPARATION_ACTION_IDS = [
    'discussion.access.grants.set',
    'discussion.create',
    'discussion.get',
    'discussion.invite',
] as const satisfies readonly [ActionId, ...ActionId[]];

export function isDiscussionRecipientPreparationActionId(actionId: ActionId): boolean {
    return DISCUSSION_RECIPIENT_PREPARATION_ACTION_IDS.some(candidate => candidate === actionId);
}
