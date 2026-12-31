import { formatAgentLikeIdForDisplay } from '@/agents/catalog/formatAgentLikeIdForDisplay';
import { formatProjectFolderChipLabel, type AgentInputFolderChipState } from '../definitions/AgentInputFolderChip';
import * as React from 'react';

import { getAgentCore } from '@/agents/catalog/catalog';
import { AgentGlyphSlotMark } from '@/agents/registry/AgentIcon';
import { AGENT_INPUT_MENU_ICON_SIZE_PX } from '../definitions/agentInputChipIconMetrics';
import type { ActionListItem } from '@/components/ui/lists/ActionListSection';
import { hapticsLight } from '@/components/ui/theme/haptics';
import { t } from '@/text';

import type { AgentInputControlId } from './agentInputControlTypes';
import { resolveSessionModeChipPresentation } from './resolveSessionModeChipPresentation';
import { formatResumeChipLabel, RESUME_CHIP_ICON_NAME, RESUME_CHIP_ICON_SIZE } from '../layout/ResumeChip';
import { Icon, type IconName, ICON_SIZE } from '@/components/ui/icons/Icon';
import type { AgentInputChoiceMark } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { resolveAgentInputFolderChipState } from '../definitions/AgentInputFolderChip';

/**
 * An externally installed Agent has no bundled display-name key; its own id is
 * the honest label rather than a borrowed one.
 */
function resolveAgentDisplayLabel<T extends string | null | undefined>(agentId: T): string | T {
    const core = getAgentCore(agentId ?? '');
    return core ? formatAgentLikeIdForDisplay(core.id) : agentId;
}

