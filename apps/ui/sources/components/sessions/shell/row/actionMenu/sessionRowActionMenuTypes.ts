import type { SessionAutoFollowPreferencesV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import type { DropdownMenuItem, DropdownMenuSelection } from '@/components/ui/forms/dropdown/DropdownMenu';
import type { SessionActionTarget } from '@/components/sessions/actions/sessionActionTypes';
import type { SessionReminderPresetV1 } from '@/sync/domains/session/organization/sessionReminderPreset';
import type { SessionReminderPresentation } from '@/sync/domains/session/organization/attentionStanding';
import type { SessionAppearanceColorMenuInput } from '@/components/sessions/organization/sessionAppearanceColorMenu';
import type { SessionSpaceMembershipMenu } from '@/components/sessions/organization/sessionSpaceMembershipMenu';

export const SESSION_ROW_ACTION_SELECT_ID = 'selection.select';
/** Opens the row's Session: the first row of the Bots roster's compact menu. */
export const SESSION_ROW_ACTION_OPEN_ID = 'row.open';
export const SESSION_ROW_ACTION_OPEN_SIDE_CHAT_ID = 'row.open-in-side-chat';
export const SESSION_ROW_ACTION_GO_TO_PROJECT_ID = 'row.go-to-project';

export type SessionRowMoreMenuBuildParams = Readonly<{
    archivePending?: boolean;
    target: SessionActionTarget;
    followDefaults?: SessionAutoFollowPreferencesV1;
    iconColor: string;
    /** Which menu this row carries: the ordinary list menu, or the Bots roster's compact one. */
    surface?: 'rowMenu' | 'botsRoster';
    sideChatAvailable?: boolean;
    /** The bound ⌥↵ that opens the highlighted row in Side Chat, beside its menu item. */
    sideChatShortcut?: string;
    /** The list shows this row's project heading, so the row can take you to it. */
    canGoToProject?: boolean;
    leadingItems?: readonly DropdownMenuItem[];
    trailingItems?: readonly DropdownMenuItem[];
    canMoveToFolder?: boolean;
    /** Move to section's submenu choices (lab `clsections:menu`); absent, the item opens the move sheet. */
    sectionMoveItems?: readonly DropdownMenuItem[] | null;
    /** Captured by the list's opted-in domain owner when the row menu opens. */
    spaceMembershipMenu?: SessionSpaceMembershipMenu | null;
    reminderPresets?: readonly SessionReminderPresetV1[];
    reminder?: SessionReminderPresentation | null;
    reminderNowMs?: number;
    /** Null when the session's server cannot store a session colour; the action is then hidden. */
    appearance?: SessionAppearanceColorMenuInput | null;
}>;

export type SessionRowActionMenuState = Readonly<{
    settle?: () => Promise<void>;
    reminderMenu?: DropdownMenuItem;
    tagMenuItems: readonly DropdownMenuItem[];
    handleTagMenuSelect: (tagId: string) => void;
    handleTagMenuCreate: (query: string) => void;
    moreMenuItems: DropdownMenuItem[];
    handleMoreMenuSelect: (itemId: string, selection?: DropdownMenuSelection) => Promise<void>;
    contextMenuItems: DropdownMenuItem[];
    handleContextMenuSelect: (itemId: string, selection?: DropdownMenuSelection) => void;
    mutatingSession: boolean;
}>;
