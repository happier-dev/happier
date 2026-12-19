import type { ToolCall } from '@/sync/domains/messages/messageTypes';
import type { Metadata } from '@/sync/domains/state/storageTypes';

import type { AgentId } from '@/agents/registry/registryCore';
import { getAgentCore, resolveAgentIdFromFlavor } from '@/agents/catalog/catalog';
import { t } from '@/text';
import { isClaudeDialogResolvedInTerminalReason } from '@happier-dev/agents';

/**
 * What a settled, non-approved permission renders as. `error` means the tool was
 * blocked; `neutral` means the request was withdrawn without a failure to report.
 */
export type ToolPermissionTerminalOutcome = Readonly<{
    tone: 'error' | 'neutral';
    message: string;
}>;

export function resolveToolPermissionTerminalOutcome(params: Readonly<{
    tool: ToolCall;
    metadata: Metadata | null;
    permissionDisabledReason?: 'public' | 'readOnly' | 'notGranted' | 'inactive';
    /**
     * The Agent that produced this row, when the transcript has divider
     * evidence for it. This outcome is already terminal, so the Session's
     * current Agent is not who made it: after a switch, reading live metadata
     * blamed the new Agent's read-only mode for the old Agent's denial.
     * `null`/absent keeps the live-metadata answer.
     */
    historicalAgentId?: AgentId | null;
}>): ToolPermissionTerminalOutcome | null {
    const permission = params.tool.permission;
    if (!permission) return null;
    if (permission.status !== 'denied' && permission.status !== 'canceled') return null;

    if (permission.status === 'denied') {
        const canBlameReadOnlyMode = (() => {
            if (params.metadata?.permissionMode !== 'read-only') return false;
            const agentId = params.historicalAgentId ?? resolveAgentIdFromFlavor(params.metadata?.flavor);
            if (!agentId) return false;
            const core = getAgentCore(agentId);
            return core.permissions?.modeGroup === 'codexLike';
        })();

        return {
            tone: 'error',
            message: canBlameReadOnlyMode
                ? t('errors.permissionDeniedReadOnlyMode')
                : t('errors.permissionDenied'),
        };
    }

    // canceled
    if (isClaudeDialogResolvedInTerminalReason(permission.reason)) {
        // The CLI withdrew the request because the dialog is no longer open in the terminal.
        // It cannot tell whether a choice was made there, so this states the withdrawal only.
        return { tone: 'neutral', message: t('tools.askUserQuestion.claudeDialogNotice.closedInTerminal') };
    }
    if (params.permissionDisabledReason === 'inactive') {
        return { tone: 'error', message: t('errors.permissionCanceledSessionInactive') };
    }
    return { tone: 'error', message: t('errors.permissionCanceled') };
}
