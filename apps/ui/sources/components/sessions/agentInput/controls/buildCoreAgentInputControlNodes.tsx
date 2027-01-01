import * as React from 'react';
import type { View } from 'react-native';

import type { AgentInputControlId } from './agentInputControlTypes';
import type { resolveSessionModeChipPresentation, SessionModeChipPresentation } from './resolveSessionModeChipPresentation';
import { createAgentSelectionActionChip } from '../definitions/createAgentSelectionActionChip';
import { createAbortActionButton } from '../definitions/createAbortActionButton';
import { createEnvVarsActionChip } from '../definitions/createEnvVarsActionChip';
import { createMachineActionChip } from '../definitions/createMachineActionChip';
import { createActionMenuTriggerChip } from '../definitions/createActionMenuTriggerChip';
import { AgentInputFolderChip, type AgentInputFolderChipState } from '../definitions/AgentInputFolderChip';
import { createPermissionActionChip } from '../definitions/createPermissionActionChip';
import { createProfileActionChip } from '../definitions/createProfileActionChip';
import { createResumeActionChip } from '../definitions/createResumeActionChip';
import { createSessionModeActionChip } from '../definitions/createSessionModeActionChip';
import type { ShakeInstance } from '@/components/ui/feedback/Shaker';
import type { IconName } from '@/components/ui/icons/Icon';
import type { AgentInputChoiceMark } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import type { AgentInputChosenForStart } from '../definitions/agentInputChipInk';

type ChipStyle = (pressed: boolean) => any;

type SessionModeChipControlLike = Pick<Parameters<typeof resolveSessionModeChipPresentation>[0], 'label' | 'selectedId'>;

