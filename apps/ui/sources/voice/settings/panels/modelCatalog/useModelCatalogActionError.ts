import * as React from 'react';

import type { ActionExecuteFailure, ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DaemonVoiceInferenceModelStatus } from '@happier-dev/protocol/daemon/voiceInference';
import { resolveCanonicalModelPackId } from '@happier-dev/protocol/modelPacks/catalog';

import { useEventCallback } from '@/hooks/ui/useEventCallback';

type ModelCatalogActionFailure = Readonly<{
    errorCode: ActionExecuteFailure['errorCode'];
    message?: string;
    failureCause?: ActionFailureCauseV1;
}>;

export type ModelCatalogActionError = ModelCatalogActionFailure & Readonly<{
    packId: string;
    operation: 'install' | 'remove';
}>;

type RetainedFailure = Readonly<{
    error: ModelCatalogActionError;
    before: DaemonVoiceInferenceModelStatus | undefined;
}>;

function inventorySupersedesFailure(
    failure: RetainedFailure,
    current: DaemonVoiceInferenceModelStatus,
): boolean {
    const { error, before } = failure;
    if (error.operation === 'remove') {
        return current.installState === 'not_installed' && before?.installState !== 'not_installed';
    }
    if (current.installState === 'installing') return true;
    if (current.installState !== 'installed' || current.lastError) return false;
    // A failed reinstall can leave the same installed artifact usable.
    return before?.installState !== 'installed'
        || current.version !== before.version
        || current.updatedAtMs > before.updatedAtMs;
}

/** Reconcile a local mutation failure against the same target's observed pack. */
export function useModelCatalogActionError(
    statuses: readonly DaemonVoiceInferenceModelStatus[],
    inventoryAvailable: boolean,
) {
    const [failure, setFailure] = React.useState<RetainedFailure | null>(null);
    const clearFailure = React.useCallback(() => setFailure(null), []);
    const beginAction = useEventCallback((rawPackId: string, operation: ModelCatalogActionError['operation']) => {
        const packId = resolveCanonicalModelPackId(rawPackId);
        const before = statuses.find(status => status.packId === packId);
        clearFailure();
        return (error: ModelCatalogActionFailure) => setFailure({ error: { ...error, packId, operation }, before });
    });
    const current = failure && inventoryAvailable
        ? statuses.find(status => status.packId === failure.error.packId)
        : undefined;
    if (failure && current && inventorySupersedesFailure(failure, current)) {
        // Retire the obsolete failure before presenting this snapshot, including
        // if the inventory subsequently returns to its earlier state.
        setFailure(null);
        return { actionError: null, beginAction, clearFailure };
    }
    return { actionError: failure?.error ?? null, beginAction, clearFailure };
}
