import { buildTurnChangeSetDiffInput as buildInput } from '@happier-dev/agent-session-host/diff/buildTurnChangeSetDiffInput';
import { resolveTurnDiffFileBudgetBytes, resolveTurnDiffTurnBudgetBytes } from './turnDiffPayloadBudget';

export function buildTurnChangeSetDiffInput(params: Parameters<typeof buildInput>[0]): ReturnType<typeof buildInput> {
    return buildInput({
        ...params,
        fileBudgetBytes: resolveTurnDiffFileBudgetBytes(params.fileBudgetBytes),
        turnBudgetBytes: resolveTurnDiffTurnBudgetBytes(params.turnBudgetBytes),
    });
}