export function buildCoreAgentInputControlNodes(params: Readonly<{
    placementIds: readonly string[];
    secondaryPlacementIds: readonly string[];
    readOnly?: boolean;
    showPermissionChip: boolean;
    permissionChipAnchorRef: React.RefObject<View | null>;
    permissionChipLabel: string | null;
    /** What stands in ink because the person chose it. */
    chosen?: Partial<AgentInputChosenForStart> & Readonly<{ mode?: boolean }>;
    permissionChipAccessibilityLabel?: string | null;
    onPermissionPress: () => void;
    hasActionMenuPopoverSections: boolean;
    actionMenuAnchorRef: React.RefObject<View | null>;
    onActionMenuPress: () => void;
    actionMenuOpen: boolean;
    actionChipOpenStyle: any;
    sessionModeChipControl: SessionModeChipControlLike | null | undefined;
    shouldRenderSessionModeChip: boolean;
    sessionModeChipAnchorRef: React.RefObject<View | null>;
    sessionModeChipPresentation: SessionModeChipPresentation | null | undefined;
    sessionModeAccessibilityLabel: string;
    onModePress: () => void;
    hasProfile: boolean;
    profileChipAnchorRef: React.RefObject<View | null>;
    profileIcon: IconName | AgentInputChoiceMark;
    profileIconColor?: string;
    profileAccessibilityLabel?: string;
    profileLabel: string | null;
    onProfilePress: () => void;
    hasEnvVars: boolean;
    envVarsChipAnchorRef: React.RefObject<View | null>;
    envVarsCount?: number;
    onEnvVarsPress: () => void;
    agentId: string;
    agentIdentityIcon?: React.ReactNode;
    hasAgentSelection: boolean;
    agentChipAnchorRef: React.RefObject<View | null>;
    agentLabel: string;
    engineLabel: string;
    onAgentPress: () => void;
    machineChipAnchorRef: React.RefObject<View | null>;
    onMachinePress?: () => void;
    machineName?: string | null;
    pathChipAnchorRef: React.RefObject<View | null>;
    onPathPress?: () => void;
    folderChipState: AgentInputFolderChipState;
    onRemoveFolder?: () => void;
    resumeChipAnchorRef: React.RefObject<View | null>;
    onResumePress?: () => void;
    blurInput: () => void;
    resumeSessionId: string | null | undefined;
    resumeIsChecking?: boolean;
    onAbort?: () => void;
    showAbortButton?: boolean;
    isAborting: boolean;
    shakerRef: React.RefObject<ShakeInstance | null>;
    onAbortPress: () => void;
    sessionId?: string;
    onFileViewerPress?: () => void;
    sourceControlCompact: boolean;
    sourceControlWrapperStyle: any;
    tint: string;
    showChipLabels: boolean;
    permissionIconOnly?: boolean;
    machineIconOnly?: boolean;
    chipStyle: ChipStyle;
    textStyle: any;
    countTextStyle: any;
    actionButtonStyle: any;
    actionButtonPressedStyle: any;
}>): Partial<Record<AgentInputControlId, ReadonlyArray<React.ReactNode>>> {
    const pinnedIds = new Set(params.placementIds);
    const permissionChip = pinnedIds.has('permission') && params.showPermissionChip ? createPermissionActionChip({
        anchorRef: params.permissionChipAnchorRef,
        tint: params.tint,
        showLabel: params.showChipLabels && !params.permissionIconOnly,
        label: params.permissionChipLabel,
        chosen: params.chosen?.permission,
        accessibilityLabel: params.permissionChipAccessibilityLabel,
        chipStyle: params.chipStyle,
        textStyle: params.textStyle,
        onPress: params.onPermissionPress,
    }) : null;

    const actionMenuChip = params.hasActionMenuPopoverSections ? createActionMenuTriggerChip({
        anchorRef: params.actionMenuAnchorRef,
        tint: params.tint,
        chipStyle: params.chipStyle,
        open: params.actionMenuOpen,
        openStyle: params.actionChipOpenStyle,
        onPress: params.onActionMenuPress,
    }) : null;

    const modeChip = (pinnedIds.has('mode') && params.sessionModeChipControl && params.shouldRenderSessionModeChip) ? createSessionModeActionChip({
        anchorRef: params.sessionModeChipAnchorRef,
        tint: params.tint,
        showLabel: params.showChipLabels,
        label: params.sessionModeChipPresentation?.label ?? params.sessionModeChipControl.label,
        chosen: params.chosen?.mode,
        labelTestID: `agent-input-session-mode-chip-label:${params.sessionModeChipControl.selectedId}`,
        accessibilityLabel: params.sessionModeAccessibilityLabel,
        chipStyle: params.chipStyle,
        textStyle: params.textStyle,
        iconName: params.sessionModeChipPresentation?.iconName,
        onPress: params.onModePress,
    }) : null;

    const profileChip = pinnedIds.has('profile') && params.hasProfile ? createProfileActionChip({
        anchorRef: params.profileChipAnchorRef,
        profileIcon: params.profileIcon,
        profileIconColor: params.profileIconColor,
        accessibilityLabel: params.profileAccessibilityLabel,
        profileLabel: params.profileLabel,
        chosen: params.chosen?.startAs,
        tint: params.tint,
        showLabel: params.showChipLabels,
        chipStyle: params.chipStyle,
        textStyle: params.textStyle,
        onPress: params.onProfilePress,
    }) : null;

    const envVarsChip = pinnedIds.has('env') && params.hasEnvVars ? createEnvVarsActionChip({
        anchorRef: params.envVarsChipAnchorRef,
        tint: params.tint,
        showLabel: params.showChipLabels,
        count: params.envVarsCount,
        chipStyle: params.chipStyle,
        textStyle: params.textStyle,
        countTextStyle: params.countTextStyle,
        onPress: params.onEnvVarsPress,
    }) : null;

    const agentChip = pinnedIds.has('engine') && params.hasAgentSelection ? createAgentSelectionActionChip({
        readOnly: params.readOnly,
        anchorRef: params.agentChipAnchorRef,
        agentId: params.agentId,
        agentIdentityIcon: params.agentIdentityIcon,
        tint: params.tint,
        showLabel: params.showChipLabels,
        label: params.engineLabel,
        chosen: params.chosen?.agent,
        chipStyle: params.chipStyle,
        textStyle: params.textStyle,
        onPress: params.onAgentPress,
    }) : null;

    const machineChip = pinnedIds.has('machine') && params.onMachinePress ? createMachineActionChip({
        anchorRef: params.machineChipAnchorRef,
        machineName: params.machineName,
        chosen: params.chosen?.machine,
        tint: params.tint,
        showLabel: params.showChipLabels && !params.machineIconOnly,
        chipStyle: params.chipStyle,
        textStyle: params.textStyle,
        onPress: params.onMachinePress,
    }) : null;

    const pathChip = pinnedIds.has('path') && params.onPathPress ? (
        <AgentInputFolderChip
            key="path"
            anchorRef={params.pathChipAnchorRef}
            state={params.folderChipState}
            tint={params.tint}
            chipStyle={params.chipStyle}
            textStyle={params.textStyle}
            onPress={params.onPathPress}
            onRemove={params.onRemoveFolder}
            layout={params.secondaryPlacementIds.includes('path') ? 'wrap' : 'shrink'}
        />
    ) : null;

    const resumeChip = pinnedIds.has('resume') ? createResumeActionChip({
        anchorRef: params.resumeChipAnchorRef,
        onPress: params.onResumePress,
        blurInput: params.blurInput,
        showLabel: params.showChipLabels,
        resumeSessionId: params.resumeSessionId,
        resumeIsChecking: params.resumeIsChecking,
        tint: params.tint,
        chipStyle: params.secondaryPlacementIds.includes('resume')
            ? (pressed) => [params.chipStyle(pressed), { flexShrink: 0, maxWidth: '100%' }]
            : params.chipStyle,
        textStyle: params.textStyle,
    }) : null;

    const abortButton = params.onAbort && params.showAbortButton ? createAbortActionButton({
        shakerRef: params.shakerRef,
        isAborting: params.isAborting,
        tint: params.tint,
        buttonStyle: params.actionButtonStyle,
        buttonPressedStyle: params.actionButtonPressedStyle,
        onPress: params.onAbortPress,
    }) : null;

    // Git ± moved to the session instrument strip (F-UI-12); no composer-row chip.
    return {
        permission: permissionChip ? [permissionChip] : [],
        actionMenu: actionMenuChip ? [actionMenuChip] : [],
        engine: agentChip ? [agentChip] : [],
        mode: modeChip ? [modeChip] : [],
        profile: profileChip ? [profileChip] : [],
        env: envVarsChip ? [envVarsChip] : [],
        stop: abortButton ? [abortButton] : [],
        files: [],
        machine: machineChip ? [machineChip] : [],
        path: pathChip ? [pathChip] : [],
        resume: resumeChip ? [resumeChip] : [],
    };
}
