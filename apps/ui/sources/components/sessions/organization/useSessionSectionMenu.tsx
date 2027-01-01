import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import {
  SESSION_SECTION_ICON_CHOICES,
  SESSION_SECTION_ICONS,
  sectionAndCrewIconLabel,
  resolveSessionSectionIcon,
} from './sessionSectionIcons';

/**
 * A section's or folder's "…" menu, the same wherever it is managed (the list's group header, Settings →
 * Sessions → Sections), in the lab's order (fFolders-secmenu, fFolders-folmenu): what you can make here (New session
 * here, New folder), then edits (Rename, Change icon for a section, Move up and down), then Archive all and the
 * destructive Remove section / Delete folder. A folder takes no icon of its own: it always draws the folder glyph.
 * Each choice calls its host's handler; the writes stay with the section Actions.
 */
export function useSessionSectionMenu(
  props: Readonly<{
    /** A Section (the list's top level) or a folder inside a Section or a Project. Defaults to a Section. */
    kind?: 'section' | 'folder';
    icon: string | null;
    /** A locked name cannot be renamed or re-iconed; remove and archive work by id. */
    displayLocked: boolean;
    disabled?: boolean;
    /** Complete membership; omitted while it is not proven (unknown is not zero). */
    memberCount?: number;
    onRename: () => void | Promise<void>;
    onChangeIcon: (icon: IconName) => void | Promise<void>;
    onRemove: () => void | Promise<void>;
    onOpenWork?: () => void;
    onNewSession?: () => void;
    onNewFolder?: () => void | Promise<void>;
    onArchiveAll?: () => void | Promise<void>;
    onMove?: () => void;
    onMoveUp?: () => void;
    onMoveDown?: () => void;
  }>,
): Readonly<{
  items: DropdownMenuItem[];
  onSelect: (itemId: string) => Promise<void>;
}> {
  const { theme } = useUnistyles();
  const folder = props.kind === 'folder';
  const actionsDisabled = props.disabled === true || props.displayLocked;
  const iconColor = actionsDisabled
    ? theme.colors.text.tertiary
    : theme.colors.text.secondary;
  // A locked display still permits archiving once the Home has supplied the subtree count.
  const archiveCountUnavailable = props.memberCount === undefined;
  const archiveDisabled = props.disabled === true || archiveCountUnavailable || props.memberCount === 0;
  const archiveIconColor = archiveDisabled
    ? theme.colors.text.tertiary
    : theme.colors.text.secondary;
  const sectionIcon = resolveSessionSectionIcon(props.icon);
  const hasOpenWork = Boolean(props.onOpenWork);
  const hasNewSession = Boolean(props.onNewSession);
  const hasNewFolder = Boolean(props.onNewFolder);
  const hasArchiveAll = Boolean(props.onArchiveAll);
  const canChooseDestination = Boolean(props.onMove);
  const hasMoveUp = Boolean(props.onMoveUp);
  const hasMoveDown = Boolean(props.onMoveDown);
  const items = React.useMemo(
    (): DropdownMenuItem[] => [
      ...(hasOpenWork ? [{
        id: 'open-work', title: t('sessionWork.folder.open'),
        icon: <Icon name="arrow-square-out" size={16} color={iconColor} />,
        disabled: actionsDisabled, category: 'open',
      }] : []),
      ...(hasNewSession ? [{
        id: 'new-session', title: t('sessionsList.sectionNewSessionHere'),
        icon: <Icon name="plus" size={16} color={iconColor} />,
        disabled: actionsDisabled, category: 'create',
      }] : []),
      ...(hasNewFolder ? [{
        id: 'new-folder', title: t('sessionsList.newFolderDefaultName'),
        icon: <Icon name="folder-plus" size={16} color={iconColor} />,
        disabled: props.disabled === true, category: 'create',
      }] : []),
      {
        id: 'rename',
        title: folder ? t('sessionsList.renameFolder') : t('sessionsList.renameSection'),
        icon: <Icon name="pencil-simple" size={16} color={iconColor} />,
        disabled: actionsDisabled,
        category: 'edit',
      },
      ...(folder ? [] : [{
        id: 'icon',
        title: t('sessionsList.sectionChangeIcon'),
        icon: <Icon name={sectionIcon} size={16} color={iconColor} />,
        disabled: actionsDisabled,
        category: 'edit',
        submenu: {
          title: t('sessionsList.sectionChangeIcon'),
          maxWidthCap: 200,
          items: [],
          readChoices: () => SESSION_SECTION_ICONS.map(({ token, name }) => ({
            id: `icon:${name}`,
            title: sectionAndCrewIconLabel(token),
            icon: <Icon name={name} size={16} color={theme.colors.text.secondary} />,
            checked: name === sectionIcon,
          })),
        },
      }]),
      ...(canChooseDestination ? [{
        id: 'move-to', title: t('sessionsList.moveFolder'),
        icon: <Icon name="folder" size={16} color={iconColor} />,
        disabled: actionsDisabled, category: 'edit',
      }] : []),
      // Reordering stays a menu choice: the keyboard's only way to move a section without dragging.
      ...(hasMoveUp ? [{ id: 'move-up', title: t('common.moveUp'),
        icon: <Icon name="arrow-up" size={16} color={iconColor} />, disabled: actionsDisabled, category: 'edit' }] : []),
      ...(hasMoveDown ? [{ id: 'move-down', title: t('common.moveDown'),
        icon: <Icon name="arrow-down" size={16} color={iconColor} />, disabled: actionsDisabled, category: 'edit' }] : []),
      ...(hasArchiveAll
        ? [
            {
              id: 'archive-all',
              title: folder ? t('sessionsList.folderArchiveAll') : t('sessionsList.sectionArchiveAllInSection'),
              icon: <Icon name="archive" size={16} color={archiveIconColor} />,
              disabled: archiveDisabled,
              ...(archiveCountUnavailable ? { subtitle: t('sessionsList.folderRemoveCountUnavailable') } : {}),
              category: 'remove',
            },
          ]
        : []),
      {
        id: 'remove',
        title: folder ? t('sessionsList.deleteFolder') : t('sessionsList.removeSection'),
        // The title takes the danger tone; the glyph stays ink (DESIGN.md: colour means state, glyphs stay ink).
        icon: <Icon name="trash" size={16} color={theme.colors.text.secondary} />,
        destructive: true,
        category: 'remove',
      },
    ],
    [
      actionsDisabled,
      archiveCountUnavailable,
      archiveDisabled,
      archiveIconColor,
      canChooseDestination,
      folder,
      hasArchiveAll,
      hasNewSession,
      hasOpenWork,
      hasNewFolder,
      props.disabled,
      hasMoveUp,
      hasMoveDown,
      iconColor,
      sectionIcon,
      theme.colors.text.secondary,
    ],
  );
  const latest = React.useRef(props);
  latest.current = props;
  const onSelect = React.useCallback(
    async (itemId: string) => {
      const current = latest.current;
      if (itemId === 'remove') {
        await current.onRemove();
        return;
      }
      if (itemId === 'archive-all') {
        if (!archiveDisabled) await current.onArchiveAll?.();
        return;
      }
      if (itemId === 'new-folder') {
        if (!current.disabled) await current.onNewFolder?.();
        return;
      }
      if (actionsDisabled) return;
      if (itemId === 'open-work') {
        current.onOpenWork?.();
      } else if (itemId === 'new-session') {
        current.onNewSession?.();
      } else if (itemId === 'move-to' && canChooseDestination) {
        current.onMove?.();
      } else if (itemId === 'move-up') {
        current.onMoveUp?.();
      } else if (itemId === 'move-down') {
        current.onMoveDown?.();
      } else if (itemId === 'rename') {
        await current.onRename();
      } else if (itemId.startsWith('icon:')) {
        const choice = SESSION_SECTION_ICON_CHOICES.find(
          (candidate) => `icon:${candidate}` === itemId,
        );
        if (choice) await current.onChangeIcon(choice);
      }
    },
    [actionsDisabled, archiveDisabled, canChooseDestination],
  );
  return { items, onSelect };
}
