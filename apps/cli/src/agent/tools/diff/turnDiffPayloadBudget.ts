import {
    resolveTurnDiffFileBudgetBytes as resolveFileBudget,
    resolveTurnDiffTurnBudgetBytes as resolveTurnBudget,
} from '@happier-dev/agent-session-host/diff/turnDiffPayloadBudget';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';

export function resolveTurnDiffFileBudgetBytes(input?: unknown): number {
    return resolveFileBudget(input ?? sessionProcessEnvironment().HAPPIER_TURN_DIFF_FILE_BUDGET_BYTES);
}

export function resolveTurnDiffTurnBudgetBytes(input?: unknown): number {
    return resolveTurnBudget(input ?? sessionProcessEnvironment().HAPPIER_TURN_DIFF_TURN_BUDGET_BYTES);
}

export function readTurnDiffBudget() {
    return {
        fileBudgetBytes: resolveTurnDiffFileBudgetBytes(),
        turnBudgetBytes: resolveTurnDiffTurnBudgetBytes(),
    };
}