export function buildCoreCollapsedControlActions(opts: Readonly<{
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
    placementIds: readonly string[];
    dismiss: () => void;
    blurInput: () => void;
}>): Partial<Record<AgentInputControlId, ReadonlyArray<ActionListItem>>> {
    const controlActionsById: Partial<Record<AgentInputControlId, ReadonlyArray<ActionListItem>>> = {};
    const overflowIds = new Set(opts.placementIds);

    if (overflowIds.has('permission') && opts.onPermissionClick) {
        controlActionsById.permission = [{
            id: 'permission',
            label: opts.permissionLabel ?? t('newSession.wizardSection.permission'),
            icon: <Icon name="shield-check" size={16} color={opts.tint} />,
            onPress: () => {
                hapticsLight();
                opts.dismiss();
                opts.onPermissionClick?.();
            },
        }];
    }

    if (overflowIds.has('profile') && opts.onProfileClick) {
        controlActionsById.profile = [{
            id: 'profile',
            label: opts.profileLabel ?? t('profiles.noProfile'),
            icon: typeof opts.profileIcon === 'function' ? opts.profileIcon(16) : <Icon name={opts.profileIcon} size={16} color={opts.tint} />,
            onPress: () => {
                hapticsLight();
                opts.dismiss();
                opts.onProfileClick?.();
            },
        }];
    }

    if (overflowIds.has('env') && opts.onEnvVarsClick) {
        controlActionsById.env = [{
            id: 'env-vars',
            label:
                opts.envVarsCount === undefined
                    ? t('agentInput.envVars.title')
                    : t('agentInput.envVars.titleWithCount', { count: opts.envVarsCount }),
            icon: <Icon name="list" size={16} color={opts.tint} />,
            onPress: () => {
                hapticsLight();
                opts.dismiss();
                opts.onEnvVarsClick?.();
            },
        }];
    }

    if (overflowIds.has('engine')) {
        const resolvedEngineLabel = opts.engineLabel
            ?? opts.agentLabel
            ?? resolveAgentDisplayLabel(opts.agentId);
        controlActionsById.engine = resolvedEngineLabel ? [{
            id: 'agent',
            label: resolvedEngineLabel,
            icon: opts.agentIdentityIcon ?? (
                <AgentGlyphSlotMark
                    agentId={opts.agentId}
                    slotPx={AGENT_INPUT_MENU_ICON_SIZE_PX}
                    color={opts.tint}
                    testID="agent-input-agent-action-logo"
                />
            ),
            ...(opts.onAgentClick ? {
                onPress: () => {
                    hapticsLight();
                    opts.dismiss();
                    opts.onAgentClick?.();
                },
            } : { disabled: true }),
        }] : [];
    }

    if (overflowIds.has('mode') && opts.sessionModeLabel && opts.onSessionModeClick) {
        const sessionModePresentation = resolveSessionModeChipPresentation({
            options: [],
            selectedId: opts.sessionModeLabel,
            label: opts.sessionModeLabel,
        });
        controlActionsById.mode = [{
            id: 'mode',
            label: opts.sessionModeLabel,
            icon: <Icon name={sessionModePresentation.iconName} size={ICON_SIZE.sm} color={opts.tint} />,
            onPress: () => {
                hapticsLight();
                opts.dismiss();
                opts.onSessionModeClick?.();
            },
        }];
    }

    if (overflowIds.has('machine') && opts.onMachineClick) {
        const machineLabel = opts.machineName === null
            ? t('agentInput.runOn')
            : (typeof opts.machineName === 'string' && opts.machineName.length > 0
                ? opts.machineName
                : t('newSession.selectMachineTitle'));
        controlActionsById.machine = [{
            id: 'machine',
            label: machineLabel,
            ...(opts.machineName ? { value: opts.machineName } : {}),
            icon: <Icon name="desktop" size={16} color={opts.tint} />,
            onPress: () => {
                hapticsLight();
                opts.dismiss();
                opts.onMachineClick?.();
            },
        }];
    }

    if (overflowIds.has('path') && opts.onPathClick) {
        // The menu entry mirrors the folder chip (one state owner), and offers removal as its own row.
        const folderState = resolveAgentInputFolderChipState(opts.currentPath, opts.folderChipState);
        const labelState = folderState.kind === 'machine_unavailable' ? folderState.label : folderState;
        const pathLabel = labelState.kind === 'environment'
            ? labelState.id ? `${t('newSession.cloudWhere.environment')} · ${labelState.id}` : t('newSession.cloudWhere.environment')
            : labelState.kind === 'code' ? labelState.repository
            : labelState.kind === 'folder'
            ? labelState.path
            : labelState.kind === 'none' || labelState.kind === 'failed'
                ? t('newSession.folder.addFolder')
                : labelState.kind === 'launch_preparable'
                    ? t('newSession.folder.workspaceOnStart')
                    : labelState.kind === 'machine_required'
                            ? t('newSession.folder.chooseMachineFirst')
                            : labelState.kind === 'project_folder'
                                ? formatProjectFolderChipLabel(labelState)
                                : labelState.lastKnownPath ?? t('newSession.folder.a11y.loading');
        const pathActions: ActionListItem[] = [{
            id: 'path',
            label: pathLabel,
            ...(folderState.kind === 'failed' ? { subtitle: folderState.reason } : {}),
            icon: <Icon name={labelState.kind === 'environment' ? 'cloud' : labelState.kind === 'code' ? 'git-branch' : labelState.kind === 'none' || labelState.kind === 'failed' ? 'folder-plus' : 'folder'} size={16} color={opts.tint} />,
            disabled: folderState.kind === 'machine_unavailable' || folderState.kind === 'machine_required',
            onPress: () => {
                hapticsLight();
                opts.dismiss();
                opts.onPathClick?.();
            },
        }];
        if (folderState.kind === 'folder' && opts.onRemoveFolder) {
            const onRemoveFolder = opts.onRemoveFolder;
            pathActions.push({
                id: 'path-remove',
                label: t('newSession.folder.removeFolder'),
                icon: <Icon name="x" size={16} color={opts.tint} />,
                onPress: () => {
                    hapticsLight();
                    opts.dismiss();
                    onRemoveFolder();
                },
            });
        }
        controlActionsById.path = pathActions;
    }

    if (overflowIds.has('resume') && opts.onResumeClick) {
        const resumeChipTitle = t('newSession.resume.title');
        controlActionsById.resume = [{
            id: 'resume',
            label: formatResumeChipLabel({
                resumeSessionId: opts.resumeSessionId,
                labelTitle: resumeChipTitle,
                labelOptional: resumeChipTitle,
            }),
            icon: <Icon name={RESUME_CHIP_ICON_NAME} size={RESUME_CHIP_ICON_SIZE} color={opts.tint} />,
            onPress: () => {
                hapticsLight();
                opts.dismiss();
                opts.blurInput();
                opts.onResumeClick?.();
            },
        }];
    }

    if (overflowIds.has('files') && opts.sessionId && opts.onFileViewerPress) {
        controlActionsById.files = [{
            id: 'files',
            label: t('agentInput.actionMenu.files'),
            icon: <Icon name="files" size={16} color={opts.tint} />,
            onPress: () => {
                hapticsLight();
                opts.dismiss();
                opts.onFileViewerPress?.();
            },
        }];
    }

    return controlActionsById;
}
