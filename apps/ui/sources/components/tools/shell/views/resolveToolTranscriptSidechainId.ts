import { isSubAgentTranscriptToolName, readSubAgentToolSidechainId } from '@happier-dev/protocol/tools/v2';
import type { ToolCall } from '@happier-dev/session-core/messages';

export function resolveToolTranscriptSidechainId(params: Readonly<{
    tool: ToolCall;
    normalizedToolName: string;
}>): string | null {
    return readSubAgentToolSidechainId(params.tool, params.normalizedToolName);
}

/** CLI Scripts already carry their calls as receipts. Native Scripts can have transcript rows. */
export function hasLoadableToolTranscriptSidechain(normalizedToolName: string, tool: ToolCall): boolean {
    return isSubAgentTranscriptToolName(normalizedToolName)
        || (normalizedToolName === 'Script' && tool.input?.origin !== 'cli');
}
