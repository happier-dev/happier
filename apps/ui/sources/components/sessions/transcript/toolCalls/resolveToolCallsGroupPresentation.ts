import type { ToolCallMessage } from '@happier-dev/session-core/messages';
import { isNativeCommandDeclined } from '@happier-dev/session-core/tools';
import type { TranscriptInteraction } from '@/utils/sessions/deriveTranscriptInteraction';
import { isToolCallOnOfflineMachine, resolveInactiveSessionToolCallFailure } from '@/components/tools/shell/permissions/resolveInactiveSessionToolCallFailure';
import { formatApprovalStatusLabel, formatToolPermissionDecisionLabel } from '@/components/approvals/approvalStatusLabel';
import { resolveToolActionFailure, toolActionOutcomeLabel } from '@/components/tools/shell/presentation/resolveToolActionFailure';
import { resolveToolWriteRefusalMessage } from '@/components/tools/shell/permissions/resolveToolPermissionTerminalErrorMessage';
import { resolveToolStatusIndicatorKind } from '@/components/tools/shell/presentation/resolveToolStatusIndicatorKind';
import { isAgentTeamSpawnToolCall } from '@/components/tools/shell/presentation/teamToolPresentation';
import { readDeclinedApprovalAtToolCall } from '@/components/tools/shell/views/toolApprovalPromptMatching';
import type { OpenApprovalArtifactForSession } from '@/sync/domains/artifacts/approvalArtifacts';
import { projectReviewToolMessage } from '@/components/sessions/reviews/messages/projectReviewToolMessage';

export type ToolCallsGroupStatus = 'running' | 'machine_offline' | 'completed' | 'unknown' | 'stopped' | 'error' | 'refused' | 'permission_denied';

/** What a group's header says: its one status, and how many calls failed or were refused. */
export type ToolCallsGroupSummary = Readonly<{
    status: ToolCallsGroupStatus;
    failed: number;
    refused: number;
    /** Decision words come from the same presenter as the tool row. Absent for ordinary policy refusals. */
    refusalLabel?: string;
    singleWriteRefusalLabel?: string;
    /** True when a typed Action failure is among the failures, so the header uses the row's word ("Failed"). */
    failuresAreActionOutcomes: boolean;
    /** Why the Machine is away when it is known ("Asleep"). */
    machinePowerWord?: string;
}>;

