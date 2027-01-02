import type { useNewSessionPreflightModelsState } from '../hooks/screenModel/useNewSessionPreflightModelsState';

type ModelProbe = ReturnType<typeof useNewSessionPreflightModelsState>['probe'];

/** Withheld Settings are expected when authoring on a restricted computer. */
export function presentDraftModelProbe(probe: ModelProbe): ModelProbe {
    if (!probe.retryCannotHelp) return probe;
    const { phase, namesPending, retainedModelName, refreshedAt } = probe;
    return { phase, namesPending, retainedModelName, refreshedAt, failed: false, spawnFailure: null };
}
