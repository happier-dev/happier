import * as React from 'react';

import type { AgentInputExtraActionChip } from '../agentInputContracts';
import type { AgentInputResolvedControlLines } from './agentInputControlTypes';
import type { resolveSessionModeChipPresentation, SessionModeChipPresentation } from './resolveSessionModeChipPresentation';
import { buildCoreAgentInputControlNodes } from './buildCoreAgentInputControlNodes';
import type { AgentInputFolderChipState } from '../definitions/AgentInputFolderChip';
import { resolveRenderedAgentInputControls } from './resolveRenderedAgentInputControls';
import { resolveRenderedExtraActionChipNodes } from './resolveRenderedExtraActionChipNodes';
import type { ShakeInstance } from '@/components/ui/feedback/Shaker';
import type { View } from 'react-native';
import type { IconName } from '@/components/ui/icons/Icon';
import type { AgentInputChoiceMark } from '@/components/sessions/agentInput/components/AgentInputContentPopover';

type ChipStyle = (pressed: boolean) => any;

type SessionModeChipControlLike = Pick<Parameters<typeof resolveSessionModeChipPresentation>[0], 'label' | 'selectedId'>;

export function useRenderedAgentInputControlRows(params: Readonly<{
    readOnly?: boolean;
    resolvedControls: AgentInputResolvedControlLines;
    chips: ReadonlyArray<AgentInputExtraActionChip> | undefined;
    overlayAnchorRef: React.RefObject<View | null>;
    onToggleExtraChipCollapsedPopover: (chipKey: string) => void;
    themeTint: string;
    showChipLabels: boolean;
    permissionIconOnly?: boolean;
    machineIconOnly?: boolean;
    showAutoHideChipLabels: boolean;
    chipStyle: ChipStyle;
    chipStyleAutoHide: ChipStyle;
    textStyle: any;
    countTextStyle: any;
    actionButtonStyle: any;
    actionButtonPressedStyle: any;
    showPermissionChip: boolean;
    permissionChipAnchorRef: React.RefObject<View | null>;
    permissionChipLabel: string | null;
    permissionChipChosen?: boolean;
    permissionChipAccessibilityLabel?: string | null;
    onPermissionPress: () => void;
    hasActionMenuPopoverSections: boolean;
    actionMenuAnchorRef: React.RefObject<View | null>;
    onActionMenuPress: () => void;
    actionMenuOpen: boolean;
    actionChipOpenStyle: any;
    sessionModeChipControl: SessionModeChipControlLike | null;
    shouldRenderSessionModeChip: boolean;
    sessionModeChipAnchorRef: React.RefObject<View | null>;
    sessionModeChipPresentation: SessionModeChipPresentation | null;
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
    hasAgentSelection: boolean;
    agentChipAnchorRef: React.RefObject<View | null>;
    agentId: string;
    agentIdentityIcon?: React.ReactNode;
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
    resumeSessionId?: string | null;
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
}>): Readonly<{
    controlNodes: ReadonlyArray<React.ReactNode>;
    headerControls: ReadonlyArray<React.ReactNode>;
    stopControls: ReadonlyArray<React.ReactNode>;
    hasPermissionControl: boolean;
    secondaryLeadingControls: ReadonlyArray<React.ReactNode>;
    secondaryTrailingControls: ReadonlyArray<React.ReactNode>;
    extraChipAnchorRefsByKey: Readonly<Record<string, React.RefObject<View | null>>>;
}> {
    return React.useMemo(() => {
        const placementIds = [...params.resolvedControls.header, ...params.resolvedControls.primary, ...params.resolvedControls.secondary];
        const extraControlNodesById = resolveRenderedExtraActionChipNodes({
            placementIds,
            chips: params.chips,
            renderContext: {
                chipStyle: params.chipStyle,
                showLabel: params.showChipLabels,
                iconColor: params.themeTint,
                textStyle: params.textStyle,
                countTextStyle: params.countTextStyle,
                chipAnchorRef: React.createRef<View | null>(),
                popoverAnchorRef: params.overlayAnchorRef,
                toggleCollapsedPopover: params.onToggleExtraChipCollapsedPopover,
            },
            autoHideRenderContext: {
                chipStyle: params.chipStyleAutoHide,
                showLabel: params.showAutoHideChipLabels,
                iconColor: params.themeTint,
                textStyle: params.textStyle,
                countTextStyle: params.countTextStyle,
                chipAnchorRef: React.createRef<View | null>(),
                popoverAnchorRef: params.overlayAnchorRef,
                toggleCollapsedPopover: params.onToggleExtraChipCollapsedPopover,
            },
        });

        const coreControlNodesById = buildCoreAgentInputControlNodes({
            placementIds,
            secondaryPlacementIds: params.resolvedControls.secondary,
            readOnly: params.readOnly,
            showPermissionChip: params.showPermissionChip,
            permissionChipAnchorRef: params.permissionChipAnchorRef,
            permissionChipLabel: params.permissionChipLabel,
            permissionChipChosen: params.permissionChipChosen,
            permissionChipAccessibilityLabel: params.permissionChipAccessibilityLabel,
            onPermissionPress: params.onPermissionPress,
            hasActionMenuPopoverSections: params.hasActionMenuPopoverSections,
            actionMenuAnchorRef: params.actionMenuAnchorRef,
            onActionMenuPress: params.onActionMenuPress,
            actionMenuOpen: params.actionMenuOpen,
            actionChipOpenStyle: params.actionChipOpenStyle,
            sessionModeChipControl: params.sessionModeChipControl,
            shouldRenderSessionModeChip: params.shouldRenderSessionModeChip,
            sessionModeChipAnchorRef: params.sessionModeChipAnchorRef,
            sessionModeChipPresentation: params.sessionModeChipPresentation,
            sessionModeAccessibilityLabel: params.sessionModeChipPresentation?.label ?? params.sessionModeChipControl?.label ?? '',
            onModePress: params.onModePress,
            hasProfile: params.hasProfile,
            profileChipAnchorRef: params.profileChipAnchorRef,
            profileIcon: params.profileIcon,
            profileIconColor: params.profileIconColor,
            profileAccessibilityLabel: params.profileAccessibilityLabel,
            profileLabel: params.profileLabel,
            onProfilePress: params.onProfilePress,
            hasEnvVars: params.hasEnvVars,
            envVarsChipAnchorRef: params.envVarsChipAnchorRef,
            envVarsCount: params.envVarsCount,
            onEnvVarsPress: params.onEnvVarsPress,
            hasAgentSelection: params.hasAgentSelection,
            agentChipAnchorRef: params.agentChipAnchorRef,
            agentId: params.agentId,
            agentIdentityIcon: params.agentIdentityIcon,
            agentLabel: params.agentLabel,
            engineLabel: params.engineLabel,
            onAgentPress: params.onAgentPress,
            machineChipAnchorRef: params.machineChipAnchorRef,
            onMachinePress: params.onMachinePress,
            machineName: params.machineName,
            pathChipAnchorRef: params.pathChipAnchorRef,
            onPathPress: params.onPathPress,
            folderChipState: params.folderChipState,
            onRemoveFolder: params.onRemoveFolder,
            resumeChipAnchorRef: params.resumeChipAnchorRef,
            onResumePress: params.onResumePress,
            blurInput: params.blurInput,
            resumeSessionId: params.resumeSessionId,
            resumeIsChecking: params.resumeIsChecking,
            onAbort: params.onAbort,
            showAbortButton: params.showAbortButton,
            isAborting: params.isAborting,
            shakerRef: params.shakerRef,
            onAbortPress: params.onAbortPress,
            sessionId: params.sessionId,
            onFileViewerPress: params.onFileViewerPress,
            sourceControlCompact: params.sourceControlCompact,
            sourceControlWrapperStyle: params.sourceControlWrapperStyle,
            tint: params.themeTint,
            showChipLabels: params.showChipLabels,
            permissionIconOnly: params.permissionIconOnly,
            machineIconOnly: params.machineIconOnly,
            chipStyle: params.chipStyle,
            textStyle: params.textStyle,
            countTextStyle: params.countTextStyle,
            actionButtonStyle: params.actionButtonStyle,
            actionButtonPressedStyle: params.actionButtonPressedStyle,
        });

        const renderedControls = resolveRenderedAgentInputControls({
            resolvedControls: params.resolvedControls,
            coreControlNodesById,
            extraControlNodesById: extraControlNodesById.extraControlNodesById,
        });

        return {
            controlNodes: renderedControls.chips,
            stopControls: renderedControls.stopControls,
            headerControls: renderedControls.headerControls,
            hasPermissionControl: renderedControls.hasPermissionControl,
            secondaryLeadingControls: renderedControls.secondaryLeadingControls,
            secondaryTrailingControls: renderedControls.secondaryTrailingControls,
            extraChipAnchorRefsByKey: extraControlNodesById.extraChipAnchorRefsByKey,
        };
    }, [
        params.readOnly,
        params.resolvedControls,
        params.actionButtonPressedStyle,
        params.actionButtonStyle,
        params.actionMenuAnchorRef,
        params.agentChipAnchorRef,
        params.agentId,
        params.agentIdentityIcon,
        params.agentLabel,
        params.engineLabel,
        params.chipStyle,
        params.chipStyleAutoHide,
        params.chips,
        params.countTextStyle,
        params.folderChipState,
        params.onRemoveFolder,
        params.envVarsChipAnchorRef,
        params.envVarsCount,
        params.hasActionMenuPopoverSections,
        params.hasAgentSelection,
        params.hasEnvVars,
        params.hasProfile,
        params.isAborting,
        params.machineChipAnchorRef,
        params.machineName,
        params.pathChipAnchorRef,
        params.onAbort,
        params.onAbortPress,
        params.onActionMenuPress,
        params.actionMenuOpen,
        params.actionChipOpenStyle,
        params.onAgentPress,
        params.onEnvVarsPress,
        params.onFileViewerPress,
        params.onMachinePress,
        params.onModePress,
        params.onPathPress,
        params.onPermissionPress,
        params.onProfilePress,
        params.onResumePress,
        params.onToggleExtraChipCollapsedPopover,
        params.overlayAnchorRef,
        params.permissionChipAnchorRef,
        params.permissionChipLabel,
        params.permissionChipChosen,
        params.permissionChipAccessibilityLabel,
        params.profileChipAnchorRef,
        params.profileIcon,
        params.profileIconColor,
        params.profileAccessibilityLabel,
        params.profileLabel,
        params.resumeIsChecking,
        params.resumeChipAnchorRef,
        params.resumeSessionId,
        params.sessionId,
        params.sessionModeChipAnchorRef,
        params.sessionModeChipControl,
        params.sessionModeChipPresentation,
        params.shakerRef,
        params.shouldRenderSessionModeChip,
        params.showAbortButton,
        params.showAutoHideChipLabels,
        params.showChipLabels,
        params.permissionIconOnly,
        params.machineIconOnly,
        params.showPermissionChip,
        params.sourceControlCompact,
        params.sourceControlWrapperStyle,
        params.textStyle,
        params.themeTint,
        params.blurInput,
    ]);
}
