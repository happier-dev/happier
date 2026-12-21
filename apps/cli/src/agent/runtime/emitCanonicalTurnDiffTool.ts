import { emitCanonicalTurnDiffTool as emitDiff } from '@happier-dev/agent-session-host/diff/emitCanonicalTurnDiffTool';
import { readTurnDiffBudget } from '@/agent/tools/diff/turnDiffPayloadBudget';

export function emitCanonicalTurnDiffTool(params: Omit<Parameters<typeof emitDiff>[0], 'readTurnDiffBudget'>): ReturnType<typeof emitDiff> {
    return emitDiff({ ...params, readTurnDiffBudget });
}
