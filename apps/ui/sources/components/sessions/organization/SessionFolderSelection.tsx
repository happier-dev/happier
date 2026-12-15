import * as React from 'react';
import { SelectionList, type SelectionListOption, type SelectionListStep } from '@/components/ui/selectionList';
import { rankOptionsByQuery } from '@/components/ui/selectionList/SelectionListRenderPlan';
import { Modal } from '@/modal';
import type { SectionAddress, SessionSection } from '@/sync/domains/session/organization/sections';
import type { SessionFolderProjectFactsV1 } from '@happier-dev/protocol/sessions/organization/folders';
import { buildSessionFolderSelectionListOption, useSessionFolderProjectDisplay } from './sessionFolderSelectionOptions';
import { useHappyAction } from '@/hooks/ui/useHappyAction';
import { t, usePreferredLanguage } from '@/text';
import { Platform } from 'react-native';
import { useHappierTouchPrimaryPointer } from '@happier-dev/plugin-ui/environment';
import { buildSessionSectionMoveMenuItems, readSessionSectionMoveMenuChoice, type SessionSectionMoveMenuItem } from './sessionSectionMoveMenu';

export type SessionSectionChooserProps = Readonly<{
    sourceLabel: string;
    /** The moved thing's name (quoted in the title) or a count of a selection ("3 selected sessions"). */
    sourceLabelKind?: 'name' | 'selection';
    serverId: string;
    value: SectionAddress | null;
    sections: readonly SessionSection[];
    onChange: (next: SectionAddress | null) => void;
    onCreate?: () => Promise<SectionAddress | null>;
    disabledReason?: string;
    projectTitle?: string | null;
    project?: SessionFolderProjectFactsV1;
    entityKind?: 'session' | 'workflow';
    unassignedLabel?: string;
    /** Bulk selections retain each member's current assignment without inventing one common value. */
    currentSectionIds?: readonly (string | null)[];
    onCancel: () => void;
}>;

/** Controlled Info/bulk chooser. Loading, Account lifetime and writes remain with its host. */
export function SessionSectionChooser(props: SessionSectionChooserProps): React.ReactElement {
    const touchPrimary = useHappierTouchPrimaryPointer(Platform.OS);
    const language = usePreferredLanguage();
    const { serverId, sections, currentSectionIds, entityKind, project, projectTitle, unassignedLabel, disabledReason } = props;
    const projects = useSessionFolderProjectDisplay(serverId, entityKind === 'workflow');
    const currentFolderId = props.value?.serverId === serverId ? props.value.sectionId : null;
    const canCreate = props.onCreate !== undefined;
    const items = React.useMemo(() => buildSessionSectionMoveMenuItems({
        serverId, sections, currentSectionIds: currentSectionIds ?? [currentFolderId], projectTitle: projectTitle ?? null,
        canCreate, unassignedLabel, project, entityKind, projects,
    }), [serverId, sections, currentSectionIds, currentFolderId, projectTitle, canCreate, unassignedLabel,
        project, entityKind, projects, language]);
    const [busy, select] = useHappyAction(async (id: string) => {
        if (props.disabledReason) return;
        const item = items.find(candidate => candidate.id === id);
        if (!item || item.disabled || item.checked) return;
        const choice = readSessionSectionMoveMenuChoice(id);
        if (choice?.kind === 'project') props.onChange(null);
        else if (choice?.kind === 'new') {
            const created = await props.onCreate?.();
            if (created?.serverId === props.serverId) props.onChange(created);
        } else if (choice?.kind === 'section') {
            const section = props.sections.find(candidate => candidate.address.serverId === props.serverId
                && candidate.address.sectionId === choice.sectionId);
            if (section) props.onChange(section.address);
        }
    });
    const title = resolveSessionFolderSelectionTitle(props);
    const rootStep = React.useMemo(() => buildSessionFolderMoveSelectionStep({ title, items, disabledReason, busy }),
        [title, items, disabledReason, busy, language]);
    return <SelectionList rootStep={rootStep} optionPresentation="menu" autoFocusInputOnWeb={!touchPrimary}
        onSelect={select}
        onRequestClose={props.onCancel}
        keyboardHintsEnabled={false} disableTransitions testID="session-folder-selection" />;
}

