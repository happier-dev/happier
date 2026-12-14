import * as React from 'react';

import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { useUnistyles } from 'react-native-unistyles';
import type { SessionSection } from '@/sync/domains/session/organization/sections';
import { groupSessionFolderSelectionTargets, projectSessionFolderSelectionTargets, type useSessionFolderProjectDisplay } from './sessionFolderSelectionOptions';
import { sessionFolderProjectAcceptsSessionV1, type SessionFolderProjectFactsV1 } from '@happier-dev/protocol/sessions/organization/folders';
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
    /** A folder being moved: it cannot go inside itself or its subfolders, and leaving its parent makes it a Section. */
    movingFolderId?: string;
    /**
     * The Session list's Move to (row submenu and sheet) also lists other Projects' folders, refused with why (lab
     * `fFolders-moveto`); a chooser that only places a draft (the composer's Where it's listed) offers what it can take.
     */
    showUnavailable?: boolean;
}>;

/** A place in the choice list. `path` names the Section, Project and folders it sits in, for a list that shows it out of its tree. */
export type SessionSectionMoveMenuItem = DropdownMenuItem & Readonly<{ path?: string }>;

const PATH_SEPARATOR = ' › ';

/**
 * The one Move to section choice list (lab `fFolders-moveto`): this Home's sections and their folders under
 * "Sections", then the moved Session's project as its own group (Back to {project}, then that Project's folders one
 * step in), then other Projects' folders under Unavailable with the Project rule's reason, then New section…. A
 * Section draws its icon and a folder the folder glyph. The row menu draws it as a submenu and the Move to… dialog and
 * bulk move offer the same choices, so every entry point files through the same places with the same names.
 */
export function buildSessionSectionMoveMenuItems(input: SessionSectionMoveMenuInput): SessionSectionMoveMenuItem[] {
    const projectTitle = input.projectTitle?.trim() || null;
    const workflow = input.entityKind === 'workflow';
    const rows = projectSessionFolderSelectionTargets(input.sections, input.serverId, input.project, {
        includeAllProjects: workflow,
    }, input.projects, workflow ? null : projectTitle);
    // Another Project's folders, refused by the same Project rule the picker rows apply, each under its own Project's
    // name. Listed for a Session's Move to only: a folder being moved has its own drag rules, and a workflow takes any folder.
    const unavailable = workflow || input.movingFolderId || !input.showUnavailable ? [] : projectSessionFolderSelectionTargets(input.sections,
        input.serverId, input.project, { includeAllProjects: true }, input.projects, null)
        .filter(row => !sessionFolderProjectAcceptsSessionV1(row.section.project ?? null, input.project ?? {}));
    const groups = groupSessionFolderSelectionTargets(rows);
    // A folder cannot go inside itself or its own subfolders (the drag's cycle refusal, said on the row).
    const movingBranch = new Set<string>();
    if (input.movingFolderId) {
        movingBranch.add(input.movingFolderId);
        for (const row of rows) {
            if (row.section.parentId && movingBranch.has(row.section.parentId)) movingBranch.add(row.section.address.sectionId);
        }
    }
    const movingFolder = input.movingFolderId
        ? input.sections.find(section => section.address.sectionId === input.movingFolderId) : undefined;
    const allIn = (sectionId: string | null) => input.currentSectionIds.length > 0
        && input.currentSectionIds.every((current) => current === sectionId);
    const projectCategory = input.entityKind === 'workflow' ? null : projectTitle;
    const placesById = new Map([...rows, ...unavailable].map(row => [row.section.address.sectionId, row]));
    const readPath = (row: (typeof rows)[number]): string => {
        const places: string[] = [];
        for (let parent = row.section.parentId ? placesById.get(row.section.parentId) : undefined; parent;
            parent = parent.section.parentId ? placesById.get(parent.section.parentId) : undefined) places.unshift(parent.title);
        if (row.group.kind === 'project') places.unshift(row.group.title);
        return places.join(PATH_SEPARATOR);
    };
    const toItem = (row: (typeof rows)[number], category: string, treeDepth: number): SessionSectionMoveMenuItem => {
        const { section, title, depth } = row;
        const path = readPath(row);
        return {
            id: `${SECTION_ITEM_PREFIX}${section.address.sectionId}`,
            title,
            category,
            ...(treeDepth > 0 ? { treeDepth } : {}),
            icon: <MoveIcon name={resolveSessionSectionIcon(section.display.status === 'available' ? section.display.value.icon : null,
                { folder: depth > 0 || Boolean(section.project) })} color={input.iconColor} />,
            ...(allIn(section.address.sectionId) ? { checked: true }
                : movingBranch.has(section.address.sectionId)
                    ? { disabled: true, subtitle: t('entityDragDrop.reasons.descendantCycle') } : {}),
            ...(path ? { path } : {}),
        };
    };
    const items: SessionSectionMoveMenuItem[] = groups.filter(entry => entry.group?.kind === 'sections')
        .flatMap(entry => entry.targets.map(row => toItem(row, row.group.title, row.depth)));
    items.push({
        id: PROJECT_ITEM_ID,
        title: input.unassignedLabel ?? (movingFolder && !movingFolder.project ? t('sessionsList.moveFolderToTopLevel') : projectTitle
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
    // Another Project's folders stay visible, refused with why, so a missing destination never reads as gone.
    for (const row of unavailable) {
        items.push({ ...toItem(row, t('entityDragDrop.chooser.unavailable'), row.depth), disabled: true,
            subtitle: t('sessionsList.moveSheetOtherProjectFolder', { project: row.group.title }) });
    }
    if (input.canCreate) {
        items.push({ id: NEW_ITEM_ID, title: t('sessionsList.newSectionEllipsis'),
            icon: <MoveIcon name="plus" color={input.iconColor} /> });
    }
    return items;
}
