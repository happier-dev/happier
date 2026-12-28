import { firstToolFailureLine } from '@happier-dev/session-core/tools';
import type { ToolCall } from "@happier-dev/session-core/messages";
import { resolveToolFailureReason } from './resolveToolInlineErrorDisplay';
import { getErrorMessage } from '@/utils/errors/getErrorMessage';
import { resolveToolActionFailure, toolActionOutcomeLabel } from './resolveToolActionFailure';

export function resolveToolErrorSummary(tool: ToolCall): string | null {
    // A typed Action failure reads as its outcome, never as the raw code it carries.
    const actionFailure = resolveToolActionFailure(tool);
    if (actionFailure) return toolActionOutcomeLabel(actionFailure.outcome, actionFailure.code);
    const reason = resolveToolFailureReason(tool.result);
    return reason ? firstToolFailureLine(getErrorMessage(reason.trim())) || null : null;
}
