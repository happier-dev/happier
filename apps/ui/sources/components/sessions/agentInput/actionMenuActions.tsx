import type { AgentInputFolderChipState } from './definitions/AgentInputFolderChip';
import * as React from 'react';
import type { ActionListItem } from '@/components/ui/lists/ActionListSection';
import { AGENT_INPUT_CONTROL_MENU_GROUPS, type AgentInputControlMenuGroup, type AgentInputResolvedControlLines } from './controls/agentInputControlTypes';
import { buildCoreCollapsedControlActions } from './controls/buildCoreCollapsedControlActions';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import type { AgentInputChoiceMark } from '@/components/sessions/agentInput/components/AgentInputContentPopover';

/** A + menu row; `opensPicker`: activating it opens a picker beside the menu (a submenu) instead of acting. */
export type AgentInputActionMenuRow = ActionListItem & Readonly<{ opensPicker?: boolean; openOnHover?: false }>;

/** Each row carries its control's declared + menu group; the menu draws a hairline between groups. */
export type AgentInputActionMenuAction = AgentInputActionMenuRow & Readonly<{ section: AgentInputControlMenuGroup }>;

export function buildAgentInputActionMenuActions(opts: {
    resolvedControls: AgentInputResolvedControlLines;
    tint: string;
    agentId: string;
    agentIdentityIcon?: React.ReactNode;
    profileLabel: string | null;
    profileIcon: IconName | AgentInputChoiceMark;
    envVarsCount?: number;
    agentLabel?: string | null;
    engineLabel?: string | null;
    machineName?: string | null;
    currentPath?: string | null;
    folderChipState?: AgentInputFolderChipState;
    onRemoveFolder?: () => void;
    resumeSessionId?: string | null;
    sessionId?: string;
    onProfileClick?: () => void;
    onEnvVarsClick?: () => void;
    onAgentClick?: () => void;
    permissionLabel?: string | null;
    onPermissionClick?: () => void;
    sessionModeLabel?: string | null;
    onSessionModeClick?: () => void;
    onMachineClick?: () => void;
    onPathClick?: () => void;
    onResumeClick?: () => void;
    onFileViewerPress?: () => void;
    /** Controls whose row opens a picker beside the menu (decided by the + menu's row handlers). */
    pickerControlIds?: ReadonlySet<string>;
    extraControlActions?: Readonly<Record<string, AgentInputActionMenuRow | ReadonlyArray<AgentInputActionMenuRow>>>;
    dismiss: () => void;
    blurInput: () => void;
}): AgentInputActionMenuAction[] {
    const controlActionsById: Partial<Record<string, ReadonlyArray<AgentInputActionMenuRow>>> = {
        ...buildCoreCollapsedControlActions({ ...opts, placementIds: opts.resolvedControls.collapsed }),
    };
    for (const [controlId, actionOrActions] of Object.entries(opts.extraControlActions ?? {})) {
        controlActionsById[controlId] = 'id' in actionOrActions ? [actionOrActions] : actionOrActions;
    }

    const overflow = opts.resolvedControls.collapsed;
    const descriptorsById = new Map(opts.resolvedControls.controls.map((control) => [control.id, control]));
    const groupOf = (id: string): AgentInputControlMenuGroup => descriptorsById.get(id)?.menu?.group ?? 'controls';
    const orderedIds = AGENT_INPUT_CONTROL_MENU_GROUPS.flatMap(group => overflow.filter(id => groupOf(id) === group));
    return orderedIds.flatMap((id) => {
        const [rowAction, ...supplementaryActions] = controlActionsById[id] ?? [];
        // The control's own row opens its picker beside the menu when its handler does (not a removal row).
        const controlAction = rowAction && opts.pickerControlIds?.has(id) && !rowAction.disabled
            ? { ...rowAction, opensPicker: true }
            : rowAction;
        const actions = controlAction ? [controlAction, ...supplementaryActions] : [];
        const descriptor = descriptorsById.get(id);
        const section = groupOf(id);
        if (!descriptor || !controlAction) return actions.map(action => ({ ...action, section }));
        // Variant B (owner 2026-12-12): one line per row, its current value right-aligned and muted; no second line.
        const { subtitle: authoredFact, ...row } = controlAction;
        const value = controlAction.value ?? [valueBesideName(controlAction.label, descriptor.title), authoredFact]
            .filter((fact, index, facts) => fact && facts.indexOf(fact) === index)
            .join(' · ');
        return [{
            ...row,
            label: descriptor.title,
            ...(value ? { value } : {}),
            icon: controlAction.icon ?? (descriptor.icon ? <Icon name={descriptor.icon} size={16} color={opts.tint} /> : null),
            right: controlAction.right ?? (descriptor.menu?.disclosure && controlAction.onPress && !controlAction.disabled
                ? <Icon name="caret-right" size={16} color={opts.tint} /> : null),
        }, ...supplementaryActions].map(action => ({ ...action, section }));
    });
}

const words = (text: string) => text.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * The row is named by its control; the chip's own label is shown as its value only when it adds one.
 * A label that merely restates the name ("To" under "Send to", "Link file" under "Linked files") is
 * dropped, and a label that starts with the name keeps only what follows it ("Runs through ChatGPT"
 * under "Runs through" reads "ChatGPT").
 */
function valueBesideName(label: string | undefined, name: string): string | undefined {
    if (!label) return undefined;
    const nameWords = words(name);
    const labelWords = words(label);
    if (labelWords.every((word) => nameWords.some((nameWord) => nameWord.startsWith(word) || word.startsWith(nameWord)))) return undefined;
    if (label.toLocaleLowerCase().startsWith(name.toLocaleLowerCase())) {
        const rest = label.slice(name.length).replace(/^[\s·:–—-]+/u, '');
        return rest || undefined;
    }
    return label;
}
