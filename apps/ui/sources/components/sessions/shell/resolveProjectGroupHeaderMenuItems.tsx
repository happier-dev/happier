import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import React from 'react';
import { getPreferredLanguage, t } from '@/text';
import { LruMap } from '@/utils/cache/lruMap';

import { readSessionListShellCacheMaxEntriesFromEnv } from './sessionListShellCacheConfig';
import { Icon, type IconName } from '@/components/ui/icons/Icon';

const PROJECT_GROUP_HEADER_MENU_ITEMS_CACHE = new LruMap<string, ReadonlyArray<DropdownMenuItem>>({
    maxEntries: readSessionListShellCacheMaxEntriesFromEnv(),
});

/**
 * A Project group's "…" menu in the Section menu's grammar (lab `fFolders-projmenu`): what you can make here (New
 * session here, New folder), then Open project, then the group's own edits (Rename, colour, Reset name, Move up and
 * down). Every row carries its glyph in the secondary ink, like the Section and folder menus.
 */
export function resolveProjectGroupHeaderMenuItems(input: Readonly<{
    canCreateSession?: boolean;
    canOpenProject: boolean;
    canAddFolder: boolean;
    canRename: boolean;
    hasCustomLabel: boolean;
    canMoveUp?: boolean;
    canMoveDown?: boolean;
    actionIconColor: string;
}>): ReadonlyArray<DropdownMenuItem> {
    const cacheKey = [
        getPreferredLanguage(),
        input.canCreateSession ? '1' : '0',
        input.canOpenProject ? '1' : '0',
        input.canAddFolder ? '1' : '0',
        input.canRename ? '1' : '0',
        input.hasCustomLabel ? '1' : '0',
        input.canMoveUp ? '1' : '0',
        input.canMoveDown ? '1' : '0',
        input.actionIconColor,
    ].join('|');
    const cached = PROJECT_GROUP_HEADER_MENU_ITEMS_CACHE.get(cacheKey);
    if (cached) {
        return cached;
    }

    const icon = (name: IconName) => <Icon name={name} size={16} color={input.actionIconColor} />;
    const next: DropdownMenuItem[] = [
        ...(input.canCreateSession ? [{
            id: 'newSession', title: t('sessionsList.sectionNewSessionHere'), icon: icon('plus'), category: 'create',
        } satisfies DropdownMenuItem] : []),
        ...(input.canAddFolder ? [{
            id: 'addFolder',
            testID: 'session-folder-add-root',
            title: t('sessionsList.newFolderDefaultName'),
            icon: icon('folder-plus'),
            category: 'create',
        } satisfies DropdownMenuItem] : []),
        ...(input.canOpenProject ? [{
            id: 'openProject', title: t('sessionsList.openProject'), icon: icon('arrow-square-out'), category: 'open',
        } satisfies DropdownMenuItem] : []),
        ...(input.canRename ? [{
            id: 'rename', title: t('sessionsList.renameWorkspace'), icon: icon('pencil-simple'), category: 'edit',
        } satisfies DropdownMenuItem] : []),
        ...(input.canRename && input.hasCustomLabel ? [{
            id: 'reset', title: t('sessionsList.resetWorkspaceName'), icon: icon('arrow-clockwise'), category: 'edit',
        } satisfies DropdownMenuItem] : []),
        // Reordering stays a menu choice: the keyboard's only way to move a group without dragging.
        ...(input.canMoveUp ? [{ id: 'moveUp', title: t('common.moveUp'), icon: icon('arrow-up'), category: 'edit' } satisfies DropdownMenuItem] : []),
        ...(input.canMoveDown ? [{ id: 'moveDown', title: t('common.moveDown'), icon: icon('arrow-down'), category: 'edit' } satisfies DropdownMenuItem] : []),
    ];

    PROJECT_GROUP_HEADER_MENU_ITEMS_CACHE.set(cacheKey, next);
    return next;
}
