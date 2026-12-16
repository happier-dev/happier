import type { ToolCall } from '@happier-dev/session-core/messages';

import { presentExecutionRunResultFailure } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { resolveToolActionFailure } from '@/components/tools/shell/presentation/resolveToolActionFailure';

/** A failed Run's sentence: a typed cause the tool vocabulary names in words, else the Run failure's words. */
export function presentRunFailure(tool: ToolCall): string | null {
    const failure = presentExecutionRunResultFailure(tool.result);
    return failure === null ? null : resolveToolActionFailure(tool)?.summary ?? failure;
}
