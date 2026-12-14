import * as React from 'react';
import { SelectionList, type SelectionListStep } from '@/components/ui/selectionList';
import { Modal } from '@/modal';
import type { SectionAddress, SessionSection } from '@/sync/domains/session/organization/sections';
import type { SessionFolderProjectFactsV1 } from '@happier-dev/protocol/sessions/organization/folders';
import { buildSessionFolderSelectionListOption, useSessionFolderProjectDisplay } from './sessionFolderSelectionOptions';
import { useHappyAction } from '@/hooks/ui/useHappyAction';
import { t } from '@/text';
import { buildSessionSectionMoveMenuItems, readSessionSectionMoveMenuChoice } from './sessionSectionMoveMenu';
import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';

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
    const projects = useSessionFolderProjectDisplay(props.serverId, props.entityKind === 'workflow');
    const items = buildSessionSectionMoveMenuItems({
        serverId: props.serverId, sections: props.sections,
        currentSectionIds: props.currentSectionIds ?? [props.value?.serverId === props.serverId ? props.value.sectionId : null],
        projectTitle: props.projectTitle ?? null, canCreate: Boolean(props.onCreate),
        unassignedLabel: props.unassignedLabel,
        project: props.project, entityKind: props.entityKind, projects,
    });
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
    const rootStep = buildSessionFolderMoveSelectionStep({
        title: resolveSessionFolderSelectionTitle(props), items,
        disabledReason: props.disabledReason, busy,
    });
    return <SelectionList rootStep={rootStep} optionPresentation="menu"
        onSelect={select}
        onRequestClose={props.onCancel}
        keyboardHintsEnabled={false} disableTransitions testID="session-folder-selection" />;
}

export function buildSessionFolderMoveSelectionStep(params: Readonly<{
    title: string;
    items: readonly DropdownMenuItem[];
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
        sections: groupSessionFolderMoveItems(params.items).map((group, index) => ({
            kind: 'static', id: `folders:${index}`, ...(group.title ? { title: group.title } : {}),
            options: group.items.map(item => {
                // A row the list itself refuses says its own reason; the rest ask the destination's owner.
                const refusal = item.checked ? null : item.disabled && item.subtitle ? item.subtitle : params.readRefusal?.(item.id);
                return buildSessionFolderSelectionListOption({ id: item.id, label: item.title,
                    disabled: Boolean(params.busy || params.disabledReason || refusal || item.disabled || item.checked),
                    ...(refusal ? { subtitle: refusal } : {}),
                    // The current place stays in the tree, dimmed and saying so (lab fFolders-moveto).
                    ...(item.checked ? { rightAccessory: t('sessionsList.moveSheetAlreadyHere') } : {}),
                    ...(item.icon ? { icon: item.icon } : {}) }, item.treeDepth);
            }),
        })),
    };
}

function resolveSessionFolderSelectionTitle(params: Pick<SessionSectionChooserProps, 'sourceLabel' | 'sourceLabelKind'>): string {
    return params.sourceLabelKind === 'selection'
        ? t('sessionsList.moveSheetTitleSelection', { item: params.sourceLabel })
        : t('sessionsList.moveSheetTitle', { item: params.sourceLabel });
}

function groupSessionFolderMoveItems(items: readonly DropdownMenuItem[]): { title?: string; items: DropdownMenuItem[] }[] {
    const groups: { title?: string; items: DropdownMenuItem[] }[] = [];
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
