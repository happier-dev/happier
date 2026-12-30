import type { ToolCall } from '@happier-dev/session-core/messages';

import { presentExecutionRunResultFailure, presentExecutionRunTeamCredentialFailure, readExecutionRunResultFailure } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { resolveToolActionFailure } from '@/components/tools/shell/presentation/resolveToolActionFailure';

/** A failed Run's sentence: a typed cause the tool vocabulary names in words, else the Run failure's words. */
export function presentRunFailure(tool: ToolCall): string | null {
    const failure = presentExecutionRunResultFailure(tool.result);
    if (failure === null) return null;
    // The Action vocabulary knows only that the Team credential refused; the Run's error says why.
    const error = readExecutionRunResultFailure(tool.result)?.error;
    return (error ? presentExecutionRunTeamCredentialFailure(error) : null) ?? resolveToolActionFailure(tool)?.summary ?? failure;
}
