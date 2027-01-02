import type { ToolCall } from '@happier-dev/session-core/messages';
import { readSubAgentToolResultStatus } from '@happier-dev/protocol/tools/v2/subAgentFamilies';

import { presentExecutionRunResultFailure, presentExecutionRunTeamCredentialFailure, readExecutionRunResultFailure } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { resolveToolActionFailure } from '@/components/tools/shell/presentation/resolveToolActionFailure';

/** A Run that was stopped and says nothing more: its computer stores this fixed word, and the row already says "Stopped". */
export function isRunStoppedWithoutReason(result: unknown): boolean {
    return readSubAgentToolResultStatus(result) === 'cancelled'
        && result !== null && typeof result === 'object' && 'summary' in result && result.summary === 'Cancelled';
}

/** A failed Run's sentence: a typed cause the tool vocabulary names in words, else the Run failure's words. */
export function presentRunFailure(tool: ToolCall): string | null {
    const failure = presentExecutionRunResultFailure(tool.result);
    if (failure === null) return null;
    // The Action vocabulary knows only that the Team credential refused; the Run's error says why.
    const error = readExecutionRunResultFailure(tool.result)?.error;
    return (error ? presentExecutionRunTeamCredentialFailure(error) : null) ?? resolveToolActionFailure(tool)?.summary ?? failure;
}