export function resolveToolCallsGroupSummary(params: Readonly<{
    toolMessages: readonly ToolCallMessage[];
    showToolCalls?: boolean;
    /** The Session's approvals: a call whose Action approval the person declined is a refusal, never a success. */
    approvalRequests?: readonly OpenApprovalArtifactForSession[];
    sessionId?: string;
}> & Pick<TranscriptInteraction, 'permissionDisabledReason' | 'machineOffline' | 'processLost' | 'machinePowerWord' | 'ownWorkEnd'>): ToolCallsGroupSummary {
    let failed = 0;
    let refused = 0;
    const refusalLabels = new Set<string>();
    let hasLabeledRefusal = false;
    let failuresAreActionOutcomes = false;
    let sawPermissionDenied = false;
    let singleWriteRefusalLabel: string | null = null;
    let sawRunning = false;
    let sawStopped = false;
    let sawMachineOffline = false;
    let sawUnresolvedTeammate = false;
    const countToolOutcome = (message: ToolCallMessage, onlyRefusals = false) => {
        const tool = resolveInactiveSessionToolCallFailure({
            tool: projectReviewToolMessage(message).tool,
            permissionDisabledReason: params.permissionDisabledReason,
            machineOffline: params.machineOffline,
            processLost: params.processLost,
            ownWorkEnd: params.ownWorkEnd,
        });
        const declinedApproval = readDeclinedApprovalAtToolCall({
            requests: params.approvalRequests,
            sessionId: params.sessionId,
            messageId: message.id,
            tool,
        });
        const kind = resolveToolStatusIndicatorKind(tool, declinedApproval);
        if (onlyRefusals && kind !== 'permission_blocked') return;
        if (kind === 'stopped') sawStopped = true;
        if (kind === 'none' && isAgentTeamSpawnToolCall(tool)) sawUnresolvedTeammate = true;
        if (isToolCallOnOfflineMachine({ ...params, tool })) sawMachineOffline = true;
        else if (kind === 'running' || kind === 'permission_pending') sawRunning = true;
        const actionFailure = resolveToolActionFailure(tool, kind);
        if (actionFailure?.outcome === 'refused') {
            refused += 1;
            const label = toolActionOutcomeLabel('refused', actionFailure.code);
            hasLabeledRefusal ||= label !== toolActionOutcomeLabel('refused');
            refusalLabels.add(label);
            return;
        }
        if (kind === 'error') {
            failed += 1;
            if (actionFailure) failuresAreActionOutcomes = true;
        }
        if (kind === 'permission_blocked') {
            const decisionLabel = formatToolPermissionDecisionLabel(tool.permission)
                ?? (isNativeCommandDeclined(tool.result) ? formatApprovalStatusLabel('rejected') : null);
            if (decisionLabel) {
                refused += 1;
                hasLabeledRefusal = true;
                refusalLabels.add(decisionLabel);
            } else if (tool.permission?.status === 'denied') {
                sawPermissionDenied = true;
                if (!onlyRefusals && params.toolMessages.length === 1) {
                    singleWriteRefusalLabel = resolveToolWriteRefusalMessage(tool.permission.reason, true);
                }
            } else {
                // A declined Action approval has no permission request: the Action was refused by the person.
                refused += 1;
                if (declinedApproval) {
                    hasLabeledRefusal = true;
                    refusalLabels.add(formatApprovalStatusLabel(declinedApproval));
                } else refusalLabels.add(toolActionOutcomeLabel('refused'));
            }
        }
    };
    for (const message of params.toolMessages) {
        countToolOutcome(message);
        // Script commands carry their own refusal when their permission belongs to the child row.
        if (message.tool.name !== 'Script') continue;
        for (const child of message.children) {
            if (child.kind === 'tool-call' && child.tool.name === 'Bash') countToolOutcome(child, true);
        }
    }
    const status: ToolCallsGroupStatus =
        sawRunning && params.showToolCalls !== false ? 'running'
            : failed > 0 ? 'error'
                : refused > 0 ? 'refused'
                    : sawPermissionDenied ? 'permission_denied'
                        : sawRunning ? 'running'
                            : sawMachineOffline ? 'machine_offline'
                            : sawStopped ? 'stopped'
                            : sawUnresolvedTeammate ? 'unknown' : 'completed';
    return { status, failed, refused, failuresAreActionOutcomes,
        ...(status === 'machine_offline' && params.machinePowerWord ? { machinePowerWord: params.machinePowerWord } : {}),
        ...(hasLabeledRefusal ? { refusalLabel: [...refusalLabels].join(' · ') } : {}),
        ...(status === 'permission_denied' && singleWriteRefusalLabel ? { singleWriteRefusalLabel } : {}),
    };
}

/** Shared row visibility for virtualized groups and whole-group transcript hosts. */
export function resolveToolCallsGroupPresentation<T>(params: Readonly<{
    toolCalls: readonly T[];
    expanded: boolean;
    collapsedPreviewCount: number;
    showToolCalls?: boolean;
}>) {
    const previewCount = params.showToolCalls === false ? 0 : Number.isFinite(params.collapsedPreviewCount)
        ? Math.max(0, Math.trunc(params.collapsedPreviewCount))
        : 0;
    const visibleToolCalls = params.expanded
        ? params.toolCalls
        : previewCount > 0
            ? params.toolCalls.slice(-previewCount)
            : [];
    const hiddenCount = params.toolCalls.length - visibleToolCalls.length;
    return {
        visibleToolCalls,
        hiddenCount,
        showExpandMore: !params.expanded && visibleToolCalls.length > 0 && hiddenCount > 0,
        showBody: visibleToolCalls.length > 0,
    };
}

/** The header owns group disclosure; ordinary activity is presented at Session scope. */
export function shouldShowToolCallsGroupStatusIndicator(input: Readonly<{
    showToolCalls?: boolean;
    status: ToolCallsGroupStatus;
}>) {
    return input.status !== 'unknown'
        && (input.showToolCalls !== false || (input.status !== 'running' && input.status !== 'completed'));
}
