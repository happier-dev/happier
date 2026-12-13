import * as React from 'react';
import { SelectionList, type SelectionListStep } from '@/components/ui/selectionList';
import { Modal } from '@/modal';
import type { SectionAddress, SessionSection } from '@/sync/domains/session/organization/sections';
import type { SessionFolderProjectFactsV1 } from '@happier-dev/protocol/sessions/organization/folders';
import { buildSessionFolderSelectionListOption, useSessionFolderProjectDisplay } from './sessionFolderSelectionOptions';
import { useHappyAction } from '@/hooks/ui/useHappyAction';
import { t } from '@/text';
import { buildSessionSectionMoveMenuItems, readSessionSectionMoveMenuChoice } from './sessionSectionMoveMenu';

export type SessionSectionChooserProps = Readonly<{
    sourceLabel: string;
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
        title: t('sessionsList.moveSheetTitle', { item: props.sourceLabel }), items,
        disabledReason: props.disabledReason, busy,
    });
    return <SelectionList rootStep={rootStep}
        onSelect={select}
        onRequestClose={props.onCancel}
        keyboardHintsEnabled={false} disableTransitions testID="session-folder-selection" />;
}

type FolderMoveItem = ReturnType<typeof buildSessionSectionMoveMenuItems>[number];

export function buildSessionFolderMoveSelectionStep(params: Readonly<{
    title: string;
    items: readonly FolderMoveItem[];
    disabledReason?: string;
    busy?: boolean;
    readRefusal?: (id: string) => string | null;
}>): SelectionListStep {
    const grouped = new Map<string | undefined, FolderMoveItem[]>();
    for (const item of params.items) {
        const group = grouped.get(item.category);
        if (group) group.push(item);
        else grouped.set(item.category, [item]);
    }
    return {
        id: 'root',
        title: params.title,
        inputPlaceholder: t('sessionsList.moveSheetSearchPlaceholder'),
        emptyStateLabel: params.disabledReason ?? t('sessionsList.moveSheetEmpty'),
        sections: [...grouped].map(([title, choices], index) => ({
            kind: 'static', id: `folders:${index}`, ...(title ? { title } : {}),
            options: choices.map(item => {
                const refusal = item.checked ? null : params.readRefusal?.(item.id);
                return buildSessionFolderSelectionListOption({
                    id: item.id, label: item.title,
                    disabled: Boolean(params.busy || params.disabledReason || refusal || item.disabled || item.checked),
                    ...(refusal ? { subtitle: refusal } : {}),
                    ...(item.checked ? { rightAccessory: t('sessionsList.moveSheetDisabledCurrent') } : {}),
                    ...(item.icon ? { icon: item.icon } : {}),
                }, item.depth);
            }),
        })),
    };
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
            chrome: { kind: 'card', title: t('sessionsList.moveSheetTitle', { item: params.sourceLabel }) },
            closeOnBackdrop: true,
            onRequestClose: () => settle(undefined),
            props: { ...params, onChange: settle, onCancel: () => settle(undefined) },
        });
    });
}
