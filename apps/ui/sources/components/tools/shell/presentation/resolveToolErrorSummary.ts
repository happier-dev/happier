import type { ToolCall } from "@happier-dev/session-core/messages";
import { resolveToolFailureReason } from './resolveToolInlineErrorDisplay';
import { getErrorMessage } from '@/utils/errors/getErrorMessage';
import { resolveToolActionFailure, toolActionOutcomeLabel } from './resolveToolActionFailure';

function firstLine(text: string): string {
    const trimmed = getErrorMessage(text.trim()).trim();
    if (!trimmed) return '';
    const newline = trimmed.indexOf('\n');
    return newline >= 0 ? trimmed.slice(0, newline).trim() : trimmed;
}

export function resolveToolErrorSummary(tool: ToolCall): string | null {
    // A typed Action failure reads as its outcome, never as the raw code it carries.
    const actionFailure = resolveToolActionFailure(tool);
    if (actionFailure) return toolActionOutcomeLabel(actionFailure.outcome, actionFailure.code);
    const reason = resolveToolFailureReason(tool.result);
    return reason ? firstLine(reason) || null : null;
}
