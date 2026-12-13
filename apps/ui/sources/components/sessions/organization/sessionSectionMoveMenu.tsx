import * as React from 'react';

import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { useUnistyles } from 'react-native-unistyles';
import type { SessionSection } from '@/sync/domains/session/organization/sections';
import { groupSessionFolderSelectionTargets, projectSessionFolderSelectionTargets, type useSessionFolderProjectDisplay } from './sessionFolderSelectionOptions';
import type { SessionFolderProjectFactsV1 } from '@happier-dev/protocol/sessions/organization/folders';
import { t } from '@/text';

import { SESSION_FOLDER_ICON, resolveSessionSectionIcon } from './sessionSectionIcons';

/** Where a Move to section choice files the Session(s): a section, New section…, or back to its project. */
export type SessionSectionMoveChoice =
    | Readonly<{ kind: 'section'; sectionId: string }>
    | Readonly<{ kind: 'new' }>
    | Readonly<{ kind: 'project' }>;

const ITEM_PREFIX = 'session.section.move:';
const NEW_ITEM_ID = `${ITEM_PREFIX}new`;
const PROJECT_ITEM_ID = `${ITEM_PREFIX}project`;
const SECTION_ITEM_PREFIX = `${ITEM_PREFIX}section:`;

export function readSessionSectionMoveMenuChoice(itemId: string): SessionSectionMoveChoice | null {
    if (itemId === NEW_ITEM_ID) return { kind: 'new' };
    if (itemId === PROJECT_ITEM_ID) return { kind: 'project' };
    if (!itemId.startsWith(SECTION_ITEM_PREFIX)) return null;
    const sectionId = itemId.slice(SECTION_ITEM_PREFIX.length);
    return sectionId ? { kind: 'section', sectionId } : null;
}

function MoveIcon(props: Readonly<{ name: IconName; color?: string }>) {
    const { theme } = useUnistyles();
    return <Icon name={props.name} size={16} color={props.color ?? theme.colors.text.secondary} />;
}

export type SessionSectionMoveMenuInput = Readonly<{
    /** The Home the moved Session(s) live on: only its sections can hold them. */
    serverId: string;
    sections: readonly SessionSection[];
    /** The current section of each moved Session (null: in its project). */
    currentSectionIds: readonly (string | null)[];
    /** The moved Session's project, named in "Back to {project}" when known. */
    projectTitle: string | null;
    unassignedLabel?: string;
    /** The menu's glyph colour; a chooser without one draws them in the secondary text role. */
    iconColor?: string;
    canCreate: boolean;
    project?: SessionFolderProjectFactsV1;
    entityKind?: 'session' | 'workflow';
    projects?: ReturnType<typeof useSessionFolderProjectDisplay>;
}>;

/**
 * The one Move to section choice list (lab `fFolders-moveto`): this Home's sections and their folders under
 * "Sections", then the moved Session's project as its own group (Back to {project}, then that Project's folders one
 * step in), then New section…. A Section draws its icon and a folder the folder glyph. The row menu draws it as a
 * submenu and the Move to… dialog and bulk move offer the same choices, so every entry point files through the same
 * places with the same names.
 */
export function buildSessionSectionMoveMenuItems(input: SessionSectionMoveMenuInput): DropdownMenuItem[] {
    const projectTitle = input.projectTitle?.trim() || null;
    const rows = projectSessionFolderSelectionTargets(input.sections, input.serverId, input.project, {
        includeAllProjects: input.entityKind === 'workflow',
    }, input.projects, input.entityKind === 'workflow' ? null : projectTitle);
    const groups = groupSessionFolderSelectionTargets(rows);
    const allIn = (sectionId: string | null) => input.currentSectionIds.length > 0
        && input.currentSectionIds.every((current) => current === sectionId);
    const projectCategory = input.entityKind === 'workflow' ? null : projectTitle;
    const toItem = ({ section, title, depth }: (typeof rows)[number], category: string, treeDepth: number): DropdownMenuItem => ({
        id: `${SECTION_ITEM_PREFIX}${section.address.sectionId}`,
        title,
        category,
        ...(treeDepth > 0 ? { treeDepth } : {}),
        icon: <MoveIcon name={resolveSessionSectionIcon(section.display.status === 'available' ? section.display.value.icon : null,
            { folder: depth > 0 || Boolean(section.project) })} color={input.iconColor} />,
        ...(allIn(section.address.sectionId) ? { checked: true } : {}),
    });
    const items: DropdownMenuItem[] = groups.filter(entry => entry.group?.kind === 'sections')
        .flatMap(entry => entry.targets.map(row => toItem(row, row.group.title, row.depth)));
    items.push({
        id: PROJECT_ITEM_ID,
        title: input.unassignedLabel ?? (projectTitle
            ? t('sessionsList.moveToProjectNamed', { project: projectTitle })
            : t('sessionsList.moveToWorkspaceRoot')),
        ...(projectCategory ? { category: projectCategory } : {}),
        icon: <MoveIcon name={SESSION_FOLDER_ICON} color={input.iconColor} />,
        ...(allIn(null) ? { disabled: true, checked: true } : {}),
    });
    for (const entry of groups) {
        if (entry.group?.kind !== 'project') continue;
        for (const row of entry.targets) items.push(toItem(row, row.group.title, row.depth + Number(Boolean(projectCategory))));
    }
    if (input.canCreate) {
        items.push({ id: NEW_ITEM_ID, title: t('sessionsList.newSectionEllipsis'),
            icon: <MoveIcon name="plus" color={input.iconColor} /> });
    }
    return items;
}
