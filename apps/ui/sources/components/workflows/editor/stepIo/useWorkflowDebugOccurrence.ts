import * as React from 'react';
import type { WorkflowDebugOccurrence } from '@/sync/domains/workflows/workflowDebugRunSeed';

/** Keep the chosen occurrence only while its opening Debug seed is current. */
export function useWorkflowDebugOccurrence(seed: WorkflowDebugOccurrence | null) {
    const [selected, setSelected] = React.useState<Readonly<{
        seed: WorkflowDebugOccurrence;
        occurrence: WorkflowDebugOccurrence;
    }> | null>(null);
    const select = React.useCallback((occurrence: WorkflowDebugOccurrence) => {
        if (seed !== null) setSelected({ seed, occurrence });
    }, [seed]);
    return [selected !== null && selected.seed === seed ? selected.occurrence : seed, select] as const;
}
