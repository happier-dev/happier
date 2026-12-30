import type * as React from 'react';

import { getSessionActionMetadata, resolveSessionActionTitle } from './sessionActionMetadata';
import type { IconName } from '@/components/ui/icons/Icon';
import {
    SESSION_BULK_ACTION_IDS,
    type SessionBulkActionId,
    type SessionBulkActionTarget,
} from './sessionBulkActionTypes';

type BulkActionIconName = IconName;

export type SessionBulkActionDescriptor = Readonly<{
    id: SessionBulkActionId;
    title: string;
    icon: BulkActionIconName;
    placement?: 'menu';
    requiresConfirmation?: boolean;
    destructive?: boolean;
}>;

function createBulkDescriptor(actionId: SessionBulkActionId): SessionBulkActionDescriptor {
    const metadata = getSessionActionMetadata(actionId);
    if (!metadata) {
        throw new Error(`Missing session action metadata for ${actionId}`);
    }
    return {
        id: actionId,
        title: resolveSessionActionTitle(metadata),
        icon: metadata.icon,
        requiresConfirmation: metadata.irreversible,
        destructive: metadata.irreversible,
    };
}

export function listSessionBulkActionDescriptors(params: Readonly<{
    targets: readonly SessionBulkActionTarget[];
    tagsEnabled: boolean;
    moveEnabled: boolean;
}>): SessionBulkActionDescriptor[] {
    const targets = params.targets;
    if (targets.length === 0) return [];
    const hasStoppable = targets.some((target) => target.canStopAfterPresenceExpiry === true
        || (target.active === true && target.canStop === true));
    const hasArchivable = targets.some((target) => target.archived !== true && target.canArchive === true);
    const hasUnarchivable = targets.some((target) => target.archived === true && target.canUnarchive === true);
    const hasPinned = targets.some((target) => target.pinned === true);
    const hasUnpinned = targets.some((target) => target.pinned !== true);
    const hasTags = targets.some((target) => (target.tags?.length ?? 0) > 0);
    const hasUnread = targets.some((target) => target.readState === 'unread');
    const hasRead = targets.some((target) => target.readState === 'read');
    const hasStanding = targets.some((target) => target.standing === true);
    const hasNonStanding = targets.some((target) => target.standing === false);
    const descriptors: SessionBulkActionDescriptor[] = [];

    if (hasStoppable) {
        descriptors.push(createBulkDescriptor(SESSION_BULK_ACTION_IDS.stop));
    }
    if (hasArchivable) {
        descriptors.push(createBulkDescriptor(SESSION_BULK_ACTION_IDS.archive));
    }
    if (hasUnarchivable) {
        descriptors.push(createBulkDescriptor(SESSION_BULK_ACTION_IDS.unarchive));
    }
    if (hasNonStanding) {
        descriptors.push(createBulkDescriptor(SESSION_BULK_ACTION_IDS.setAttentionStanding));
    }
    if (hasStanding) {
        descriptors.push(createBulkDescriptor(SESSION_BULK_ACTION_IDS.clearAttentionStanding));
    }
    if (hasUnpinned) {
        descriptors.push(createBulkDescriptor(SESSION_BULK_ACTION_IDS.pin));
    }
    if (hasPinned) {
        descriptors.push(createBulkDescriptor(SESSION_BULK_ACTION_IDS.unpin));
    }
    if (params.tagsEnabled) {
        descriptors.push(createBulkDescriptor(SESSION_BULK_ACTION_IDS.tagsAdd));
        if (hasTags) {
            descriptors.push(createBulkDescriptor(SESSION_BULK_ACTION_IDS.tagsRemove));
        }
        descriptors.push(createBulkDescriptor(SESSION_BULK_ACTION_IDS.tagsSet));
    }
    if (params.moveEnabled && targets.some((target) => target.canMoveToFolder === true)) {
        descriptors.push(createBulkDescriptor(SESSION_BULK_ACTION_IDS.moveToFolder));
    }

    // Conditional read verbs follow the frequent verbs and default to ⋯. They remain pinnable
    // through the shared placement owner without displacing Pin when the selection changes.
    if (hasUnread) {
        descriptors.push({ ...createBulkDescriptor(SESSION_BULK_ACTION_IDS.markRead), placement: 'menu' });
    }
    if (hasRead) {
        descriptors.push({ ...createBulkDescriptor(SESSION_BULK_ACTION_IDS.markUnread), placement: 'menu' });
    }

    return descriptors;
}
