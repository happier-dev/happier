export * from '@happier-dev/protocol/sessions/actions/sessionActionIds';
import { SESSION_ACTION_MARK_READ_ID, SESSION_ACTION_MARK_UNREAD_ID, SESSION_ACTION_SET_ATTENTION_STANDING_ID, SESSION_ACTION_CLEAR_ATTENTION_STANDING_ID } from '@happier-dev/protocol/sessions/actions/sessionActionIds';
import { REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

export const SESSION_EXPORT_MENU_ID = 'header.exportSession';
export const SESSION_CHANGE_PROJECT_MENU_ID = 'header.changeProject';
export const REVIEW_QA_ENTRY_ID = `${REVIEW_START_ACTION_ID_V1}:qa`;

export function resolveManualReadStateFromSessionActionId(actionId: string): 'read' | 'unread' | null {
    if (actionId === SESSION_ACTION_MARK_READ_ID) return 'read';
    if (actionId === SESSION_ACTION_MARK_UNREAD_ID) return 'unread';
    return null;
}

export function resolveAttentionStandingFromSessionActionId(actionId: string): boolean | null {
    if (actionId === SESSION_ACTION_SET_ATTENTION_STANDING_ID) return true;
    if (actionId === SESSION_ACTION_CLEAR_ATTENTION_STANDING_ID) return false;
    return null;
}
