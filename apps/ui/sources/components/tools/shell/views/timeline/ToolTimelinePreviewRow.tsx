import * as React from 'react';
import { isAgentTeamSpawnToolCall, useTeamToolForPresentation } from '@/components/tools/shell/presentation/teamToolPresentation';
import { useUnistyles } from 'react-native-unistyles';

import type { ToolCallMessage } from "@happier-dev/session-core/messages";
import type { Metadata } from '@happier-dev/session-core/state';
import { useHistoricalTranscriptAgentId } from '@/components/sessions/transcript/attribution/SessionTranscriptAgentAttributionContext';

import { buildToolHeaderModel } from '@/components/tools/shell/presentation/buildToolHeaderModel';
import { useContributedActionCallTitle } from '@/components/tools/renderers/system/contributedActionCallTitle';
import { resolveToolStatusIndicatorKind } from '@/components/tools/shell/presentation/resolveToolStatusIndicatorKind';
import { deriveToolTimelineDensity } from '@/components/tools/normalization/policy/deriveToolTimelineDensity';
import { useToolCollapsedDetailSettings } from '../toolViewDisplaySettings';
import { resolveToolTimelineHeaderText, ToolTimelineRowHeader } from '@/components/tools/shell/views/timeline/ToolTimelineRowHeader';
import { resolveToolViewDetailLevel } from '@/components/tools/normalization/policy/resolveToolViewDetailLevel';
import {
    resolveToolViewDetailLevelDefaultForChromeMode,
    type ToolViewDetailLevelSetting,
} from '@/components/tools/normalization/policy/resolveToolViewDetailDefaultsForChromeMode';
import { resolveToolErrorSummary } from '@/components/tools/shell/presentation/resolveToolErrorSummary';
import { resolveStoppedToolCallLabel, ToolOutcomeStatus } from '@/components/tools/shell/presentation/ToolOutcomeStatus';
import { resolveToolActionFailure } from '@/components/tools/shell/presentation/resolveToolActionFailure';
import { t } from '@/text';
import { isToolCallOnOfflineMachine } from '@/components/tools/shell/permissions/resolveInactiveSessionToolCallFailure';
import { resolveToolPermissionTerminalErrorMessage } from '@/components/tools/shell/permissions/resolveToolPermissionTerminalErrorMessage';
import { formatToolApprovalDecisionLabel, formatToolPermissionDecisionLabel } from '@/components/approvals/approvalStatusLabel';
import { useOptionalSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { readTranscriptProjectCommandCall } from '@/components/sessions/transcript/references/transcriptProjectCommandReference';
import { ProjectCommandToolTimelineRowHeader } from './ProjectCommandToolTimelineRowHeader';

export const ToolTimelinePreviewRow = React.memo(function ToolTimelinePreviewRow(props: {
    toolMessage: ToolCallMessage;
    metadata: Metadata | null;
    onPress?: (() => void) | null;
    /** Keeps the second text (the command, the path) where the person's settings or density fold a row to its title. */
    keepsDetail?: boolean;
}) {
    const { theme } = useUnistyles();
    const historicalAgentId = useHistoricalTranscriptAgentId(props.toolMessage.seq ?? null);

    const {
        toolViewDetailLevelDefault,
        toolViewDetailLevelDefaultLocalControl,
        toolViewDetailLevelByToolName,
    } = useToolCollapsedDetailSettings();

    const transcriptSource = useOptionalSessionTranscriptSource();
    const interaction = transcriptSource?.useInteraction();
    const tool = useTeamToolForPresentation(props.toolMessage.tool, interaction?.machineOffline);
    const contributedActionTitle = useContributedActionCallTitle(tool.name, tool.input);
    const model = React.useMemo(() => {
        return buildToolHeaderModel({
            tool,
            metadata: props.metadata,
            iconSize: 18,
            iconColorPrimary: theme.colors.text.primary,
            iconColorSecondary: theme.colors.text.secondary,
            historicalAgentId,
            contributedActionTitle,
        });
    }, [contributedActionTitle, historicalAgentId, props.metadata, theme.colors.text.primary, theme.colors.text.secondary, tool]);

    const settingsDetailLevel = React.useMemo(() => {
        const normalizedToolViewDetailLevelDefaultSetting: ToolViewDetailLevelSetting =
            toolViewDetailLevelDefault === 'default' ||
            toolViewDetailLevelDefault === 'title' ||
            toolViewDetailLevelDefault === 'compact' ||
            toolViewDetailLevelDefault === 'summary' ||
            toolViewDetailLevelDefault === 'full'
                ? toolViewDetailLevelDefault
                : 'default';
        const resolvedDetailLevelDefault = resolveToolViewDetailLevelDefaultForChromeMode({
            chromeMode: 'activity_feed',
            setting: normalizedToolViewDetailLevelDefaultSetting,
            toolName: model.normalizedToolName,
        });

        const toolForRendering = model.toolForRendering;
        if (toolForRendering.name.startsWith('mcp__') || model.shouldCollapseUnknownToolByDefault) {
            return 'title';
        }

        return resolveToolViewDetailLevel({
            toolName: model.normalizedToolName,
            toolInput: toolForRendering.input,
            detailLevelDefault: resolvedDetailLevelDefault,
            detailLevelDefaultLocalControl: toolViewDetailLevelDefaultLocalControl,
            detailLevelByToolName: toolViewDetailLevelByToolName,
        });
    }, [
        model.normalizedToolName,
        model.shouldCollapseUnknownToolByDefault,
        model.toolForRendering,
        toolViewDetailLevelByToolName,
        toolViewDetailLevelDefault,
        toolViewDetailLevelDefaultLocalControl,
    ]);

    const collapsedDetailLevel = props.keepsDetail && settingsDetailLevel === 'title' ? 'compact' : settingsDetailLevel;

    const statusKind = resolveToolStatusIndicatorKind(model.toolForRendering);
    const actionFailure = resolveToolActionFailure(model.toolForRendering, statusKind);
    const approvalDecisionLabel = statusKind === 'permission_blocked' && !model.toolForRendering.permission
        ? formatToolApprovalDecisionLabel(model.toolForRendering) : null;
    const isRefusal = actionFailure?.outcome === 'refused'
        || approvalDecisionLabel !== null || formatToolPermissionDecisionLabel(model.toolForRendering.permission) !== null;
    const headerStatusText = collapsedDetailLevel === 'title' ? null : model.statusText;
    const { density, iconSize } = deriveToolTimelineDensity(collapsedDetailLevel);
    const icon = React.useMemo(() => {
        if (iconSize === 18) return model.icon;
        return React.isValidElement<{ size?: number }>(model.icon)
            ? React.cloneElement(model.icon, { size: iconSize })
            : model.icon;
    }, [iconSize, model.icon]);

    const projectCommandCall = React.useMemo(
        () => readTranscriptProjectCommandCall(model.toolForRendering),
        [model.toolForRendering],
    );
    const terminalStatusSummary =
        statusKind === 'error'
            ? (resolveToolErrorSummary(model.toolForRendering) ?? t('common.error'))
            : statusKind === 'permission_blocked'
                ? (
                    approvalDecisionLabel ?? resolveToolPermissionTerminalErrorMessage({
                        compact: true,
                        tool: model.toolForRendering,
                        metadata: props.metadata,
                        historicalAgentId,
                    }) ?? t('errors.permissionDenied')
                )
                : statusKind === 'stopped' ? resolveStoppedToolCallLabel(model.toolForRendering) : null;
    const machineOffline = isToolCallOnOfflineMachine({ tool, machineOffline: interaction?.machineOffline }) && isAgentTeamSpawnToolCall(tool);
    const terminalStatus = machineOffline ? (
        <ToolOutcomeStatus testID="tool-timeline-preview-row-machine-offline"
            label={interaction?.machinePowerWord ?? t('sessionWork.workerFollow.offline')} glyph="minus-circle" tone="quiet" />
    ) : terminalStatusSummary ? (
        <ToolOutcomeStatus
            testID={statusKind === 'stopped' ? 'tool-timeline-preview-row-stopped' : statusKind === 'permission_blocked'
                ? 'tool-timeline-preview-row-permission-blocked'
                : 'tool-timeline-preview-row-error'}
            label={terminalStatusSummary}
            reason={statusKind === 'error'}
            glyph={statusKind === 'stopped' || statusKind === 'permission_blocked' || isRefusal ? 'minus-circle' : 'warning-circle'}
            tone={statusKind === 'stopped' || isRefusal ? 'quiet' : 'danger'}
        />
    ) : null;

    const header: React.ComponentProps<typeof ToolTimelineRowHeader> = {
        density,
        icon,
        ...resolveToolTimelineHeaderText(model, collapsedDetailLevel, false),
        statusText: headerStatusText,
        causeText: actionFailure?.summary === terminalStatusSummary ? null : actionFailure?.summary ?? null,
        onPress: props.onPress ?? null,
        canOpen: false,
        onOpen: null,
        terminalStatus,
        terminalStatusFails: statusKind === 'error',
    };
    // The collapsed group's last lines read an agent's Project command the same way its full rows do.
    return projectCommandCall ? (
        <ProjectCommandToolTimelineRowHeader
            header={header}
            call={projectCommandCall}
            tool={model.toolForRendering}
            serverId={transcriptSource?.serverId ?? null}
        />
    ) : <ToolTimelineRowHeader {...header} />;
});
