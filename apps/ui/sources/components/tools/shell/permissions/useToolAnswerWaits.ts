import type { ToolCall } from '@happier-dev/session-core/messages';

import type { SessionTranscriptSource } from '@/components/sessions/transcript/source/types';
import { resolvePermissionRequestId } from '@/components/tools/renderers/core/resolvePermissionRequestId';

/** Whether the Home keeps the answer to what this call waits for: its row then shows that answer and asks nothing. */
export function useToolAnswerWaits(source: Pick<SessionTranscriptSource, 'useWaitingAnswer'>, tool: ToolCall): boolean {
    const id = tool.permission?.status === 'pending' && tool.state === 'running' ? resolvePermissionRequestId(tool) : null;
    return Boolean(source.useWaitingAnswer?.(id ? { id, turnId: tool.permission?.turnId?.trim() || undefined } : null));
}