export function buildSessionFolderMoveSelectionStep(params: Readonly<{
    title: string;
    items: readonly SessionSectionMoveMenuItem[];
    disabledReason?: string;
    busy?: boolean;
    readRefusal?: (id: string) => string | null;
}>): SelectionListStep {
    return {
        id: 'root',
        title: params.title,
        inputPlaceholder: t('sessionsList.moveSheetSearchPlaceholder'),
        emptyStateLabel: params.disabledReason ?? t('sessionsList.moveSheetEmpty'),
        // The menu's groups (Sections, the Project, then New section…), each under its own title.
        // A search leaves the tree, so each match says the place it sits in instead (lab fFolders search).
        searchAcrossSections: true,
        sections: groupSessionFolderMoveItems(params.items).map((group, index) => {
            const options = group.items.map((item): SelectionListOption => {
                // A row the list itself refuses says its own reason; the rest ask the destination's owner.
                const refusal = item.checked ? null : item.disabled && item.subtitle ? item.subtitle : params.readRefusal?.(item.id);
                return buildSessionFolderSelectionListOption({ id: item.id, label: item.title,
                    disabled: Boolean(params.busy || params.disabledReason || refusal || item.disabled || item.checked),
                    ...(refusal ? { subtitle: refusal } : {}),
                    // The current place stays in the tree, dimmed and saying so (lab fFolders-moveto).
                    ...(item.checked ? { rightAccessory: t('sessionsList.moveSheetAlreadyHere') } : {}),
                    ...(item.icon ? { icon: item.icon } : {}) }, item.treeDepth);
            });
            const matches = options.map((option, position) => {
                const path = group.items[position]?.path;
                return { ...option, treeDepth: undefined, ...(path ? { titleQualifier: path } : {}) };
            });
            return {
                kind: 'static', id: `folders:${index}`, ...(group.title ? { title: group.title } : {}), options,
                filterOptions: (query: string) => rankOptionsByQuery(matches, query),
            };
        }),
    };
}

function resolveSessionFolderSelectionTitle(params: Pick<SessionSectionChooserProps, 'sourceLabel' | 'sourceLabelKind'>): string {
    return params.sourceLabelKind === 'selection'
        ? t('sessionsList.moveSheetTitleSelection', { item: params.sourceLabel })
        : t('sessionsList.moveSheetTitle', { item: params.sourceLabel });
}

function groupSessionFolderMoveItems(items: readonly SessionSectionMoveMenuItem[]): { title?: string; items: SessionSectionMoveMenuItem[] }[] {
    const groups: { title?: string; items: SessionSectionMoveMenuItem[] }[] = [];
    for (const item of items) {
        const last = groups.at(-1);
        if (last && last.title === item.category) last.items.push(item);
        else groups.push({ ...(item.category ? { title: item.category } : {}), items: [item] });
    }
    return groups;
}

/** Undefined cancels; null is an explicit Back to project choice. */
export function openSessionFolderSelection(params: Omit<SessionSectionChooserProps, 'onChange' | 'onCancel'>): Promise<SectionAddress | null | undefined> {
    return new Promise(resolve => {
        let settled = false;
        let modalId: string | null = null;
        const settle = (target: SectionAddress | null | undefined) => {
            if (settled) return;
            settled = true;
            if (modalId) Modal.hide(modalId);
            resolve(target);
        };
        modalId = Modal.show({
            component: SessionSectionChooser,
            chrome: { kind: 'card', title: resolveSessionFolderSelectionTitle(params) },
            closeOnBackdrop: true,
            onRequestClose: () => settle(undefined),
            props: { ...params, onChange: settle, onCancel: () => settle(undefined) },
        });
    });
}
