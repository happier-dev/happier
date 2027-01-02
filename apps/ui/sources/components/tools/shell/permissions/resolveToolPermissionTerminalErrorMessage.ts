import { PLAN_WRITE_REFUSED_REASON_V1, READ_ONLY_WRITE_REFUSED_REASON_V1 } from '@happier-dev/protocol/sessions/permissions/v1';
import { getAgentSessionModeDescriptor } from '@happier-dev/agents/sessionModes';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import type { ToolCall } from "@happier-dev/session-core/messages";
import type { Metadata } from '@happier-dev/session-core/state';

import { formatToolPermissionDecisionLabel } from '@/components/approvals/approvalStatusLabel';
import { readOfferedPlanAnswer } from '@/components/sessions/plans/offeredPlanAnswer';
import { t } from '@/text';
import type { TranscriptPermissionDisabledReason } from '@/utils/sessions/deriveTranscriptInteraction';
import { resolveToolActionFailure } from '@/components/tools/shell/presentation/resolveToolActionFailure';

export function resolveToolWriteRefusalMessage(reason: string | null | undefined, compact = false): string | null {
    switch (reason) {
        case PLAN_WRITE_REFUSED_REASON_V1:
            return compact ? t('errors.planWriteRefused') : t('errors.planWriteRefusedDetails');
        case READ_ONLY_WRITE_REFUSED_REASON_V1:
            return compact ? t('errors.readOnlyWriteRefused') : t('errors.readOnlyWriteRefusedDetails');
    }
    return null;
}

export function resolveToolPermissionTerminalErrorMessage(params: Readonly<{
    tool: ToolCall;
    metadata: Metadata | null;
    compact?: boolean;
    permissionDisabledReason?: TranscriptPermissionDisabledReason;
    /**
     * The Agent that produced this row, when the transcript has divider
     * evidence for it. This outcome is already terminal, so the Session's
     * current Agent is not who made it: after a switch, reading live metadata
     * blamed the new Agent's read-only mode for the old Agent's denial.
     * `null`/absent keeps the live-metadata answer.
     */
    historicalAgentId?: string | null;
}>): string | null {
    const permission = params.tool.permission;
    const planAnswer = permission?.status === 'denied' ? readOfferedPlanAnswer(params.tool) : null;
    if (planAnswer) return planAnswer.label;
    const decision = formatToolPermissionDecisionLabel(permission);
    if (decision) return decision;
    if (permission?.status !== 'denied') return null;
    const actionRefusal = resolveToolActionFailure(params.tool, 'permission_blocked');
    if (actionRefusal?.summary) return actionRefusal.summary;
    const writeRefusalMessage = resolveToolWriteRefusalMessage(permission.reason, params.compact);
    if (writeRefusalMessage) return writeRefusalMessage;
    const canBlameReadOnlyMode = (() => {
        if (params.metadata?.permissionMode !== 'read-only') return false;
        const agentId = params.historicalAgentId ?? resolveAgentIdFromSessionMetadata(params.metadata);
        if (!agentId) return false;
        const descriptor = getAgentSessionModeDescriptor(agentId);
        return descriptor != null && descriptor.source !== 'provider-native';
    })();
    return canBlameReadOnlyMode
        ? t('errors.permissionDeniedReadOnlyMode')
        : t('errors.permissionDenied');
}
